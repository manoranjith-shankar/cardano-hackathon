import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  applyScript,
  credentialToData,
  registryNodeToData,
  scriptAddressOf,
  scriptHashOf,
  type CoreDeployment,
  type CoreScripts,
} from "@contracts-library/meshjs";
import {
  DEFAULT_PROTOCOL_PARAMETERS,
  MeshWallet,
  applyParamsToScript,
  deserializeAddress,
  mConStr0,
  mConStr1,
  resolveTxHash,
  serializeData,
  type Action,
  type UTxO,
} from "@meshsdk/core";
import {
  deserializeTx,
  toTxUnspentOutput,
  type RedeemerTag,
} from "@meshsdk/core-cst";
import { afterAll, beforeEach, describe, expect, test, vi } from "vitest";
import { bundledBlueprint, findValidator } from "./blueprint.js";
import {
  instrumentConfigData,
  issuerHoldingAddress,
  prepareIssuerInstrument,
  readIssuerRegistryNode,
  type InstrumentTerms,
} from "./issuer.js";

const mockState = vi.hoisted(() => ({
  utxosByAddress: new Map<string, UTxO[]>(),
  txStatus: new Map<string, { valid_contract?: boolean } | undefined>(),
  submitted: [] as string[],
  submitCalls: 0,
  deployment: undefined as CoreDeployment | undefined,
}));

const REDEEMER_TAG_MAP: Record<number, Action["tag"]> = {
  0: "SPEND",
  1: "MINT",
  2: "CERT",
  3: "REWARD",
};

function evaluateMockTx(txHex: string): Action[] {
  const tx = deserializeTx(txHex);
  const redeemers = tx.witnessSet().redeemers();
  if (!redeemers) return [];
  return redeemers.values().map((redeemer) => ({
    tag: REDEEMER_TAG_MAP[redeemer.tag() as RedeemerTag] ?? "SPEND",
    index: Number(redeemer.index()),
    budget: { mem: 100_000, steps: 50_000_000 },
  }));
}

vi.mock("@meshsdk/core", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@meshsdk/core")>();
  class MockBlockfrostProvider {
    async fetchAddressUTxOs(address: string, asset?: string): Promise<UTxO[]> {
      const rows = mockState.utxosByAddress.get(address) ?? [];
      if (!asset) return rows;
      return rows.filter((u) => u.output.amount.some((a) => a.unit === asset));
    }
    async fetchAssetMetadata() {
      return undefined;
    }
    async fetchProtocolParameters() {
      return { ...actual.DEFAULT_PROTOCOL_PARAMETERS };
    }
    async fetchCostModels() {
      return [
        Array(166).fill(0),
        Array(175).fill(0),
        Array(297).fill(0),
      ];
    }
    async evaluateTx(txHex: string) {
      return evaluateMockTx(txHex);
    }
    async submitTx(signedTx: string) {
      mockState.submitCalls += 1;
      mockState.submitted.push(signedTx);
      return actual.resolveTxHash(signedTx);
    }
    async get(path: string) {
      if (path === "blocks/latest") return { time: Math.floor(Date.now() / 1000) };
      if (path.startsWith("txs/")) {
        const hash = path.slice(4);
        if (!mockState.txStatus.has(hash)) {
          throw new Error(JSON.stringify({ status_code: 404 }));
        }
        const entry = mockState.txStatus.get(hash);
        if (!entry) throw new Error(JSON.stringify({ status_code: 404 }));
        return entry;
      }
      return undefined;
    }
  }
  return { ...actual, BlockfrostProvider: MockBlockfrostProvider };
});

vi.mock("./preprod.js", () => ({
  loadPreprodConfig: () => ({
    ok: true,
    provider: { kind: "blockfrost", url: "https://mock-preprod.invalid/api/v0/" },
  }),
}));

vi.mock("./preprod-core.js", () => ({
  loadPreprodCore: async () => {
    if (!mockState.deployment) throw new Error("Mock deployment not initialized.");
    return mockState.deployment;
  },
}));

import { buildPreprodIssuer, getPreprodSettlementDraft, IssuerRequestError, listPreprodOwnedInstruments, submitPreprodIssuer } from "./preprod-issuer.js";

const tempDir = mkdtempSync(join(tmpdir(), "preprod-issuer-test-"));
const originalPreprodDir = process.env.ISSUER_PREPROD_DIR;
process.env.ISSUER_PREPROD_DIR = tempDir;

afterAll(() => {
  if (originalPreprodDir === undefined) delete process.env.ISSUER_PREPROD_DIR;
  else process.env.ISSUER_PREPROD_DIR = originalPreprodDir;
  rmSync(tempDir, { recursive: true, force: true });
});

