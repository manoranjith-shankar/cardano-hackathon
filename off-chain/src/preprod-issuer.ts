import { randomUUID } from "node:crypto";
import { mkdir, readFile, readdir, rename, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { BlobPreconditionFailedError, get, list, put } from "@vercel/blob";
import { applyParts, launchParts, proposeParts, registerWithdrawalScript, type CoreDeployment } from "@contracts-library/meshjs";
import {
  BlockfrostProvider, TxBuilder, deserializeAddress, deserializeDatum, mint, output, referenceInput, resolveNativeScriptHash, toMeshUtxo, validity,
  type BuiltTx, type PartEntry, type UTxO,
} from "@meshsdk/core";
import { Address, HexBlob } from "@meshsdk/core-cst";
import { bundledBlueprint } from "./blueprint.js";
import {
  ISSUER_FACTORY_VERSION, ISSUER_FEE_FACTORY_VERSION, ISSUER_REDEMPTION_FACTORY_VERSION,
  describeIssuerInstrument, instrumentConfigData, issueInitialParts, issuerHoldingAddress, issuerIssueAction,
  prepareIssuerInstrument, readIssuerRegistryNode, registerIssuerParts, verifyIssuerRegistration,
  type InstrumentTerms,
} from "./issuer.js";
import { loadPreprodConfig } from "./preprod.js";
import { loadPreprodCore } from "./preprod-core.js";
import { latestBlockTimeMs, PreprodTransferError, preprodTransferParts } from "./preprod-transfer.js";
import { instrumentRedemption } from "./instrument-custody.js";
import type { PreprodActionContext, PreprodInstrumentState, PreprodWindow } from "./preprod-actions.js";
import { buildOffering, offeringStatus, publicOfferingTerms, readOfferingQuote } from "./preprod-offering.js";
import { buildSettlement } from "./preprod-settlement.js";
import { buildServicing } from "./preprod-servicing.js";
import { USDCX_ASSET_NAME } from "./usdcx-sto.js";

// A shared, permissionless minting policy for demo balances on Preprod.
const testUsdcxScript = { type: "all" as const, scripts: [] };
const testUsdcxPolicyId = resolveNativeScriptHash(testUsdcxScript);
const testUsdcxAmount = 100_000_000n;

export class IssuerRequestError extends Error {
  constructor(readonly status: number, message: string) { super(message); }
}

type JsonObject = Record<string, unknown>;
type Wallet = { address: string; payment: string; owner: string; utxos: UTxO[]; collateral: UTxO[] };
type InstrumentConfig = Parameters<typeof instrumentConfigData>[0];
type Setup = {
  id: string;
  owner: string;
  name: string;
  ticker?: string;
  termsUri?: string;
  config: InstrumentConfig;
  terms: Omit<InstrumentTerms, "initialSupply" | "issuanceFee" | "redemption"> & {
    initialSupply: string;
    issuanceFee?: { address: string; lovelace: string };
    redemption?: { seed: UTxO["input"]; repayment?: { dueAt: number; paymentUnit: string; unitPrincipal: string } };
  };
  next: "register_rules" | "register_instrument" | "finish_registration" | "registered";
  txHash: string;
};

const defaultFolder = fileURLToPath(new URL("../.issuer-preprod/", import.meta.url));
const setupFolder = () => process.env.ISSUER_PREPROD_DIR || defaultFolder;
const draftAge = 5 * 60 * 1000;
const idPattern = /^[0-9a-f-]{36}$/;
type Draft = {
  built: BuiltTx;
  setup?: Setup;
  offering?: { policyId: string; terms: ReturnType<typeof publicOfferingTerms> };
  operation: string;
  expires: number;
  sent?: object;
  sending: boolean;
  multiParty?: boolean;
};
type SavedOffering = NonNullable<Draft["offering"]> & { txHash: string };
type StoredDraft = Omit<Draft, "built" | "sending"> & {
  built: ReturnType<BuiltTx["toJSON"]>;
  lockedUntil?: number;
};
const drafts = new Map<string, Draft>();
const hosted = () => process.env.VERCEL === "1";
const setupPath = (id: string) => `issuer-setups/${id}.json`;
const draftPath = (id: string) => `issuer-drafts/${id}.json`;
const offeringsPrefix = (policyId: string) => `issuer-offerings/${policyId}/`;

async function saveOffering(offering: SavedOffering) {
  const key = offeringsPrefix(offering.policyId) + offering.txHash + ".json";
  if (hosted()) {
    await put(key, JSON.stringify(offering), { access: "private", contentType: "application/json", allowOverwrite: true });
    return;
  }
  const path = join(setupFolder(), key);
  await mkdir(dirname(path), { recursive: true });
  const temporary = path + "." + randomUUID() + ".tmp";
  await writeFile(temporary, JSON.stringify(offering), "utf8");
  await rename(temporary, path);
}

async function readRecord<T>(path: string) {
  const result = await get(path, { access: "private", useCache: false });
  if (result?.statusCode === 200) {
    return { value: await new Response(result.stream).json() as T, etag: result.blob.etag };
  }
}

function saveDraft(id: string, value: StoredDraft, ifMatch?: string) {
  return put(draftPath(id), JSON.stringify(value), {
    access: "private", contentType: "application/json", ttlDays: 1, ifMatch,
  });
}

let connection: Promise<{ provider: BlockfrostProvider; deployment: CoreDeployment }> | undefined;

async function context(): Promise<{ provider: BlockfrostProvider; deployment: CoreDeployment }> {
  if (!bundledBlueprint) throw new IssuerRequestError(503, "Build the issuer contracts to enable transactions.");
  if (connection) return connection;
  const settings = loadPreprodConfig();
  if (!settings.ok) throw new IssuerRequestError(503, settings.issue);
  const provider = new BlockfrostProvider(settings.provider.url);
  const pending = loadPreprodCore(provider).then((deployment: CoreDeployment) => ({ provider, deployment })).catch(() => {
    connection = undefined;
    throw new IssuerRequestError(503, "The Preprod issuer service could not verify the shared registry and contracts.");
  });
  connection = pending;
  return pending;
}

function object(value: unknown): JsonObject {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new IssuerRequestError(400, "Expected an object.");
  return value as JsonObject;
}

function value(value: unknown, limit: number, label: string, required = true): string {
  if (!required && value === undefined) return "";
  if (typeof value !== "string" || value.length > limit || (required && !value.trim())) {
    throw new IssuerRequestError(400, `Enter a valid ${label}.`);
  }
  return value.trim();
}

function positive(valueIn: unknown, label: string): bigint {
  const quantity = value(valueIn, 19, label);
  if (!/^[1-9][0-9]*$/.test(quantity) || BigInt(quantity) > 9_223_372_036_854_775_807n) {
    throw new IssuerRequestError(400, `Enter a positive whole number for ${label}.`);
  }
  return BigInt(quantity);
}

const ref = (utxo: UTxO["input"]) => `${utxo.txHash}#${utxo.outputIndex}`;
const key = (hash: string) => ({ kind: "key" as const, hash });
const quantityAt = (utxo: UTxO, unit: string) => utxo.output.amount.find(x => x.unit === unit)?.quantity;

function address(input: unknown) {
  const source = value(input, 256, "Preprod address");
  try {
    const bech32 = source.startsWith("addr_test1") ? source : Address.fromBytes(HexBlob(source)).toBech32();
    const decoded = deserializeAddress(bech32);
    if (!bech32.startsWith("addr_test1") || !decoded.pubKeyHash) throw Error();
    return { bech32, payment: decoded.pubKeyHash, stake: decoded.stakeCredentialHash };
  } catch {
    throw new IssuerRequestError(400, "Use a Preprod key-controlled payment address.");
  }
}

function holder(input: unknown) {
  const { stake } = address(input);
  if (!stake) throw new IssuerRequestError(400, "Use a holder address with a stake key.");
  return stake;
}

function walletOutputs(inputs: unknown): UTxO[] {
  if (!Array.isArray(inputs) || inputs.length > 100) throw new IssuerRequestError(400, "Invalid wallet outputs.");
  try {
    return inputs.map(input => toMeshUtxo(value(input, 32768, "wallet output")));
  } catch {
    throw new IssuerRequestError(400, "Eternl returned an unreadable wallet output.");
  }
}

async function readWallet(provider: BlockfrostProvider, input: unknown): Promise<Wallet> {
  const raw = object(input);
  if (raw.networkId !== 0) throw new IssuerRequestError(400, "Switch Eternl to Cardano Preprod.");
  const change = address(raw.changeAddress);
  const submitted = [...walletOutputs(raw.utxos), ...walletOutputs(raw.collateral ?? [])];
  const addresses = [...new Set(submitted.map(utxo => address(utxo.output.address).bech32))];
  if (addresses.length > 20) throw new IssuerRequestError(400, "Use a test wallet with at most 20 funding addresses.");
  const refs = new Set(submitted.map(utxo => ref(utxo.input)));
  const utxos = (await Promise.all(addresses.map(addr => provider.fetchAddressUTxOs(addr))))
    .flat().filter(utxo => refs.has(ref(utxo.input)));
  if (!utxos.length) throw new IssuerRequestError(409, "No unspent wallet funds were found on Preprod. Check Eternl’s network and wait for funding to confirm.");
  const collateral = utxos.filter(utxo => utxo.output.amount.length === 1 && BigInt(quantityAt(utxo, "lovelace") ?? "0") >= 5_000_000n);
  return { address: change.bech32, payment: change.payment, owner: change.stake || change.payment, utxos, collateral };
}

async function readSetup(id: string): Promise<Setup | undefined> {
  if (!idPattern.test(id)) return;
  if (hosted()) return (await readRecord<Setup>(setupPath(id)))?.value;
  try {
    return JSON.parse(await readFile(join(setupFolder(), id + ".json"), "utf8"));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
  }
}

async function persistSetup(setup: Setup) {
  if (hosted()) {
    await put(setupPath(setup.id), JSON.stringify(setup), {
      access: "private", contentType: "application/json", allowOverwrite: true,
    });
    return;
  }
  const path = join(setupFolder(), setup.id + ".json");
  await mkdir(dirname(path), { recursive: true });
  const temporary = path + "." + randomUUID() + ".tmp";
  await writeFile(temporary, JSON.stringify(setup), "utf8");
  await rename(temporary, path);
}

async function setups(registeredOnly = true): Promise<Setup[]> {
  if (hosted()) {
    const entries: Setup[] = [];
    let cursor: string | undefined;
    do {
      const page = await list({ prefix: "issuer-setups/", cursor });
      const records = await Promise.all(page.blobs.map(blob => readRecord<Setup>(blob.pathname)));
      for (const record of records) {
        if (record && (!registeredOnly || record.value.next === "registered")) entries.push(record.value);
      }
      cursor = page.hasMore ? page.cursor : undefined;
    } while (cursor);
    return entries;
  }
  const files = await readdir(setupFolder()).catch((error: NodeJS.ErrnoException) => {
    if (error.code !== "ENOENT") throw error;
    return [];
  });
  return (await Promise.all(files.filter(file => file.endsWith(".json")).map(file => readSetup(file.slice(0, -5)))))
    .filter((entry): entry is Setup => entry !== undefined && (!registeredOnly || entry.next === "registered"));
}

async function spendableWallet(wallet: Wallet, except?: string): Promise<Wallet> {
  const reserved = new Set((await setups(false)).filter(setup => setup.id !== except)
    .flatMap(setup => [setup.terms.settingsSeed, setup.terms.issuanceSeed, setup.terms.redemption?.seed]
      .filter((seed): seed is UTxO["input"] => Boolean(seed)).map(ref)));
  return {
    ...wallet,
    utxos: wallet.utxos.filter(utxo => !reserved.has(ref(utxo.input))),
    collateral: wallet.collateral.filter(utxo => !reserved.has(ref(utxo.input))),
  };
}

function form(raw: JsonObject, wallet: Wallet) {
  const name = value(raw.assetName, 32, "asset name");
  if (Buffer.byteLength(name) > 32) throw new IssuerRequestError(400, "Use an asset name no longer than 32 UTF-8 bytes.");
  const ticker = value(raw.ticker, 12, "ticker", false) || undefined;
  const factory = value(raw.factoryVersion, 12, "factory version", false) || ISSUER_FACTORY_VERSION;
  if (![ISSUER_FACTORY_VERSION, ISSUER_FEE_FACTORY_VERSION, ISSUER_REDEMPTION_FACTORY_VERSION].includes(factory)) {
    throw new IssuerRequestError(400, "Choose a supported issuer factory version.");
  }
  const fee = raw.issuanceFee === undefined ? undefined : object(raw.issuanceFee);
  if (factory === ISSUER_FEE_FACTORY_VERSION && !fee) throw new IssuerRequestError(400, "Set the issuance fee and its treasury.");
  if (factory === ISSUER_FACTORY_VERSION && fee) throw new IssuerRequestError(400, "Select a fee-enabled issuer profile.");
  const issuanceFee = fee && {
    address: address(fee.address).bech32,
    lovelace: positive(fee.lovelace, "issuance fee in lovelace").toString(),
  };
  const rawRepayment = raw.repayment === undefined ? undefined : object(raw.repayment);
  if (rawRepayment && factory !== ISSUER_REDEMPTION_FACTORY_VERSION) {
    throw new IssuerRequestError(400, "Select the redemption profile for maturity repayment.");
  }
  let repayment: NonNullable<Setup["terms"]["redemption"]>["repayment"];
  if (rawRepayment) {
    const date = value(rawRepayment.dueAt, 35, "maturity date");
    const dueAt = Date.parse(date);
    const paymentUnit = value(rawRepayment.paymentUnit, 120, "principal payment unit").toLowerCase();
    if (!/(?:Z|[+-]\d{2}:\d{2})$/i.test(date) || !Number.isSafeInteger(dueAt) || dueAt < 0 ||
        !/^[a-f0-9]{56}(?:[a-f0-9]{2}){0,32}$/.test(paymentUnit)) {
      throw new IssuerRequestError(400, "Enter a maturity date with a UTC offset and a native asset policy plus asset name.");
    }
    repayment = { dueAt, paymentUnit, unitPrincipal: positive(rawRepayment.unitPrincipal, "principal per unit").toString() };
  }
  const supply = positive(raw.initialSupply, "initial supply").toString();
  const termsUri = value(raw.termsUri, 2048, "terms link", false) || undefined;
  if (termsUri && !/^https:\/\//i.test(termsUri)) throw new IssuerRequestError(400, "Use an HTTPS terms link.");
  const hash = value(raw.termsHash, 64, "terms hash").toLowerCase();
  if (!/^[a-f0-9]{64}$/.test(hash)) throw new IssuerRequestError(400, "Enter a 64-character hexadecimal terms hash.");
  const modules = object(raw.modules);
  const delayInput = value(modules.applyDelaySeconds, 8, "eligibility delay in seconds", false);
  if (delayInput && !/^[0-9]+$/.test(delayInput)) throw new IssuerRequestError(400, "Use whole seconds for the eligibility delay.");
  const opens = value(modules.transferStartTime, 35, "transfer date", false);
  const transferStart = opens ? Date.parse(opens) : null;
  if (opens && (!/(?:Z|[+-]\d{2}:\d{2})$/i.test(opens) || !Number.isSafeInteger(transferStart) || transferStart! < 0)) {
    throw new IssuerRequestError(400, "Enter the transfer date with its UTC offset, or leave it blank.");
  }
  const roles = object(raw.roles ?? {});
  const issuer = roles.issuanceAddress ? address(roles.issuanceAddress).payment : wallet.payment;
  if (issuer !== wallet.payment) throw new IssuerRequestError(400, "Create the instrument from the issuer’s connected wallet.");
  const applier = roles.applierAddress ? address(roles.applierAddress).payment : issuer;
  if (applier !== issuer) throw new IssuerRequestError(400, "Use the connected issuer as the Settings applier for browser setup.");
  const eligible = raw.initialEligibleHolders ?? [];
  if (!Array.isArray(eligible) || eligible.length > 64) throw new IssuerRequestError(400, "Use up to 64 approved holder addresses.");
  const defaultHolder = address(wallet.address).stake;
  const config = {
    termsHash: hash, transferStart,
    eligibleHolders: [...new Set(eligible.length ? eligible.map(holder) : defaultHolder ? [defaultHolder] : [])].map(key),
  };
  return {
    name, ticker, termsUri, config,
    needsRedemption: factory === ISSUER_REDEMPTION_FACTORY_VERSION,
    repayment,
    terms: {
      issuer: key(issuer),
      proposer: key(roles.proposerAddress ? address(roles.proposerAddress).payment : issuer),
      applier: key(applier),
      applyDelay: Number(delayInput) * 1000, assetName: Buffer.from(name).toString("hex"), initialSupply: supply, issuanceFee,
      enforceEligibility: modules.eligibilityRequired === true, enforceTransferStart: transferStart !== null,
    },
  };
}

function termsOf(setup: Setup): InstrumentTerms {
  const { issuanceFee, redemption, ...terms } = setup.terms;
  return {
    ...terms,
    initialSupply: BigInt(terms.initialSupply),
    issuanceFee: issuanceFee && { ...issuanceFee, lovelace: BigInt(issuanceFee.lovelace) },
    redemption: redemption && { seed: redemption.seed, repayment: redemption.repayment && {
      ...redemption.repayment, unitPrincipal: BigInt(redemption.repayment.unitPrincipal),
    } },
  };
}

async function registry(provider: BlockfrostProvider, deployment: CoreDeployment) {
  return (await provider.fetchAddressUTxOs(deployment.refs.originNode.output.address)).flatMap(utxo => {
    try { return [{ utxo, node: readIssuerRegistryNode(deployment, utxo) }]; } catch { return []; }
  });
}

type WireData = { constructor: bigint; fields: WireData[] } | { bytes: string } | { int: bigint } | { list: WireData[] };

function fields(data: WireData | undefined, length: number) {
  if (!data || !("fields" in data) || data.constructor !== 0n || data.fields.length !== length) {
    throw new IssuerRequestError(503, "The live instrument settings have an unexpected format.");
  }
  return data.fields;
}

function decodeConfig(data: WireData): InstrumentConfig {
  const [holders, terms, start] = fields(data, 3);
  if (!("list" in holders) || !("bytes" in terms) || !("fields" in start)) {
    throw new IssuerRequestError(503, "The live instrument settings could not be read.");
  }
  const eligibleHolders = holders.list.map(credential => {
    if (!("fields" in credential) || credential.fields.length !== 1 ||
      (credential.constructor !== 0n && credential.constructor !== 1n) || !("bytes" in credential.fields[0])) {
      throw new IssuerRequestError(503, "The live holder list could not be read.");
    }
    return { kind: credential.constructor === 0n ? "key" as const : "script" as const, hash: credential.fields[0].bytes };
  });
  const [timestamp] = start.fields;
  const transferStart = start.constructor === 0n && timestamp && "int" in timestamp ? Number(timestamp.int) : null;
  return { eligibleHolders, termsHash: terms.bytes, transferStart };
}

function readSettings(state: UTxO) {
  if (!state.output.plutusData) throw new IssuerRequestError(503, "The live instrument settings are missing their inline datum.");
  const [current, next, time] = fields(deserializeDatum<WireData>(state.output.plutusData), 3);
  const config = decodeConfig(current);
  const isNone = (value: WireData) => "fields" in value && value.constructor === 1n && value.fields.length === 0;
  if (isNone(next) && isNone(time)) return { config, next: null, nextApply: null };
  const [timestamp] = fields(time, 1);
  if (!("int" in timestamp) || !Number.isSafeInteger(Number(timestamp.int)) || timestamp.int < 0n) {
    throw new IssuerRequestError(503, "The pending proposal effective time is invalid.");
  }
  return { config, next: decodeConfig(fields(next, 1)[0]), nextApply: Number(timestamp.int) };
}

const activeSettings = (state: UTxO) => readSettings(state).config;

function describe(deployment: CoreDeployment, setup: Setup, node: UTxO, state: UTxO, issued?: string) {
  const { config: active, nextApply } = readSettings(state);
  const actual = describeIssuerInstrument(deployment, termsOf(setup), node);
  return {
    ...actual, network: "preprod", assetName: setup.name, ticker: setup.ticker, termsUri: setup.termsUri,
    termsHash: active.termsHash, registryStatus: "verified", totalIssued: issued,
    eligibleCount: active.eligibleHolders.length, eligibleHolders: active.eligibleHolders.map(x => x.hash),
    pendingProposals: nextApply === null ? [] : [{ proposalId: ref(state.input), effectiveAfter: new Date(nextApply).toISOString() }],
    transferStartTime: active.transferStart === null ? null : new Date(active.transferStart).toISOString(),
    modules: [
      { id: "eligibility", name: "Holder eligibility", enabled: setup.terms.enforceEligibility },
      { id: "transfer-start", name: "Transfer start time", enabled: setup.terms.enforceTransferStart },
    ],
  };
}

function sameConfig(actual: InstrumentConfig, expected: InstrumentConfig): boolean {
  return actual.termsHash === expected.termsHash &&
    actual.transferStart === expected.transferStart &&
    actual.eligibleHolders.length === expected.eligibleHolders.length &&
    actual.eligibleHolders.every((holder, index) =>
      holder.kind === expected.eligibleHolders[index].kind &&
      holder.hash === expected.eligibleHolders[index].hash);
}

type Prepared = { built: BuiltTx; description: string; setup?: Setup };

async function previewParts(wallet: Wallet, raw: JsonObject, provider: BlockfrostProvider, deployment: CoreDeployment): Promise<Prepared> {
  const builder = new TxBuilder({ provider, network: "preprod" });
  const build = (parts: PartEntry[], utxos: UTxO[]) => builder.build(
    [...parts, validity({ until: Date.now() + draftAge })],
    { payer: { changeAddress: wallet.address, utxos } },
  );
  const id = value(raw.creationId, 36, "setup ID", false);
  let setup = id ? await readSetup(id) : undefined;
  if (id && (!setup || setup.owner !== wallet.owner)) throw new IssuerRequestError(404, "This setup was not found for your wallet.");
  wallet = await spendableWallet(wallet, id || undefined);
  if (setup?.next === "registered") throw new IssuerRequestError(409, "This instrument was already submitted. Find it by its policy ID when confirmed.");
  if (!setup) {
    const { needsRedemption, repayment, terms, ...fields } = form(raw, wallet);
    const col = wallet.collateral[0];
    const candidates = wallet.utxos.filter(u => ref(u.input) !== (col && ref(col.input)));
    const [settingsSeed, issuanceSeed, third] = candidates;
    if (!col || !settingsSeed || !issuanceSeed || !candidates[needsRedemption ? 3 : 2]) {
      const outputs = [
        output({ address: wallet.address, value: { lovelace: 2_000_000n }, label: "settings" }),
        output({ address: wallet.address, value: { lovelace: 2_000_000n }, label: "issuance" }),
        output({ address: wallet.address, value: { lovelace: 5_000_000n } }),
        ...(needsRedemption ? [output({ address: wallet.address, value: { lovelace: 2_000_000n }, label: "redemption" })] : []),
      ];
      const built = await build(outputs, wallet.utxos);
      const seed = (label: string) => {
        const item = built.outputs.find(out => out.label === label);
        if (!item) throw Error("Wallet preparation did not generate both reserved inputs.");
        return toMeshUtxo(item).input;
      };
      return {
        built, description: "Prepare wallet outputs for issuer setup",
        setup: {
          ...fields, id: randomUUID(), owner: wallet.owner, next: "register_rules" as const, txHash: built.txHash,
          terms: { ...terms, settingsSeed: seed("settings"), issuanceSeed: seed("issuance"),
            ...(needsRedemption ? { redemption: { seed: seed("redemption"), repayment } } : {}) },
        },
      };
    }
    setup = {
      ...fields, id: randomUUID(), owner: wallet.owner, next: "register_rules", txHash: "",
      terms: { ...terms, settingsSeed: settingsSeed.input, issuanceSeed: issuanceSeed.input,
        ...(needsRedemption ? { redemption: { seed: third.input, repayment } } : {}) },
    };
  }
  if (setup.txHash) {
    const previous = await provider.get(`txs/${setup.txHash}`).catch(() => undefined);
    if (!previous) throw new IssuerRequestError(409, "The previous setup transaction is still indexing. Try again after confirmation.");
    if (previous.valid_contract === false) throw new IssuerRequestError(409, "The previous setup transaction failed on Preprod.");
  }
  const seedRef = ref(setup.terms.settingsSeed);
  const mintRef = ref(setup.terms.issuanceSeed);
  if (!wallet.utxos.some(utxo => ref(utxo.input) === mintRef)) {
    throw new IssuerRequestError(409, "Reserved issuance output is no longer available. Check the wallet and previous transaction.");
  }
  const seed = wallet.utxos.find(utxo => ref(utxo.input) === seedRef);
  if (setup.next !== "finish_registration" && !seed) {
    throw new IssuerRequestError(409, "Reserved setup outputs are no longer available. Check the wallet and previous transaction.");
  }
  const reserved = [seedRef, mintRef, ...(setup.terms.redemption ? [ref(setup.terms.redemption.seed)] : [])];
  const funding = wallet.utxos.filter(utxo => !reserved.includes(ref(utxo.input)));
  const instrument = prepareIssuerInstrument(deployment, termsOf(setup));
  if (setup.next === "register_rules") {
    const parts = [instrument.policy.issuance, instrument.policy.transfer].flatMap(registerWithdrawalScript);
    const built = await build(parts, funding);
    return {
      built, description: "Register the instrument’s rules",
      setup: { ...setup, next: "register_instrument" as const, txHash: built.txHash },
    };
  }
  if (setup.next === "register_instrument") {
    if (!seed) {
      throw new IssuerRequestError(409, "Reserved settings output is no longer available. Check the wallet and previous transaction.");
    }
    const parts = launchParts({
      script: instrument.settings, seedUtxo: seed, applyAuth: setup.terms.applier,
      datum: { current: instrumentConfigData(setup.config), next: null, nextApply: null }, minUtxoLovelace: 3_000_000n,
    });
    const built = await build(parts, funding);
    return {
      built, description: "Create instrument settings",
      setup: { ...setup, next: "finish_registration" as const, txHash: built.txHash },
    };
  }
  if (setup.next !== "finish_registration") {
    throw new IssuerRequestError(409, "This setup is in an unsupported state. Start a new instrument setup.");
  }
  const [nodes, settingsOutputs] = await Promise.all([
    registry(provider, deployment),
    provider.fetchAddressUTxOs(instrument.settingsAddress, instrument.settingsNft),
  ]);
  const state = settingsOutputs.find(utxo => quantityAt(utxo, instrument.settingsNft) === "1");
  if (!state) {
    throw new IssuerRequestError(409, "Wait for instrument settings to confirm on Preprod before registering the instrument.");
  }
  if (!sameConfig(activeSettings(state), setup.config)) {
    throw new IssuerRequestError(409, "The live instrument settings do not match this setup.");
  }
  if (nodes.some(({ node }) => node.key === instrument.policy.policyId)) {
    throw new IssuerRequestError(409, "This instrument is already registered on Preprod.");
  }
  const covering = nodes.find(({ node }) => node.key < instrument.policy.policyId && instrument.policy.policyId < node.next);
  if (!covering) throw new IssuerRequestError(409, "The registry is updating. Try again shortly.");
  const parts = [
    ...registerIssuerParts({ deployment, policy: instrument.policy, covering: covering.utxo, issuer: setup.terms.issuer }),
    referenceInput({ utxo: deployment.refs.protocolParams }),
    referenceInput({ utxo: state }),
  ];
  const built = await build(parts, funding);
  return {
    built, description: "Register the instrument in the CIP-113 registry",
    setup: { ...setup, next: "registered" as const, txHash: built.txHash },
  };
}

export async function preprodIssuerConfig() {
  const { deployment } = await context();
  return { network: "preprod", registryPolicyId: deployment.core.registryNodeCs, registryAddress: deployment.refs.originNode.output.address,
    factoryVersion: ISSUER_FACTORY_VERSION };
}

export async function listPreprodOwnedInstruments(input: unknown) {
  const request = object(input);
  if (request.networkId !== 0) throw new IssuerRequestError(400, "Switch Eternl to Cardano Preprod.");
  const owner = address(request.changeAddress);
  const adaOutputs = walletOutputs(request.utxos ?? []).filter(utxo => utxo.output.amount.length === 1 && quantityAt(utxo, "lovelace"));
  const smallestAdaOutput = adaOutputs.reduce<UTxO | undefined>((smallest, utxo) =>
    !smallest || BigInt(quantityAt(utxo, "lovelace")!) < BigInt(quantityAt(smallest, "lovelace")!) ? utxo : smallest, undefined);
  const demo = { address: owner.bech32, paymentKeyHash: owner.payment, stakeKeyHash: owner.stake,
    seed: smallestAdaOutput && ref(smallestAdaOutput.input) };
  const { provider, deployment } = await context();
  const registered = await setups();
  if (!registered.length) return { instruments: [], demo };

  const holdings = owner.stake ? await provider.fetchAddressUTxOs(issuerHoldingAddress(deployment, owner.stake)) : [];
  const balance = new Map<string, bigint>();
  for (const utxo of holdings) {
    for (const { unit, quantity } of utxo.output.amount) {
      if (unit === "lovelace") continue;
      balance.set(unit, (balance.get(unit) ?? 0n) + BigInt(quantity));
    }
  }

  const candidates = registered.flatMap(setup => {
    const instrument = prepareIssuerInstrument(deployment, termsOf(setup));
    const heldQuantity = balance.get(instrument.policy.policyId + instrument.policy.assetName) ?? 0n;
    const isIssuer = setup.owner === (owner.stake || owner.payment);
    return isIssuer || heldQuantity > 0n ? [{ setup, instrument, heldQuantity, isIssuer }] : [];
  });
  if (!candidates.length) return { instruments: [], demo };

  const nodes = new Map((await registry(provider, deployment)).map(row => [row.node.key, row.utxo]));
  const instruments = [];
  for (const { setup, instrument, heldQuantity, isIssuer } of candidates) {
    const node = nodes.get(instrument.policy.policyId);
    if (!node) continue;
    const [outputs, metadata] = await Promise.all([
      provider.fetchAddressUTxOs(instrument.settingsAddress, instrument.settingsNft),
      provider.fetchAssetMetadata(instrument.policy.policyId + instrument.policy.assetName).catch(() => undefined),
    ]);
    const state = outputs.find(utxo => quantityAt(utxo, instrument.settingsNft) === "1");
    if (!state) continue;
    const issued = metadata?.quantity;
    instruments.push({
      ...describe(deployment, setup, node, state, typeof issued === "string" || typeof issued === "number" ? String(issued) : undefined),
      instrumentId: setup.id,
      isIssuer,
      heldQuantity: heldQuantity.toString(),
    });
  }
  return { instruments, demo };
}

export async function inspectPreprodInstrument(query: URLSearchParams) {
  const policy = query.get("policyId")?.trim().toLowerCase();
  const name = query.get("assetName")?.trim();
  const settings = query.get("settingsNft")?.trim();
  const id = query.get("instrumentId")?.trim();
  if (!policy && !name && !settings && !id) return undefined;
  const { provider, deployment } = await context();
  for (const setup of await setups()) {
    const { policy: derived, settingsNft, settingsAddress } = prepareIssuerInstrument(deployment, termsOf(setup));
    if ((policy && policy !== derived.policyId) || (name && name !== setup.name) || (settings && settings !== settingsNft) ||
      (id && id !== setup.id && id !== derived.policyId)) continue;
    const [nodes, outputs, metadata] = await Promise.all([
      registry(provider, deployment),
      provider.fetchAddressUTxOs(settingsAddress, settingsNft),
      provider.fetchAssetMetadata(derived.policyId + derived.assetName).catch(() => undefined),
    ]);
    const node = nodes.find(row => row.node.key === derived.policyId);
    const state = outputs.find(utxo => quantityAt(utxo, settingsNft) === "1");
    if (!node || !state) throw new IssuerRequestError(409, "The instrument is waiting for confirmed registry and settings outputs.");
    const issued = metadata?.quantity;
    return describe(deployment, setup, node.utxo, state, typeof issued === "string" || typeof issued === "number" ? String(issued) : undefined);
  }
  return null;
}

async function resolveRegisteredInstrument(provider: BlockfrostProvider, deployment: CoreDeployment, params: JsonObject): Promise<PreprodInstrumentState> {
  const policyId = value(params.policyId, 56, "policy ID").toLowerCase();
  if (!/^[a-f0-9]{56}$/.test(policyId)) throw new IssuerRequestError(400, "Enter a valid policy ID.");
  for (const setup of await setups()) {
    const terms = termsOf(setup);
    const instrument = prepareIssuerInstrument(deployment, terms);
    if (instrument.policy.policyId !== policyId) continue;
    if ((params.assetName && params.assetName !== setup.name && params.assetName !== instrument.policy.assetName) ||
        (params.settingsNft && params.settingsNft !== instrument.settingsNft)) {
      throw new IssuerRequestError(400, "The asset name or Settings identity does not match the instrument.");
    }
    const [nodes, outputs] = await Promise.all([
      registry(provider, deployment),
      provider.fetchAddressUTxOs(instrument.settingsAddress, instrument.settingsNft),
    ]);
    const record = nodes.find(({ node }) => node.key === policyId);
    const settings = outputs.find(utxo => quantityAt(utxo, instrument.settingsNft) === "1");
    if (!record || !settings) throw new IssuerRequestError(409, "Wait for registry and Settings confirmation.");
    verifyIssuerRegistration(deployment, instrument.policy, record.utxo);
    return { instrument, node: record.utxo, settings, config: activeSettings(settings), terms };
  }
  throw new IssuerRequestError(404, "Use an instrument registered in this workspace.");
}

async function actionContext(wallet: Wallet, provider: BlockfrostProvider, deployment: CoreDeployment, readsReservedSeeds: boolean): Promise<PreprodActionContext> {
  const funding = await spendableWallet(wallet);
  async function window() {
    const from = await latestBlockTimeMs(provider);
    if (from === undefined) throw new IssuerRequestError(503, "The Preprod chain clock is unavailable.");
    return { from, until: from + 180_000 };
  }
  return {
    provider, deployment, wallet: readsReservedSeeds ? wallet : funding,
    resolveInstrument: params => resolveRegisteredInstrument(provider, deployment, params),
    window,
    proposeSettings(state, next, bounds) {
      const datum = readSettings(state.settings);
      if (state.terms.proposer.kind !== "key" || state.terms.proposer.hash !== wallet.payment) {
        throw new IssuerRequestError(403, "Connect the instrument’s Settings proposer.");
      }
      if (datum.next) throw new IssuerRequestError(409, "Apply the existing Settings proposal first.");
      if (sameConfig(datum.config, next)) throw new IssuerRequestError(400, "The Settings proposal must change the active configuration.");
      if (next.eligibleHolders.length > 64) throw new IssuerRequestError(400, "Settings can contain at most 64 holder credentials.");
      return proposeParts({
        script: state.instrument.settings, settingsUtxo: state.settings,
        datum: { current: instrumentConfigData(datum.config), next: null, nextApply: null },
        newValue: instrumentConfigData(next), proposeAuth: state.terms.proposer,
        applyDelay: state.terms.applyDelay, validFrom: bounds.from, ttlMs: bounds.until - bounds.from,
      });
    },
    async build(parts, description, options) {
      const excluded = new Set(options?.exclude?.map(ref));
      let validUntil = options?.validUntil ?? (await window()).until;
      let validFrom: number | undefined;
      const transactionParts: PartEntry[] = [];
      function collect(part: PartEntry) {
        if (part && typeof part === "object" && !("kind" in part)) {
          for (const entry of part) collect(entry);
          return;
        }
        if (!part || typeof part !== "object" || part.kind !== "validity") {
          transactionParts.push(part);
          return;
        }
        if (part.invalidBefore !== undefined || part.invalidHereafter !== undefined) {
          throw new IssuerRequestError(400, "Use timestamps for this Preprod transaction’s validity bounds.");
        }
        if (part.from !== undefined) validFrom = Math.max(validFrom ?? part.from, part.from);
        if (part.until !== undefined) validUntil = Math.min(validUntil, part.until);
      }
      for (const part of parts) collect(part);
      if (validFrom !== undefined && validFrom >= validUntil) {
        throw new IssuerRequestError(409, "No valid signing window remains. Refresh the current chain state.");
      }
      const built = await new TxBuilder({ provider, network: "preprod" }).build(
        [...transactionParts, validity({ from: validFrom, until: validUntil })],
        { payer: { changeAddress: funding.address, utxos: funding.utxos.filter(u => !excluded.has(ref(u.input))) } },
      );
      return { built, description, validUntil };
    },
  };
}

async function updateEligibility(p: PreprodActionContext, params: JsonObject) {
  const state = await p.resolveInstrument(params);
  const bounds = await p.window();
  const datum = readSettings(state.settings);
  if (params.stage === "apply") {
    if (!datum.next || datum.nextApply === null) throw new IssuerRequestError(409, "There is no pending Settings proposal.");
    if (params.proposalId && params.proposalId !== ref(state.settings.input)) {
      throw new IssuerRequestError(409, "The Settings proposal changed. Find the instrument again.");
    }
    if (state.terms.applier.kind !== "key" || state.terms.applier.hash !== p.wallet.payment) {
      throw new IssuerRequestError(403, "Connect the instrument’s Settings applier.");
    }
    if (bounds.from < datum.nextApply) throw new IssuerRequestError(409, "Wait for the Settings proposal delay to elapse.");
    return p.build(applyParts({
      script: state.instrument.settings, settingsUtxo: state.settings,
      datum: { current: instrumentConfigData(datum.config), next: instrumentConfigData(datum.next), nextApply: datum.nextApply },
      applyAuth: state.terms.applier, validFrom: bounds.from,
    }), "Apply holder eligibility changes", { validUntil: bounds.until });
  }
  if (params.stage !== "propose" || !Array.isArray(params.changes) || !params.changes.length || params.changes.length > 64) {
    throw new IssuerRequestError(400, "Enter up to 64 holder changes.");
  }
  const updated = new Map(datum.config.eligibleHolders.map(credential => [`${credential.kind}:${credential.hash}`, credential]));
  for (const raw of params.changes) {
    const change = object(raw);
    const hash = holder(change.holderAddress);
    if (typeof change.eligible !== "boolean") throw new IssuerRequestError(400, "Choose whether each holder is approved.");
    if (change.eligible) updated.set(`key:${hash}`, key(hash));
    else updated.delete(`key:${hash}`);
  }
  const next = { ...datum.config, eligibleHolders: [...updated.values()] };
  return p.build(p.proposeSettings(state, next, bounds), "Propose holder eligibility changes", { validUntil: bounds.until });
}

async function issue(wallet: Wallet, params: JsonObject, provider: BlockfrostProvider, deployment: CoreDeployment): Promise<Prepared> {
  const policyId = value(params.policyId, 56, "policy ID").toLowerCase();
  const setup = (await setups()).find(row => prepareIssuerInstrument(deployment, termsOf(row)).policy.policyId === policyId);
  if (!setup || setup.owner !== wallet.owner) throw new IssuerRequestError(404, "Use an instrument created in this workspace with your wallet.");
  wallet = await spendableWallet(wallet, setup.id);
  const terms = termsOf(setup);
  const instrument = prepareIssuerInstrument(deployment, terms);
  if (params.assetName !== setup.name || (params.settingsNft && params.settingsNft !== instrument.settingsNft)) {
    throw new IssuerRequestError(400, "The asset name or settings identifier does not match the instrument.");
  }
  const rows = params.allocations;
  if (!Array.isArray(rows) || !rows.length || rows.length > 64) throw new IssuerRequestError(400, "Enter at least one recipient allocation.");
  const allocations = rows.map(raw => {
    const row = object(raw);
    const owner = holder(row.recipientAddress);
    return { owner, quantity: positive(row.amount, "allocation amount") };
  });
  if (allocations.reduce((sum, row) => sum + row.quantity, 0n) !== terms.initialSupply) {
    throw new IssuerRequestError(400, `Allocations must add up to ${terms.initialSupply} units.`);
  }
  const seed = wallet.utxos.find(utxo => ref(utxo.input) === ref(terms.issuanceSeed));
  if (!seed) throw new IssuerRequestError(409, "The issuance input is unavailable. This instrument may already have been issued.");
  const [nodes, settings] = await Promise.all([
    registry(provider, deployment),
    provider.fetchAddressUTxOs(instrument.settingsAddress, instrument.settingsNft),
  ]);
  const record = nodes.find(row => row.node.key === policyId);
  const state = settings.find(utxo => quantityAt(utxo, instrument.settingsNft) === "1");
  if (!record || !state) throw new IssuerRequestError(409, "Wait for the instrument registration to confirm before issuing.");
  const allowed = new Set(activeSettings(state).eligibleHolders.filter(x => x.kind === "key").map(x => x.hash));
  if (terms.enforceEligibility && allocations.some(row => !allowed.has(row.owner))) {
    throw new IssuerRequestError(400, "Use recipient addresses on the instrument’s approved list.");
  }
  let redemptionState: UTxO | undefined;
  if (instrument.policy.redemption) {
    const redemption = instrumentRedemption({ deployment, instrument: instrument.policy });
    redemptionState = (await provider.fetchAddressUTxOs(redemption.address, redemption.unit))
      .find(utxo => quantityAt(utxo, redemption.unit) === "1");
    if (!redemptionState) throw new IssuerRequestError(409, "Fund the redemption reserve and wait for confirmation before minting.");
  }
  const parts = issueInitialParts({
    deployment, policy: instrument.policy, node: record.utxo, seed, issuer: terms.issuer,
    allocations, issueAction: issuerIssueAction(state, record.utxo), redemptionState,
  });
  const built = await new TxBuilder({ provider, network: "preprod" }).build(
    [...parts, validity({ until: Date.now() + draftAge })],
    { payer: { changeAddress: wallet.address, utxos: wallet.utxos.filter(utxo =>
      ref(utxo.input) !== ref(seed.input) && (!terms.redemption || ref(utxo.input) !== ref(terms.redemption.seed))) } },
  );
  return { built, description: `Issue ${terms.initialSupply} units of ${setup.name}` };
}

async function transfer(wallet: Wallet, params: JsonObject, provider: BlockfrostProvider, deployment: CoreDeployment): Promise<Prepared> {
  const policyId = value(params.policyId, 56, "policy ID").toLowerCase();
  const setup = (await setups()).find(row => prepareIssuerInstrument(deployment, termsOf(row)).policy.policyId === policyId);
  if (!setup) throw new IssuerRequestError(404, "Use an instrument registered in this workspace.");
  const instrument = prepareIssuerInstrument(deployment, termsOf(setup));
  if (params.settingsNft && params.settingsNft !== instrument.settingsNft) {
    throw new IssuerRequestError(400, "The settings identifier does not match the instrument.");
  }
  const [nodes, outputs] = await Promise.all([
    registry(provider, deployment),
    provider.fetchAddressUTxOs(instrument.settingsAddress, instrument.settingsNft),
  ]);
  const node = nodes.find(row => row.node.key === policyId);
  const settings = outputs.find(utxo => quantityAt(utxo, instrument.settingsNft) === "1");
  if (!node || !settings) throw new IssuerRequestError(409, "Wait for the instrument registration to confirm.");
  const amount = positive(params.amount, "transfer amount");
  const parts = await preprodTransferParts({
    provider, deployment, instrument, registryNode: node.utxo, settings, payerAddress: wallet.address,
    params: { ...params, amount },
  }).catch(error => {
    if (error instanceof PreprodTransferError) {
      throw new IssuerRequestError(error.code === "network" ? 503 : 400, error.message);
    }
    throw error;
  });
  const funding = await spendableWallet(wallet);
  const built = await new TxBuilder({ provider, network: "preprod" }).build(parts, {
    payer: { changeAddress: funding.address, utxos: funding.utxos },
  });
  return { built, description: `Transfer ${amount} units of ${setup.name}` };
}

async function mintTestUsdcx(wallet: Wallet, provider: BlockfrostProvider): Promise<Prepared> {
  const funding = await spendableWallet(wallet);
  const built = await new TxBuilder({ provider, network: "preprod" }).build([
    mint.native({ script: testUsdcxScript, assets: { [USDCX_ASSET_NAME]: testUsdcxAmount } }),
    output({ address: wallet.address, value: { [testUsdcxPolicyId + USDCX_ASSET_NAME]: testUsdcxAmount } }),
  ], {
    payer: { changeAddress: wallet.address, utxos: funding.utxos },
  });
  return { built, description: "Mint 100 test USDCx to the connected Eternl wallet" };
}

export async function buildPreprodIssuer(body: unknown) {
  const request = object(body);
  const operation = request.operation;
  if (request.signingMode !== "eternl" ||
    (operation !== "create_issuer" && operation !== "issue_tokens" && operation !== "transfer_settle" &&
      operation !== "update_eligibility" && operation !== "offering" && operation !== "servicing" &&
      operation !== "mint_test_usdcx")) {
    throw new IssuerRequestError(400, "Choose an available Preprod action and connect Eternl.");
  }
  const now = Date.now();
  for (const [id, draft] of drafts) if (draft.expires < now && !draft.sending) drafts.delete(id);
  if (drafts.size >= 64) throw new IssuerRequestError(503, "Too many open transaction drafts. Try again shortly.");
  const { provider, deployment } = await context();
  const wallet = await readWallet(provider, request.wallet);
  const params = object(request.params);
  const multiParty = operation === "transfer_settle" && params.mode === "settle";
  const prepared: Prepared & { validUntil?: number } = operation === "mint_test_usdcx"
    ? await mintTestUsdcx(wallet, provider)
    : operation === "create_issuer"
    ? await previewParts(wallet, params, provider, deployment)
    : operation === "issue_tokens"
      ? await issue(wallet, params, provider, deployment)
      : operation === "transfer_settle" && !multiParty
        ? await transfer(wallet, params, provider, deployment)
        : await buildModuleAction(operation, params, await actionContext(wallet, provider, deployment,
          operation === "servicing" && (params.action === "redemption_fund" || params.action === "redemption_cancel")));
  const draftId = randomUUID();
  const draft: Draft = {
    built: prepared.built, operation, expires: Math.min(now + draftAge, prepared.validUntil ?? Infinity), sending: false,
    setup: prepared.setup, multiParty,
    ...(operation === "offering" && /^(attach|create)$/i.test(String(params.action ?? params.mode ?? "")) ? {
      offering: { policyId: String(params.policyId).trim().toLowerCase(), terms: publicOfferingTerms(params) },
    } : {}),
  };
  if (hosted()) await saveDraft(draftId, serializeDraft(draft));
  else drafts.set(draftId, draft);
  return {
    draftId, unsignedTx: prepared.built.tx, partialSign: true, requiredSigners: prepared.built.signers.keyHashes,
    summary: { description: prepared.description, feeLovelace: prepared.built.fee.toString() },
  };
}

async function buildModuleAction(operation: string, params: JsonObject, p: PreprodActionContext) {
  switch (operation) {
    case "update_eligibility": return updateEligibility(p, params);
    case "offering": return buildOffering(p, params);
    case "servicing":
      if (params.action === "settings_apply") return updateEligibility(p, { ...params, stage: "apply" });
      return buildServicing(p, params);
    case "transfer_settle": return buildSettlement(p, params);
    default: throw new IssuerRequestError(400, "Choose a supported Preprod action.");
  }
}

function serializeDraft({ built, sending: _sending, ...draft }: Draft): StoredDraft {
  return { ...draft, built: built.toJSON() };
}

async function restoreDraft(draft: StoredDraft): Promise<Draft> {
  const { provider } = await context();
  const built = await new TxBuilder({ provider, network: "preprod" }).restore(draft.built);
  return { ...draft, built, sending: false };
}

export async function getPreprodSettlementDraft(id: string) {
  const record = hosted() ? await readRecord<StoredDraft>(draftPath(id)) : undefined;
  const draft = record ? await restoreDraft(record.value) : drafts.get(id);
  if (!draft?.multiParty || draft.expires < Date.now() || draft.sent) {
    throw new IssuerRequestError(410, "This settlement draft is unavailable. Ask the buyer to build it again.");
  }
  return { draftId: id, unsignedTx: draft.built.tx, partialSign: true, requiredSigners: draft.built.signers.keyHashes };
}

export async function quotePreprodOffering(raw: unknown) {
  const { provider, deployment } = await context();
  return readOfferingQuote({
    provider, deployment, resolveInstrument: params => resolveRegisteredInstrument(provider, deployment, params),
  }, object(raw));
}

export async function listPreprodOfferings(query: URLSearchParams) {
  const policyId = query.get("policyId")?.trim().toLowerCase() ?? "";
  if (!/^[a-f0-9]{56}$/.test(policyId)) throw new IssuerRequestError(400, "Enter a valid policy ID.");
  const prefix = offeringsPrefix(policyId);
  const rows: SavedOffering[] = [];
  if (hosted()) {
    let cursor: string | undefined;
    do {
      const page = await list({ prefix, cursor });
      for (const record of await Promise.all(page.blobs.map(blob => readRecord<SavedOffering>(blob.pathname)))) {
        if (record) rows.push(record.value);
      }
      cursor = page.hasMore ? page.cursor : undefined;
    } while (cursor);
  } else {
    const folder = join(setupFolder(), prefix);
    const files = await readdir(folder).catch((error: NodeJS.ErrnoException) => {
      if (error.code !== "ENOENT") throw error;
      return [];
    });
    rows.push(...await Promise.all(files.filter(file => /^[a-f0-9]{64}\.json$/.test(file))
      .map(async file => JSON.parse(await readFile(join(folder, file), "utf8")) as SavedOffering)));
  }
  if (!rows.length) return { offerings: [] };
  const { provider, deployment } = await context();
  const { instrument } = await resolveRegisteredInstrument(provider, deployment, { policyId });
  const offerings = await Promise.all(rows.map(async row => ({
    ...row, status: await offeringStatus({ provider, deployment }, instrument.policy, row.terms) ?? "pending",
  })));
  return { offerings: offerings.sort((a, b) => a.terms.startsAt - b.terms.startsAt) };
}

function creationMessage(next: Exclude<Setup["next"], "registered">): string {
  if (next === "register_rules") return "Wallet outputs prepared. Wait for confirmation, then register rules.";
  if (next === "register_instrument") return "Rules registered. Wait for confirmation, then create settings.";
  return "Settings created. Wait for confirmation, then register the instrument.";
}

export async function submitPreprodIssuer(body: unknown) {
  const request = object(body);
  const id = value(request.draftId, 36, "transaction draft ID");
  const record = hosted() && idPattern.test(id) ? await readRecord<StoredDraft>(draftPath(id)) : undefined;
  const draft = record ? await restoreDraft(record.value) : drafts.get(id);
  if (!draft || draft.expires < Date.now()) throw new IssuerRequestError(410, "The transaction draft expired. Build it again.");
  if (request.signingMode !== "eternl" || request.operation !== draft.operation) throw new IssuerRequestError(400, "The signature request does not match this draft.");
  if (draft.sent) {
    if (draft.offering && "txHash" in draft.sent && typeof draft.sent.txHash === "string") {
      await saveOffering({ ...draft.offering, txHash: draft.sent.txHash });
    }
    return draft.sent;
  }
  if (draft.sending || (record?.value.lockedUntil ?? 0) > Date.now()) {
    throw new IssuerRequestError(409, "This transaction is already being submitted.");
  }
  const witnesses = value(request.witnesses, 65536, "wallet signature");
  let etag: string | undefined;
  if (record) {
    try {
      const lock = await saveDraft(id, { ...record.value, lockedUntil: Date.now() + 120_000 }, record.etag);
      etag = lock.etag;
    } catch (error) {
      if (error instanceof BlobPreconditionFailedError) throw new IssuerRequestError(409, "This transaction draft changed. Retry submission.");
      throw error;
    }
  }
  draft.sending = true;
  try {
    await draft.built.addWitnesses(witnesses).catch(() => {
      throw new IssuerRequestError(400, "Eternl’s signature did not match this transaction.");
    });
    if (draft.built.missing.length && draft.multiParty) {
      return { status: "awaiting_counterparty", draftId: id, missingSigners: draft.built.missing.map(signer => signer.keyHash),
        message: "Signature recorded. Share the draft ID with the other wallet on this workspace server." };
    }
    if (draft.built.missing.length) throw new IssuerRequestError(400, "Eternl did not provide all required signatures.");
    const { txHash } = await draft.built.submit();
    const setup = draft.setup;
    if (setup) await persistSetup(setup);
    const creation = setup && setup.next !== "registered" ? { id: setup.id, next: setup.next, txHash } : undefined;
    const identity = setup && setup.next === "registered"
      ? prepareIssuerInstrument((await context()).deployment, termsOf(setup))
      : undefined;
    draft.sent = {
      status: "submitted", txHash, draftId: id, creation,
      message: creation ? creationMessage(creation.next)
        : identity ? `Registration submitted. Policy ID: ${identity.policy.policyId}`
        : draft.multiParty ? "Settlement submitted."
        : draft.operation === "transfer_settle" ? "Transfer submitted."
        : draft.operation === "issue_tokens" ? "Issuance submitted."
        : draft.operation === "mint_test_usdcx" ? `Mint submitted for 100 test USDCx. Offering payment policy ID: ${testUsdcxPolicyId}`
        : "Transaction submitted.",
      ...(identity && setup ? {
        instrument: {
          network: "preprod", policyId: identity.policy.policyId, assetName: setup.name, ticker: setup.ticker,
          initialSupply: setup.terms.initialSupply,
          settingsNft: identity.settingsNft, settingsAddress: identity.settingsAddress, registryStatus: "pending", modules: [],
        },
      } : {}),
    };
    if (draft.offering) await saveOffering({ ...draft.offering, txHash });
    return draft.sent;
  } finally {
    draft.sending = false;
    if (etag) await saveDraft(id, serializeDraft(draft), etag);
  }
}