function buildMockDeployment(): CoreDeployment {
  const blueprint = bundledBlueprint!;
  const alwaysSucceeds = { code: "525101010023259800a518a4d136564004ae69", version: "V3" as const };
  const dummyScript = alwaysSucceeds;
  const registry = alwaysSucceeds;
  const registryNodeCs = scriptHashOf(registry);
  const paramsPolicy = "11".repeat(28);
  const cborHexCs = "22".repeat(28);
  const programmableLogicBaseCred = { kind: "script" as const, hash: scriptHashOf(dummyScript) };
  const issuanceMintCode = findValidator(blueprint, "transfer_rule.withdraw");
  const registryAddress = scriptAddressOf(registryNodeCs, 0);
  const global = {
    ...alwaysSucceeds,
    code: applyParamsToScript("5352010100223259800a518a4d136564004ae681", [11], "Mesh"),
  };

  const originNode: UTxO = {
    input: { txHash: "aa".repeat(32), outputIndex: 0 },
    output: {
      address: registryAddress,
      amount: [{ unit: "lovelace", quantity: "2000000" }, { unit: registryNodeCs, quantity: "1" }],
      plutusData: serializeData(registryNodeToData({
        key: "",
        next: "ff".repeat(28),
        mintingLogic: { kind: "key", hash: "" },
        transferLogic: { kind: "key", hash: "" },
        thirdPartyLogic: { kind: "key", hash: "" },
        unfrackingLogic: { kind: "key", hash: "" },
        globalStateCs: "",
      })),
    },
  };
  const protocolParams: UTxO = {
    input: { txHash: "bb".repeat(32), outputIndex: 0 },
    output: {
      address: scriptAddressOf(paramsPolicy, 0),
      amount: [{ unit: "lovelace", quantity: "2000000" }, { unit: paramsPolicy + "50726f746f636f6c506172616d73", quantity: "1" }],
      plutusData: serializeData(mConStr0([])),
    },
  };
  const cborHex: UTxO = {
    input: { txHash: "cc".repeat(32), outputIndex: 0 },
    output: {
      address: scriptAddressOf("44".repeat(28), 0),
      amount: [{ unit: "lovelace", quantity: "2000000" }, { unit: cborHexCs + "49737375616e636543626f72486578", quantity: "1" }],
      plutusData: serializeData(mConStr0(["", ""])),
    },
  };

  const core: CoreScripts = {
    alwaysFail: dummyScript,
    protocolParams: dummyScript,
    issuanceCborHexMint: dummyScript,
    registry,
    programmableLogicBase: dummyScript,
    transfer: dummyScript,
    thirdParty: dummyScript,
    unfracking: dummyScript,
    issuanceLogic: dummyScript,
    programmableLogicGlobal: global,
    upgradeMultisig: dummyScript,
    alwaysFailHash: "44".repeat(28),
    cborHexCs,
    registryNodeCs,
    paramsPolicy,
    programmableLogicBaseCred,
    transferHash: scriptHashOf(dummyScript),
    thirdPartyHash: scriptHashOf(dummyScript),
    unfrackingHash: scriptHashOf(dummyScript),
    issuanceLogicHash: scriptHashOf(dummyScript),
    programmableLogicGlobalHash: scriptHashOf(global),
    upgradeMultisigHash: scriptHashOf(dummyScript),
  };

  return {
    config: {
      networkId: 0,
      maxInlineDatumBytes: 16384,
      alwaysFailNonce: "",
      protocolParamsRef: protocolParams.input,
      registryRef: originNode.input,
      cborHexRef: cborHex.input,
      upgradeConfigRef: { txHash: "dd".repeat(32), outputIndex: 0 },
    },
    core,
    refs: { protocolParams, cborHex, originNode },
    issuanceMintCode,
  };
}

async function createTestWallet() {
  const wallet = new MeshWallet({
    networkId: 0,
    key: { type: "mnemonic", words: MeshWallet.brew() as string[] },
  });
  await wallet.init();
  const address = await wallet.getChangeAddress();
  const decoded = deserializeAddress(address);
  return {
    wallet,
    address,
    payment: decoded.pubKeyHash,
    owner: decoded.stakeCredentialHash || decoded.pubKeyHash,
  };
}

function encodeWallet(address: string, utxos: UTxO[]) {
  return {
    networkId: 0,
    changeAddress: address,
    utxos: utxos.map((u) => toTxUnspentOutput(u).toCbor()),
    collateral: [],
  };
}

async function signWitnesses(wallet: MeshWallet, unsignedTx: string): Promise<string> {
  const signed = await wallet.signTx(unsignedTx, true);
  return deserializeTx(signed).witnessSet().toCbor();
}

function decodeTxSummary(txHex: string) {
  const body = deserializeTx(txHex).body();
  const mintEntries = [...(body.mint()?.entries() ?? [])].map(([assetId, qty]) => ({
    unit: String(assetId),
    quantity: qty.toString(),
  }));
  const inputs = body.inputs().values().map((i) => `${i.transactionId()}#${i.index()}`);
  const referenceInputs = body.referenceInputs()?.values().map((i) => `${i.transactionId()}#${i.index()}`) ?? [];
  const outputs = body.outputs().map((out) => ({
    address: out.address().toBech32(),
    lovelace: out.amount().coin().toString(),
    assets: [...(out.amount().multiasset()?.entries() ?? [])].map(([k, v]) => [String(k), v.toString()]),
  }));
  return { mintEntries, inputs, referenceInputs, outputs };
}

function makeWalletUtxos(address: string, txPrefix: string, lovelaces: bigint[]): UTxO[] {
  return lovelaces.map((lovelace, outputIndex) => ({
    input: { txHash: txPrefix.repeat(32), outputIndex },
    output: { address, amount: [{ unit: "lovelace", quantity: lovelace.toString() }] },
  }));
}

function refOf(input: UTxO["input"]) {
  return `${input.txHash}#${input.outputIndex}`;
}

describe("preprod-issuer split registration stages", () => {
  beforeEach(() => {
    mockState.utxosByAddress.clear();
    mockState.txStatus.clear();
    mockState.submitted.length = 0;
    mockState.submitCalls = 0;
    mockState.deployment = buildMockDeployment();
  });

  test("mints the shared test USDCx asset to the connected wallet", async () => {
    const buyer = await createTestWallet();
    const utxos = makeWalletUtxos(buyer.address, "e1", [20_000_000n]);
    mockState.utxosByAddress.set(buyer.address, utxos);
    const draft = await buildPreprodIssuer({
      operation: "mint_test_usdcx",
      signingMode: "eternl",
      wallet: encodeWallet(buyer.address, utxos),
      params: {},
    });
    const { mintEntries, outputs } = decodeTxSummary(draft.unsignedTx);
    expect(mintEntries).toEqual([{ unit: expect.stringMatching(/^[a-f0-9]{56}5553444378$/), quantity: "100000000" }]);
    const [{ unit, quantity }] = mintEntries;
    expect(outputs).toContainEqual(expect.objectContaining({
      address: buyer.address, assets: [[unit, quantity]],
    }));
    const result = await submitPreprodIssuer({
      operation: "mint_test_usdcx",
      draftId: draft.draftId,
      signingMode: "eternl",
      witnesses: await signWitnesses(buyer.wallet, draft.unsignedTx),
    });
    expect(result.message).toContain(unit.slice(0, 56));
    expect(mockState.submitCalls).toBe(1);
  });

  test("executes register_rules -> register_instrument (Settings only) -> finish_registration (registry + protocolParams + live Settings ref) -> registered", async () => {
    const deployment = mockState.deployment!;
    const issuer = await createTestWallet();
    const initialUtxos = makeWalletUtxos(issuer.address, "10", [50_000_000n, 50_000_000n, 50_000_000n, 20_000_000n]);
    mockState.utxosByAddress.set(issuer.address, initialUtxos);
    mockState.utxosByAddress.set(deployment.refs.originNode.output.address, [deployment.refs.originNode]);

    const params = {
      assetName: "Split Test Note",
      ticker: "STN",
      initialSupply: "1000",
      modules: { eligibilityRequired: true },
      termsHash: "a5".repeat(32),
    };

    // 1. Build register_rules directly (wallet already has collateral + 2 seeds + funding)
    const rulesDraft = await buildPreprodIssuer({
      operation: "create_issuer",
      signingMode: "eternl",
      wallet: encodeWallet(issuer.address, initialUtxos),
      params,
    });
    expect(rulesDraft.summary.description).toBe("Register the instrument’s rules");
    const rulesSummary = decodeTxSummary(rulesDraft.unsignedTx);
    expect(rulesSummary.mintEntries).toEqual([]);

    const rulesSubmit = await submitPreprodIssuer({
      draftId: rulesDraft.draftId,
      operation: "create_issuer",
      signingMode: "eternl",
      witnesses: await signWitnesses(issuer.wallet, rulesDraft.unsignedTx),
    });
    expect(rulesSubmit.creation).toEqual({
      id: expect.stringMatching(/^[0-9a-f-]{36}$/),
      next: "register_instrument",
      txHash: resolveTxHash(rulesDraft.unsignedTx),
    });
    expect(typeof rulesSubmit.creation!.txHash).toBe("string");
    expect(rulesSubmit.message).toContain("create settings");

    // Verify submit response retry behavior
    const retryRulesSubmit = await submitPreprodIssuer({
      draftId: rulesDraft.draftId,
      operation: "create_issuer",
      signingMode: "eternl",
      witnesses: "unused-on-retry",
    });
    expect(retryRulesSubmit).toEqual(rulesSubmit);
    expect(mockState.submitCalls).toBe(1);

    const creationId = rulesSubmit.creation!.id;
    const savedAfterRules = JSON.parse(readFileSync(join(tempDir, `${creationId}.json`), "utf8"));
    const settingsSeedRef = refOf(savedAfterRules.terms.settingsSeed);
    const issuanceSeedRef = refOf(savedAfterRules.terms.issuanceSeed);
    expect(rulesSummary.inputs).not.toContain(settingsSeedRef);
    expect(rulesSummary.inputs).not.toContain(issuanceSeedRef);

    // Unconfirmed previous tx must reject with 409
    await expect(buildPreprodIssuer({
      operation: "create_issuer",
      signingMode: "eternl",
      wallet: encodeWallet(issuer.address, initialUtxos),
      params: { ...params, creationId },
    })).rejects.toMatchObject({ status: 409 });

    // Mark rules tx confirmed
    mockState.txStatus.set(rulesSubmit.txHash, { valid_contract: true });

    // register_instrument still requires settingsSeed
    await expect(buildPreprodIssuer({
      operation: "create_issuer",
      signingMode: "eternl",
      wallet: encodeWallet(issuer.address, initialUtxos.filter((u) => refOf(u.input) !== settingsSeedRef)),
      params: { ...params, creationId },
    })).rejects.toMatchObject({ status: 409 });

    // 2. Build register_instrument -> Settings creation ONLY
    const settingsDraft = await buildPreprodIssuer({
      operation: "create_issuer",
      signingMode: "eternl",
      wallet: encodeWallet(issuer.address, initialUtxos),
      params: { ...params, creationId },
    });
    expect(settingsDraft.summary.description).toBe("Create instrument settings");

    const instrument = prepareIssuerInstrument(deployment, {
      ...savedAfterRules.terms,
      initialSupply: BigInt(savedAfterRules.terms.initialSupply),
    } as InstrumentTerms);
    const settingsSummary = decodeTxSummary(settingsDraft.unsignedTx);
    expect(settingsSummary.inputs).toContain(settingsSeedRef);
    expect(settingsSummary.inputs).not.toContain(issuanceSeedRef);
    expect(settingsSummary.referenceInputs).toEqual([]);
    expect(settingsSummary.mintEntries).toEqual([
      { unit: instrument.settingsNft, quantity: "1" },
    ]);

    const settingsSubmit = await submitPreprodIssuer({
      draftId: settingsDraft.draftId,
      operation: "create_issuer",
      signingMode: "eternl",
      witnesses: await signWitnesses(issuer.wallet, settingsDraft.unsignedTx),
    });
    expect(settingsSubmit.creation).toEqual({
      id: creationId,
      next: "finish_registration",
      txHash: resolveTxHash(settingsDraft.unsignedTx),
    });
    expect(settingsSubmit.message).toContain("register the instrument");

    const savedAfterSettings = JSON.parse(readFileSync(join(tempDir, `${creationId}.json`), "utf8"));
    expect(savedAfterSettings.next).toBe("finish_registration");
    expect(savedAfterSettings.terms.settingsSeed).toEqual(savedAfterRules.terms.settingsSeed);
    expect(savedAfterSettings.terms.issuanceSeed).toEqual(savedAfterRules.terms.issuanceSeed);

    // Mark settings tx confirmed on-chain, and simulate settingsSeed being SPENT!
    mockState.txStatus.set(settingsSubmit.txHash, { valid_contract: true });
    const postSettingsWalletUtxos = initialUtxos.filter((u) => refOf(u.input) !== settingsSeedRef);
    mockState.utxosByAddress.set(issuer.address, postSettingsWalletUtxos);

    // 3a. Missing live Settings UTxO must fail before building finish_registration
    await expect(buildPreprodIssuer({
      operation: "create_issuer",
      signingMode: "eternl",
      wallet: encodeWallet(issuer.address, postSettingsWalletUtxos),
      params: { ...params, creationId },
    })).rejects.toMatchObject({ status: 409 });

    // 3b. Mismatched live Settings config must fail verification
    const mismatchedConfig = instrumentConfigData({
      eligibleHolders: savedAfterSettings.config.eligibleHolders,
      termsHash: "00".repeat(32),
      transferStart: null,
    });
    mockState.utxosByAddress.set(instrument.settingsAddress, [{
      input: { txHash: settingsSubmit.txHash, outputIndex: 0 },
      output: {
        address: instrument.settingsAddress,
        amount: [{ unit: "lovelace", quantity: "3000000" }, { unit: instrument.settingsNft, quantity: "1" }],
        plutusData: serializeData(mConStr0([mismatchedConfig, mConStr1([]), mConStr1([])])),
      },
    }]);
    await expect(buildPreprodIssuer({
      operation: "create_issuer",
      signingMode: "eternl",
      wallet: encodeWallet(issuer.address, postSettingsWalletUtxos),
      params: { ...params, creationId },
    })).rejects.toMatchObject({ status: 409 });

    // 3b-ii. Live Settings UTxO missing inline datum fails cleanly
    mockState.utxosByAddress.set(instrument.settingsAddress, [{
      input: { txHash: settingsSubmit.txHash, outputIndex: 0 },
      output: {
        address: instrument.settingsAddress,
        amount: [{ unit: "lovelace", quantity: "3000000" }, { unit: instrument.settingsNft, quantity: "1" }],
      },
    }]);
    await expect(buildPreprodIssuer({
      operation: "create_issuer",
      signingMode: "eternl",
      wallet: encodeWallet(issuer.address, postSettingsWalletUtxos),
      params: { ...params, creationId },
    })).rejects.toMatchObject({ status: 503 });

    // 3c. Put matching live Settings UTxO on-chain and verify finish_registration works WITHOUT settingsSeed in wallet!
    const validSettingsDatum = mConStr0([instrumentConfigData(savedAfterSettings.config), mConStr1([]), mConStr1([])]);
    const liveSettingsUtxo: UTxO = {
      input: { txHash: settingsSubmit.txHash, outputIndex: 0 },
      output: {
        address: instrument.settingsAddress,
        amount: [{ unit: "lovelace", quantity: "3000000" }, { unit: instrument.settingsNft, quantity: "1" }],
        plutusData: serializeData(validSettingsDatum),
      },
    };
    mockState.utxosByAddress.set(instrument.settingsAddress, [liveSettingsUtxo]);

    const regDraft = await buildPreprodIssuer({
      operation: "create_issuer",
      signingMode: "eternl",
      wallet: encodeWallet(issuer.address, postSettingsWalletUtxos),
      params: { ...params, creationId },
    });
    expect(regDraft.summary.description).toBe("Register the instrument in the CIP-113 registry");

    const regSummary = decodeTxSummary(regDraft.unsignedTx);
    // Must mint ONLY the registry node NFT (no Settings NFT!)
    expect(regSummary.mintEntries).toEqual([
      { unit: deployment.core.registryNodeCs + instrument.policy.policyId, quantity: "1" },
    ]);
    // Must include template (cborHex), protocolParams, AND live Settings UTxO as reference inputs
    expect(regSummary.referenceInputs).toEqual(expect.arrayContaining([
      refOf(deployment.refs.cborHex.input),
      refOf(deployment.refs.protocolParams.input),
      refOf(liveSettingsUtxo.input),
    ]));
    expect(regSummary.referenceInputs).toHaveLength(3);
    // Must NOT spend the reserved issuanceSeed
    expect(regSummary.inputs).not.toContain(issuanceSeedRef);
    // Verify the registry node output binds to the instrument's Settings policy and scripts
    const rawRegOutputs = deserializeTx(regDraft.unsignedTx).body().outputs();
    const newNodeOutput = rawRegOutputs.find((out) =>
      [...(out.amount().multiasset()?.entries() ?? [])].some(
        ([k, v]) => String(k) === deployment.core.registryNodeCs + instrument.policy.policyId && v === 1n,
      ),
    );
    expect(newNodeOutput).toBeDefined();
    const regNodeUtxo: UTxO = {
      input: { txHash: resolveTxHash(regDraft.unsignedTx), outputIndex: rawRegOutputs.indexOf(newNodeOutput!) },
      output: {
        address: newNodeOutput!.address().toBech32(),
        amount: [
          { unit: "lovelace", quantity: newNodeOutput!.amount().coin().toString() },
          ...[...(newNodeOutput!.amount().multiasset()?.entries() ?? [])].map(([k, v]) => ({
            unit: String(k),
            quantity: v.toString(),
          })),
        ],
        plutusData: newNodeOutput!.datum()?.asInlineData()?.toCbor(),
      },
    };
    const parsedNode = readIssuerRegistryNode(deployment, regNodeUtxo);
    expect(parsedNode.key).toBe(instrument.policy.policyId);
    expect(parsedNode.globalStateCs).toBe(instrument.policy.settingsPolicy);

    // 3d. Submit finish_registration -> registered semantics
    const regSubmit = await submitPreprodIssuer({
      draftId: regDraft.draftId,
      operation: "create_issuer",
      signingMode: "eternl",
      witnesses: await signWitnesses(issuer.wallet, regDraft.unsignedTx),
    });
    expect(regSubmit.creation).toBeUndefined();
    expect(regSubmit.instrument).toMatchObject({
      network: "preprod",
      policyId: instrument.policy.policyId,
      assetName: "Split Test Note",
      ticker: "STN",
      initialSupply: "1000",
      settingsNft: instrument.settingsNft,
      settingsAddress: instrument.settingsAddress,
      registryStatus: "pending",
    });

    const savedFinal = JSON.parse(readFileSync(join(tempDir, `${creationId}.json`), "utf8"));
    expect(savedFinal.next).toBe("registered");
    expect(savedFinal.terms.settingsSeed).toEqual(savedAfterRules.terms.settingsSeed);
    expect(savedFinal.terms.issuanceSeed).toEqual(savedAfterRules.terms.issuanceSeed);

    // A buyer creates the settlement and both wallets must sign that transaction body.
    mockState.utxosByAddress.set(regNodeUtxo.output.address, [regNodeUtxo]);
    const buyer = await createTestWallet();
    const issuerLookup = { networkId: 0, changeAddress: issuer.address };
    const buyerLookup = { networkId: 0, changeAddress: buyer.address };
    await expect(listPreprodOwnedInstruments(issuerLookup)).resolves.toMatchObject({
      instruments: [{
        instrumentId: creationId, policyId: instrument.policy.policyId, assetName: "Split Test Note",
        settingsNft: instrument.settingsNft, heldQuantity: "0", isIssuer: true,
      }],
    });
    await expect(listPreprodOwnedInstruments(buyerLookup)).resolves.toMatchObject({ instruments: [] });
    liveSettingsUtxo.output.plutusData = serializeData(mConStr0([
      instrumentConfigData({
        ...savedAfterSettings.config,
        eligibleHolders: [...savedAfterSettings.config.eligibleHolders, { kind: "key", hash: buyer.owner }],
      }),
      mConStr1([]),
      mConStr1([]),
    ]));
    const buyerFunds = makeWalletUtxos(buyer.address, "96", [25_000_000n, 10_000_000n]);
    mockState.utxosByAddress.set(buyer.address, buyerFunds);
    const holdingAddress = issuerHoldingAddress(deployment, issuer.owner);
    const [holding] = makeWalletUtxos(holdingAddress, "97", [3_000_000n]);
    holding.output.amount.push({ unit: instrument.policy.policyId + instrument.policy.assetName, quantity: "10" });
    mockState.utxosByAddress.set(holdingAddress, [holding]);
    const settlement = await buildPreprodIssuer({
      operation: "transfer_settle",
      signingMode: "eternl",
      wallet: encodeWallet(buyer.address, buyerFunds),
      params: { mode: "settle", policyId: instrument.policy.policyId, sellerAddress: issuer.address, amount: "4", priceAda: "5" },
    });
    expect(decodeTxSummary(settlement.unsignedTx).outputs).toEqual(expect.arrayContaining([
      expect.objectContaining({ address: issuer.address, lovelace: "5000000" }),
      expect.objectContaining({ address: issuerHoldingAddress(deployment, buyer.owner),
        assets: [[instrument.policy.policyId + instrument.policy.assetName, "4"]] }),
    ]));
    const request = { draftId: settlement.draftId, operation: "transfer_settle", signingMode: "eternl" };
    const beforeSettlement = mockState.submitCalls;
    expect(await submitPreprodIssuer({
      ...request, witnesses: await signWitnesses(buyer.wallet, settlement.unsignedTx),
    })).toMatchObject({ status: "awaiting_counterparty", missingSigners: [issuer.owner] });
    expect(mockState.submitCalls).toBe(beforeSettlement);
    const shared = await getPreprodSettlementDraft(settlement.draftId);
    expect(shared.unsignedTx).toBe(settlement.unsignedTx);
    const result = await submitPreprodIssuer({
      ...request, witnesses: await issuer.wallet.signTxWitnesses(shared.unsignedTx, [issuer.owner]),
    });
    expect(result).toMatchObject({ status: "submitted", txHash: resolveTxHash(settlement.unsignedTx) });
    expect(mockState.submitCalls).toBe(beforeSettlement + 1);
    await expect(getPreprodSettlementDraft(settlement.draftId)).rejects.toThrow();

    const buyerHoldingAddress = issuerHoldingAddress(deployment, buyer.owner);
    const buyerHoldings = makeWalletUtxos(buyerHoldingAddress, "98", [3_000_000n, 3_000_000n]);
    buyerHoldings.forEach(utxo => utxo.output.amount.push({
      unit: instrument.policy.policyId + instrument.policy.assetName, quantity: "2",
    }));
    mockState.utxosByAddress.set(buyerHoldingAddress, buyerHoldings);
    await expect(listPreprodOwnedInstruments(buyerLookup)).resolves.toMatchObject({
      instruments: [{ policyId: instrument.policy.policyId, heldQuantity: "4", isIssuer: false }],
    });

    // 4. Subsequent create_issuer call with same creationId rejects as already registered
    await expect(buildPreprodIssuer({
      operation: "create_issuer",
      signingMode: "eternl",
      wallet: encodeWallet(issuer.address, postSettingsWalletUtxos),
      params: { ...params, creationId },
    })).rejects.toMatchObject({ status: 409 });
  });

  test("resumes legacy setup saved at register_instrument into Settings creation then finish_registration", async () => {
    const deployment = mockState.deployment!;
    const issuer = await createTestWallet();
    const initialUtxos = makeWalletUtxos(issuer.address, "20", [5_000_000n, 5_000_000n, 30_000_000n, 30_000_000n]);
    mockState.utxosByAddress.set(issuer.address, initialUtxos);
    mockState.utxosByAddress.set(deployment.refs.originNode.output.address, [deployment.refs.originNode]);

    const legacyId = "00000000-0000-4000-8000-000000000001";
    const rulesTxHash = "99".repeat(32);
    mockState.txStatus.set(rulesTxHash, { valid_contract: true });

    const legacySetup = {
      id: legacyId,
      owner: issuer.owner,
      name: "Legacy Resumed Note",
      ticker: "LRN",
      config: {
        termsHash: "c3".repeat(32),
        transferStart: null,
        eligibleHolders: [{ kind: "key", hash: issuer.owner }],
      },
      terms: {
        issuer: { kind: "key", hash: issuer.payment },
        proposer: { kind: "key", hash: issuer.payment },
        applier: { kind: "key", hash: issuer.payment },
        applyDelay: 0,
        assetName: Buffer.from("Legacy Resumed Note").toString("hex"),
        initialSupply: "20",
        enforceEligibility: true,
        enforceTransferStart: false,
        settingsSeed: initialUtxos[0].input,
        issuanceSeed: initialUtxos[1].input,
      },
      next: "register_instrument",
      txHash: rulesTxHash,
    };
    writeFileSync(join(tempDir, `${legacyId}.json`), JSON.stringify(legacySetup), "utf8");

    const instrument = prepareIssuerInstrument(deployment, {
      ...legacySetup.terms,
      initialSupply: BigInt(legacySetup.terms.initialSupply),
    } as InstrumentTerms);

    const settingsDraft = await buildPreprodIssuer({
      operation: "create_issuer",
      signingMode: "eternl",
      wallet: encodeWallet(issuer.address, initialUtxos),
      params: {
        creationId: legacyId,
        assetName: "Legacy Resumed Note",
        initialSupply: "20",
        modules: { eligibilityRequired: true },
        termsHash: "c3".repeat(32),
      },
    });
    const settingsSummary = decodeTxSummary(settingsDraft.unsignedTx);
    expect(settingsSummary.mintEntries).toEqual([{ unit: instrument.settingsNft, quantity: "1" }]);
    expect(settingsSummary.inputs).toContain(refOf(initialUtxos[0].input));
    expect(settingsSummary.inputs).not.toContain(refOf(initialUtxos[1].input));

    const settingsSubmit = await submitPreprodIssuer({
      draftId: settingsDraft.draftId,
      operation: "create_issuer",
      signingMode: "eternl",
      witnesses: await signWitnesses(issuer.wallet, settingsDraft.unsignedTx),
    });
    expect(settingsSubmit.creation).toEqual({
      id: legacyId,
      next: "finish_registration",
      txHash: resolveTxHash(settingsDraft.unsignedTx),
    });

    // Advance to finish_registration without settingsSeed in wallet
    mockState.txStatus.set(settingsSubmit.txHash, { valid_contract: true });
    const postSettingsUtxos = initialUtxos.slice(1);
    mockState.utxosByAddress.set(issuer.address, postSettingsUtxos);
    const legacySettingsUtxo: UTxO = {
      input: { txHash: settingsSubmit.txHash, outputIndex: 0 },
      output: {
        address: instrument.settingsAddress,
        amount: [{ unit: "lovelace", quantity: "3000000" }, { unit: instrument.settingsNft, quantity: "1" }],
        plutusData: serializeData(mConStr0([instrumentConfigData(legacySetup.config as Parameters<typeof instrumentConfigData>[0]), mConStr1([]), mConStr1([])])),
      },
    };
    mockState.utxosByAddress.set(instrument.settingsAddress, [legacySettingsUtxo]);

    const regDraft = await buildPreprodIssuer({
      operation: "create_issuer",
      signingMode: "eternl",
      wallet: encodeWallet(issuer.address, postSettingsUtxos),
      params: {
        creationId: legacyId,
        assetName: "Legacy Resumed Note",
        initialSupply: "20",
        modules: { eligibilityRequired: true },
        termsHash: "c3".repeat(32),
      },
    });
    const regSummary = decodeTxSummary(regDraft.unsignedTx);
    expect(regSummary.mintEntries).toEqual([
      { unit: deployment.core.registryNodeCs + instrument.policy.policyId, quantity: "1" },
    ]);
    expect(regSummary.referenceInputs).toEqual(expect.arrayContaining([
      refOf(deployment.refs.cborHex.input),
      refOf(deployment.refs.protocolParams.input),
      refOf(legacySettingsUtxo.input),
    ]));
    expect(regSummary.referenceInputs).toHaveLength(3);
    expect(regSummary.inputs).not.toContain(refOf(initialUtxos[1].input));
  });

  test("rejects finish_registration if issuanceSeed is missing or previous tx failed", async () => {
    const deployment = mockState.deployment!;
    const issuer = await createTestWallet();
    const utxos = makeWalletUtxos(issuer.address, "30", [5_000_000n, 30_000_000n, 30_000_000n]);
    mockState.utxosByAddress.set(issuer.address, utxos);
    mockState.utxosByAddress.set(deployment.refs.originNode.output.address, [deployment.refs.originNode]);

    const id = "00000000-0000-4000-8000-000000000002";
    const settingsTxHash = "88".repeat(32);
    const setup = {
      id,
      owner: issuer.owner,
      name: "Missing Seed Note",
      config: { termsHash: "d4".repeat(32), transferStart: null, eligibleHolders: [{ kind: "key", hash: issuer.owner }] },
      terms: {
        issuer: { kind: "key", hash: issuer.payment },
        proposer: { kind: "key", hash: issuer.payment },
        applier: { kind: "key", hash: issuer.payment },
        applyDelay: 0,
        assetName: Buffer.from("Missing Seed Note").toString("hex"),
        initialSupply: "50",
        enforceEligibility: true,
        enforceTransferStart: false,
        settingsSeed: { txHash: "77".repeat(32), outputIndex: 0 },
        issuanceSeed: utxos[0].input,
      },
      next: "finish_registration",
      txHash: settingsTxHash,
    };
    writeFileSync(join(tempDir, `${id}.json`), JSON.stringify(setup), "utf8");

    // Failed previous tx -> 409
    mockState.txStatus.set(settingsTxHash, { valid_contract: false });
    await expect(buildPreprodIssuer({
      operation: "create_issuer",
      signingMode: "eternl",
      wallet: encodeWallet(issuer.address, utxos),
      params: { creationId: id, assetName: "Missing Seed Note", initialSupply: "50", modules: { eligibilityRequired: true }, termsHash: "d4".repeat(32) },
    })).rejects.toThrow(/failed on Preprod/);

    // Confirmed previous tx, missing issuanceSeed -> 409
    mockState.txStatus.set(settingsTxHash, { valid_contract: true });
    await expect(buildPreprodIssuer({
      operation: "create_issuer",
      signingMode: "eternl",
      wallet: encodeWallet(issuer.address, utxos.slice(1)),
      params: { creationId: id, assetName: "Missing Seed Note", initialSupply: "50", modules: { eligibilityRequired: true }, termsHash: "d4".repeat(32) },
    })).rejects.toMatchObject({ status: 409 });
  });

  test("prepares wallet outputs when unsplit and rejects register_rules if settingsSeed is later spent", async () => {
    const deployment = mockState.deployment!;
    const issuer = await createTestWallet();
    const singleUtxo = makeWalletUtxos(issuer.address, "40", [50_000_000n]);
    mockState.utxosByAddress.set(issuer.address, singleUtxo);
    mockState.utxosByAddress.set(deployment.refs.originNode.output.address, [deployment.refs.originNode]);

    const params = {
      assetName: "Prep Note",
      initialSupply: "100",
      modules: { eligibilityRequired: true },
      termsHash: "e5".repeat(32),
    };

    const prepDraft = await buildPreprodIssuer({
      operation: "create_issuer",
      signingMode: "eternl",
      wallet: encodeWallet(issuer.address, singleUtxo),
      params,
    });
    expect(prepDraft.summary.description).toBe("Prepare wallet outputs for issuer setup");

    const prepSubmit = await submitPreprodIssuer({
      draftId: prepDraft.draftId,
      operation: "create_issuer",
      signingMode: "eternl",
      witnesses: await signWitnesses(issuer.wallet, prepDraft.unsignedTx),
    });
    expect(prepSubmit.creation).toEqual({
      id: expect.stringMatching(/^[0-9a-f-]{36}$/),
      next: "register_rules",
      txHash: resolveTxHash(prepDraft.unsignedTx),
    });

    const creationId = prepSubmit.creation!.id;
    const saved = JSON.parse(readFileSync(join(tempDir, `${creationId}.json`), "utf8"));
    mockState.txStatus.set(prepSubmit.txHash, { valid_contract: true });

    // Wallet only has issuanceSeed + funding, missing settingsSeed -> register_rules must fail 409
    const missingSettingsSeedUtxos: UTxO[] = [
      {
        input: saved.terms.issuanceSeed,
        output: { address: issuer.address, amount: [{ unit: "lovelace", quantity: "2000000" }] },
      },
      {
        input: { txHash: prepSubmit.txHash, outputIndex: 2 },
        output: { address: issuer.address, amount: [{ unit: "lovelace", quantity: "5000000" }] },
      },
      {
        input: { txHash: prepSubmit.txHash, outputIndex: 3 },
        output: { address: issuer.address, amount: [{ unit: "lovelace", quantity: "30000000" }] },
      },
    ];
    mockState.utxosByAddress.set(issuer.address, missingSettingsSeedUtxos);
    await expect(buildPreprodIssuer({
      operation: "create_issuer",
      signingMode: "eternl",
      wallet: encodeWallet(issuer.address, missingSettingsSeedUtxos),
      params: { ...params, creationId },
    })).rejects.toMatchObject({ status: 409 });
  });
});
