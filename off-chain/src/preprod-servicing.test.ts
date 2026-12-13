import {
  applyParts,
  credentialToData,
  launchParts,
  nftNameFromRef,
  proposeParts,
  registryNodeToData,
  scriptAddressOf,
  scriptHashOf,
  SETTINGS_TOKEN_NAME,
  type CoreDeployment,
  type CoreScripts,
} from "@contracts-library/meshjs";
import {
  DEFAULT_PROTOCOL_PARAMETERS,
  MeshWallet,
  applyParamsToScript,
  deserializeAddress,
  deserializeDatum,
  mConStr0,
  mConStr1,
  resolveNativeScriptHash,
  serializeData,
  type Action,
  type BlockfrostProvider,
  type PartEntry,
  type UTxO,
  TxBuilder,
} from "@meshsdk/core";
import { deserializeTx, type RedeemerTag } from "@meshsdk/core-cst";
import { beforeEach, describe, expect, test } from "vitest";
import {
  instrumentConfigData,
  issuerHoldingAddress,
  issuerRegistryNode,
  prepareIssuerInstrument,
  type InstrumentTerms,
  type IssuerInstrument,
} from "./issuer.js";
import {
  prepareCheckpointAuthority,
  readCheckpoint,
  type CheckpointAuthority,
  type CheckpointReference,
} from "./servicing.js";
import {
  prepareCheckpointVote,
  prepareDistribution,
  voteCommitment,
} from "./checkpoint-modules.js";
import {
  instrumentRedemption,
  prepareInstrumentVesting,
} from "./instrument-custody.js";
import { buildServicing, PreprodServicingError } from "./preprod-servicing.js";
import type { PreprodActionContext, PreprodInstrumentState } from "./preprod-actions.js";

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

class MockPreprodProvider {
  readonly utxosByAddress = new Map<string, UTxO[]>();
  readonly blocks = new Map<string, { hash: string; time: number }>();
  latestBlock: { hash: string; time: number } = { hash: "bb".repeat(32), time: 1_700_000_000 };

  async fetchAddressUTxOs(address: string, asset?: string): Promise<UTxO[]> {
    const rows = this.utxosByAddress.get(address) ?? [];
    if (!asset) return rows;
    return rows.filter((u) => u.output.amount.some((a) => a.unit === asset));
  }

  async fetchProtocolParameters() {
    return { ...DEFAULT_PROTOCOL_PARAMETERS };
  }

  async fetchCostModels() {
    return [Array(166).fill(0), Array(175).fill(0), Array(297).fill(0)];
  }

  async evaluateTx(txHex: string) {
    return evaluateMockTx(txHex);
  }

  async fetchLatestBlock() {
    return this.latestBlock;
  }

  async get(path: string) {
    if (path === "blocks/latest") return this.latestBlock;
    if (path.startsWith("blocks/")) {
      const hash = path.slice("blocks/".length);
      const found = this.blocks.get(hash);
      if (!found) throw new Error(JSON.stringify({ status_code: 404 }));
      return found;
    }
    throw new Error(JSON.stringify({ status_code: 404 }));
  }
}

function buildMockDeployment(): CoreDeployment {
  const alwaysSucceeds = { code: "525101010023259800a518a4d136564004ae69", version: "V3" as const };
  const twoArgAlwaysSucceeds = "5352010100223259800a518a4d136564004ae681";
  const threeArgAlwaysSucceeds = "53520101002223259800a518a4d136564004ae69";
  const taggedScript = (tag: number) => ({
    code: applyParamsToScript(twoArgAlwaysSucceeds, [tag], "Mesh"),
    version: "V3" as const,
  });
  const registry = taggedScript(1);
  const transfer = taggedScript(2);
  const thirdParty = taggedScript(3);
  const unfracking = taggedScript(4);
  const issuanceLogic = taggedScript(5);
  const programmableLogicGlobal = taggedScript(6);
  const registryNodeCs = scriptHashOf(registry);
  const paramsPolicy = "11".repeat(28);
  const cborHexCs = "22".repeat(28);
  const programmableLogicBaseCred = { kind: "script" as const, hash: scriptHashOf(alwaysSucceeds) };
  const issuanceMintCode = threeArgAlwaysSucceeds;
  const registryAddress = scriptAddressOf(registryNodeCs, 0);

  const originNode: UTxO = {
    input: { txHash: "aa".repeat(32), outputIndex: 0 },
    output: {
      address: registryAddress,
      amount: [{ unit: "lovelace", quantity: "2000000" }, { unit: registryNodeCs, quantity: "1" }],
      plutusData: serializeData(
        registryNodeToData({
          key: "",
          next: "ff".repeat(28),
          mintingLogic: { kind: "key", hash: "" },
          transferLogic: { kind: "key", hash: "" },
          thirdPartyLogic: { kind: "key", hash: "" },
          unfrackingLogic: { kind: "key", hash: "" },
          globalStateCs: "",
        }),
      ),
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
    alwaysFail: alwaysSucceeds,
    protocolParams: alwaysSucceeds,
    issuanceCborHexMint: alwaysSucceeds,
    registry,
    programmableLogicBase: alwaysSucceeds,
    transfer,
    thirdParty,
    unfracking,
    issuanceLogic,
    programmableLogicGlobal,
    upgradeMultisig: alwaysSucceeds,
    alwaysFailHash: "44".repeat(28),
    cborHexCs,
    registryNodeCs,
    paramsPolicy,
    programmableLogicBaseCred,
    transferHash: scriptHashOf(transfer),
    thirdPartyHash: scriptHashOf(thirdParty),
    unfrackingHash: scriptHashOf(unfracking),
    issuanceLogicHash: scriptHashOf(issuanceLogic),
    programmableLogicGlobalHash: scriptHashOf(programmableLogicGlobal),
    upgradeMultisigHash: scriptHashOf(alwaysSucceeds),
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

async function createWallet() {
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
    stake: decoded.stakeCredentialHash,
  };
}

function makeUtxo(address: string, txPrefix: string, outputIndex: number, lovelace: bigint, extra: Record<string, bigint> = {}): UTxO {
  return {
    input: { txHash: txPrefix.repeat(32), outputIndex },
    output: {
      address,
      amount: [
        { unit: "lovelace", quantity: lovelace.toString() },
        ...Object.entries(extra).map(([unit, qty]) => ({ unit, quantity: qty.toString() })),
      ],
    },
  };
}

function refOf(input: UTxO["input"]) {
  return `${input.txHash}#${input.outputIndex}`;
}

function decodeTx(txHex: string) {
  const tx = deserializeTx(txHex);
  const body = tx.body();
  const inputs = body.inputs().values().map((i) => `${i.transactionId()}#${i.index()}`);
  const referenceInputs = body.referenceInputs()?.values().map((i) => `${i.transactionId()}#${i.index()}`) ?? [];
  const mintEntries = [...(body.mint()?.entries() ?? [])].map(([k, v]) => ({ unit: String(k), quantity: v.toString() }));
  const outputs = body.outputs().map((out, index) => ({
    index,
    address: out.address().toBech32(),
    lovelace: out.amount().coin().toString(),
    assets: [...(out.amount().multiasset()?.entries() ?? [])].map(([k, v]) => [String(k), v.toString()] as const),
    plutusData: out.datum()?.asInlineData()?.toCbor(),
    scriptRef: out.scriptRef()?.toCbor(),
  }));
  const requiredSigners = body.toCore().requiredSigners?.map(String) ?? [];
  return {
    inputs,
    referenceInputs,
    mintEntries,
    outputs,
    requiredSigners,
    validityStart: body.validityStartInterval(),
    ttl: body.ttl(),
  };
}

function makeRegistryUtxo(deployment: CoreDeployment, instrument: IssuerInstrument): UTxO {
  const nodeData = issuerRegistryNode(instrument.policy, "ff".repeat(28));
  return {
    input: { txHash: "ab".repeat(32), outputIndex: 0 },
    output: {
      address: scriptAddressOf(deployment.core.registryNodeCs, 0),
      amount: [
        { unit: "lovelace", quantity: "2000000" },
        { unit: deployment.core.registryNodeCs + instrument.policy.policyId, quantity: "1" },
      ],
      plutusData: serializeData(registryNodeToData(nodeData)),
    },
  };
}

describe("preprod-servicing domain handlers", () => {
  let provider: MockPreprodProvider;
  let deployment: CoreDeployment;
  let issuer: Awaited<ReturnType<typeof createWallet>>;
  let holder: Awaited<ReturnType<typeof createWallet>>;
  let treasury: Awaited<ReturnType<typeof createWallet>>;
  let withheld: Awaited<ReturnType<typeof createWallet>>;
  let instrument: IssuerInstrument;
  let registryNode: UTxO;
  let settingsUtxo: UTxO;
  let config: Parameters<typeof instrumentConfigData>[0];
  let walletUtxos: UTxO[];
  let settingsSeed: UTxO;
  let issueSeed: UTxO;
  let redemptionSeed: UTxO;
  let instrumentTerms: InstrumentTerms;
  let paymentUnit: string;
  let windowNow: { from: number; until: number };

  beforeEach(async () => {
    provider = new MockPreprodProvider();
    deployment = buildMockDeployment();
    issuer = await createWallet();
    holder = await createWallet();
    treasury = await createWallet();
    withheld = await createWallet();

    const paymentScript = { type: "sig" as const, keyHash: issuer.payment };
    paymentUnit = resolveNativeScriptHash(paymentScript) + "5553444378";

    settingsSeed = makeUtxo(issuer.address, "01", 0, 5_000_000n);
    issueSeed = makeUtxo(issuer.address, "02", 0, 5_000_000n);
    redemptionSeed = makeUtxo(issuer.address, "03", 0, 5_000_000n, { [paymentUnit]: 20_000_000n });
    walletUtxos = [
      settingsSeed,
      issueSeed,
      redemptionSeed,
      makeUtxo(issuer.address, "04", 0, 80_000_000n),
      makeUtxo(issuer.address, "05", 0, 80_000_000n, { [paymentUnit]: 50_000_000n }),
      makeUtxo(issuer.address, "06", 0, 10_000_000n),
    ];

    windowNow = { from: 1_700_000_000_000, until: 1_700_000_300_000 };
    provider.latestBlock = { hash: "bb".repeat(32), time: 1_700_000_000 };
    provider.blocks.set("bb".repeat(32), provider.latestBlock);
    provider.blocks.set("cc".repeat(32), { hash: "cc".repeat(32), time: 1_699_999_900 });

    const terms: InstrumentTerms = {
      settingsSeed: settingsSeed.input,
      issuanceSeed: issueSeed.input,
      issuer: { kind: "key", hash: issuer.payment },
      proposer: { kind: "key", hash: issuer.payment },
      applier: { kind: "key", hash: issuer.payment },
      applyDelay: 0,
      assetName: Buffer.from("Servicing Note").toString("hex"),
      initialSupply: 10n,
      enforceEligibility: true,
      enforceTransferStart: false,
      redemption: {
        seed: redemptionSeed.input,
        repayment: { dueAt: windowNow.from - 60_000, paymentUnit, unitPrincipal: 2_000_000n },
      },
    };
    instrumentTerms = terms;
    instrument = prepareIssuerInstrument(deployment, terms);
    registryNode = makeRegistryUtxo(deployment, instrument);
    config = {
      eligibleHolders: [
        { kind: "key", hash: issuer.stake },
        { kind: "key", hash: holder.stake },
      ],
      termsHash: "42".repeat(32),
      transferStart: null,
    };
    settingsUtxo = {
      input: { txHash: "ac".repeat(32), outputIndex: 0 },
      output: {
        address: instrument.settingsAddress,
        amount: [{ unit: "lovelace", quantity: "4000000" }, { unit: instrument.settingsNft, quantity: "1" }],
        plutusData: serializeData(mConStr0([instrumentConfigData(config), mConStr1([]), mConStr1([])])),
      },
    };
  });

  function makeContext(activeWallet = issuer, utxos = walletUtxos): PreprodActionContext {
    const excludeSet = (list?: UTxO["input"][]) => new Set((list ?? []).map(refOf));
    return {
      provider: provider as unknown as BlockfrostProvider,
      deployment,
      wallet: {
        address: activeWallet.address,
        payment: activeWallet.payment,
        utxos,
        collateral: [utxos[utxos.length - 1]],
      },
      resolveInstrument: async (): Promise<PreprodInstrumentState> => ({
        instrument,
        node: registryNode,
        settings: settingsUtxo,
        config,
        terms: instrumentTerms,
      }),
      window: async () => windowNow,
      proposeSettings: (state, next, win) =>
        proposeParts({
          script: state.instrument.settings,
          settingsUtxo: state.settings,
          datum: { current: instrumentConfigData(state.config), next: null, nextApply: null },
          newValue: instrumentConfigData(next),
          validFrom: win.from,
          proposeAuth: state.terms.proposer,
          applyDelay: state.terms.applyDelay,
          ttlMs: Math.max(1_000, win.until - win.from),
        }),
      build: async (parts: PartEntry[], description: string, options?: { exclude?: UTxO["input"][]; validUntil?: number }) => {
        const excluded = excludeSet(options?.exclude);
        const funding = utxos.filter((u) => !excluded.has(refOf(u.input)));
        const built = await new TxBuilder({
          provider: provider as unknown as BlockfrostProvider,
          network: "preprod",
        }).build(parts, {
          payer: { changeAddress: activeWallet.address, utxos: funding },
        });
        return { built, description, validUntil: options?.validUntil };
      },
    };
  }

  test("checkpoint_attach spends Settings via proposal and mints authority NFT", async () => {
    const ctx = makeContext();
    const res = await buildServicing(ctx, {
      action: "checkpoint_attach",
      policyId: instrument.policy.policyId,
      assetName: "Servicing Note",
      authoritySeed: refOf(walletUtxos[3].input),
      newTermsHash: "43".repeat(32),
    });
    expect(res.description).toContain("Attach checkpoint authority");
    expect(res.description).toContain(refOf(walletUtxos[3].input));

    const decoded = decodeTx(res.built.tx);
    expect(decoded.inputs).toContain(refOf(settingsUtxo.input));
    expect(decoded.inputs).toContain(refOf(walletUtxos[3].input));
    expect(decoded.referenceInputs).toContain(refOf(registryNode.input));
    expect(res.built.signers.keyHashes).toContain(issuer.payment);
    expect(decoded.mintEntries.some((m) => m.quantity === "1")).toBe(true);
  });

  test("checkpoint_attach rejects propose when config is unchanged from current Settings", async () => {
    const ctx = makeContext();
    await expect(
      buildServicing(ctx, {
        action: "checkpoint_attach",
        policyId: instrument.policy.policyId,
        assetName: "Servicing Note",
      }),
    ).rejects.toMatchObject({ status: 400 });
  });

  test("checkpoint_publish verifies the block and rejects mismatched record times or unpinned balances", async () => {
    const authSeed = walletUtxos[3].input;
    const authority = prepareCheckpointAuthority(
      { deployment, instrument: instrument.policy },
      authSeed,
      issuer.payment,
    );
    provider.utxosByAddress.set(authority.address, [
      {
        input: { txHash: "d1".repeat(32), outputIndex: 0 },
        output: {
          address: authority.address,
          amount: [{ unit: "lovelace", quantity: "3000000" }, { unit: authority.unit, quantity: "1" }],
          plutusData: serializeData(issuer.payment),
        },
      },
    ]);

    const ctx = makeContext();
    const explicitRes = await buildServicing(ctx, {
      action: "checkpoint_publish",
      policyId: instrument.policy.policyId,
      authoritySeed: refOf(authSeed),
      seed: refOf(walletUtxos[4].input),
      snapshotMode: "explicit",
      recordAt: windowNow.from - 100_000,
      blockHash: "cc".repeat(32),
      holders: [
        { holder: holder.address, units: "7" },
        { holder: issuer.stake, units: "3" },
      ],
    });
    const expectedName = nftNameFromRef(walletUtxos[4].input);
    expect(explicitRes.description).toContain(expectedName);
    const decodedExplicit = decodeTx(explicitRes.built.tx);
    expect(decodedExplicit.mintEntries).toEqual([{ unit: authority.hash + expectedName, quantity: "1" }]);

    // Reject missing block on Preprod
    await expect(
      buildServicing(ctx, {
        action: "checkpoint_publish",
        policyId: instrument.policy.policyId,
        authoritySeed: refOf(authSeed),
        seed: refOf(walletUtxos[4].input),
        snapshotMode: "explicit",
        recordAt: windowNow.from - 100_000,
        blockHash: "ee".repeat(32),
        holders: [{ holder: holder.stake, units: "7" }],
      }),
    ).rejects.toMatchObject({ status: 400 });

    await expect(buildServicing(ctx, {
      action: "checkpoint_publish",
      authoritySeed: refOf(authSeed),
      seed: refOf(walletUtxos[4].input),
      blockHash: "cc".repeat(32),
      recordAt: windowNow.from - 99_000,
      holders: [{ holder: holder.stake, units: "7" }],
    })).rejects.toThrow("record time must match");

    await expect(buildServicing(ctx, {
      action: "checkpoint_publish",
      authoritySeed: refOf(authSeed),
      seed: refOf(walletUtxos[4].input),
      snapshotMode: "current",
    })).rejects.toThrow("issuer-attested snapshot");
  });

  function setupLiveCheckpoint(authoritySeed: UTxO["input"], checkpointSeed: UTxO["input"]): {
    authority: CheckpointAuthority;
    checkpointRef: CheckpointReference;
  } {
    const binding = { deployment, instrument: instrument.policy };
    const authority = prepareCheckpointAuthority(binding, authoritySeed, issuer.payment);
    const cpName = nftNameFromRef(checkpointSeed);
    const cpUtxo: UTxO = {
      input: { txHash: "f1".repeat(32), outputIndex: 0 },
      output: {
        address: authority.address,
        amount: [{ unit: "lovelace", quantity: "3000000" }, { unit: authority.hash + cpName, quantity: "1" }],
        plutusData: serializeData(
          mConStr0([
            mConStr0([
              instrument.policy.policyId,
              instrument.policy.assetName,
              deployment.core.registryNodeCs,
              instrument.policy.settingsPolicy,
            ]),
            issuer.payment,
            windowNow.from - 60_000,
            "cc".repeat(32),
            [
              mConStr0([issuer.stake, 4n]),
              mConStr0([holder.stake, 6n]),
            ].sort((a, b) => (String(a) < String(b) ? -1 : 1)),
          ]),
        ),
      },
    };
    // Ensure sorted holders by stake hash in datum
    const sortedHolders = [
      { holder: issuer.stake, units: 4n },
      { holder: holder.stake, units: 6n },
    ].sort((a, b) => (a.holder < b.holder ? -1 : 1));
    cpUtxo.output.plutusData = serializeData(
      mConStr0([
        mConStr0([
          instrument.policy.policyId,
          instrument.policy.assetName,
          deployment.core.registryNodeCs,
          instrument.policy.settingsPolicy,
        ]),
        issuer.payment,
        windowNow.from - 60_000,
        "cc".repeat(32),
        sortedHolders.map((h) => mConStr0([h.holder, h.units])),
      ]),
    );
    provider.utxosByAddress.set(authority.address, [cpUtxo]);
    return { authority, checkpointRef: readCheckpoint(authority, cpName, cpUtxo) };
  }

  test("distribution_fund, distribution_claim, and distribution_reclaim preserve exact payouts, withholding, and deadlines", async () => {
    const authSeed = walletUtxos[3].input;
    const cpSeed = walletUtxos[4].input;
    const { checkpointRef } = setupLiveCheckpoint(authSeed, cpSeed);
    const distSeed = walletUtxos[3].input;
    const deadline = windowNow.from + 600_000;

    const baseDistParams = {
      policyId: instrument.policy.policyId,
      authoritySeed: refOf(authSeed),
      administrator: issuer.payment,
      checkpointName: checkpointRef.name,
      distributionSeed: refOf(distSeed),
      paymentUnit,
      gross: "10000000",
      deadline,
      reclaimAddress: treasury.address,
      withholdingAddress: withheld.address,
      withholding: [{ holder: holder.address, basisPoints: 1000 }],
    };

    const fundRes = await buildServicing(makeContext(), {
      ...baseDistParams,
      action: "distribution_fund",
    });
    const decodedFund = decodeTx(fundRes.built.tx);
    expect(decodedFund.inputs).toContain(refOf(distSeed));
    expect(decodedFund.referenceInputs).toContain(refOf(checkpointRef.utxo.input));
    expect(fundRes.built.signers.keyHashes).toContain(issuer.payment);

    // Seed live distribution state UTxO for claim
    const dist = prepareDistribution(checkpointRef, {
      seed: distSeed,
      paymentUnit,
      gross: 10_000_000n,
      deadline,
      reclaim: treasury.address,
      withholdingAddress: withheld.address,
      withholding: [{ holder: holder.stake, basisPoints: 1000 }],
    });
    const fundedState = decodedFund.outputs.find((output) => output.address === dist.address);
    expect(BigInt(fundedState?.lovelace ?? "0")).toBeGreaterThanOrEqual(3_000_000n);
    expect(fundedState?.assets).toContainEqual([paymentUnit, "10000000"]);
    expect(fundedState?.assets).toContainEqual([dist.unit, "1"]);
    const distStateUtxo: UTxO = {
      input: { txHash: "f2".repeat(32), outputIndex: 0 },
      output: {
        address: dist.address,
        amount: [
          { unit: "lovelace", quantity: "3000000" },
          { unit: dist.unit, quantity: "1" },
          { unit: paymentUnit, quantity: "10000000" },
        ],
        plutusData: serializeData(mConStr0([10_000_000n, [], mConStr0([])])),
      },
    };
    provider.utxosByAddress.set(dist.address, [distStateUtxo]);

    const holderUtxos = [
      makeUtxo(holder.address, "a1", 0, 40_000_000n),
      makeUtxo(holder.address, "a2", 0, 10_000_000n),
    ];
    const claimRes = await buildServicing(makeContext(holder, holderUtxos), {
      ...baseDistParams,
      action: "distribution_claim",
    });
    const decodedClaim = decodeTx(claimRes.built.tx);
    expect(claimRes.built.signers.keyHashes).toContain(holder.stake);
    // Holder has 6/10 -> 6,000,000 gross, 10% withheld -> 5,400,000 net + 600,000 withheld
    expect(
      decodedClaim.outputs.some(
        (o) => o.address === holder.address && o.assets.some(([u, q]) => u === paymentUnit && q === "5400000"),
      ),
    ).toBe(true);
    expect(
      decodedClaim.outputs.some(
        (o) => o.address === withheld.address && o.assets.some(([u, q]) => u === paymentUnit && q === "600000"),
      ),
    ).toBe(true);
    expect(decodedClaim.outputs.some(
      (o) => o.address === dist.address && o.lovelace === "3000000" &&
        o.assets.some(([u, q]) => u === paymentUnit && q === "4000000") &&
        o.assets.some(([u, q]) => u === dist.unit && q === "1"),
    )).toBe(true);

    // Continue from the post-claim state so reclaim only receives the unclaimed balance.
    provider.utxosByAddress.set(dist.address, [{
      input: { txHash: "f3".repeat(32), outputIndex: 0 },
      output: {
        address: dist.address,
        amount: [
          { unit: "lovelace", quantity: "3000000" },
          { unit: dist.unit, quantity: "1" },
          { unit: paymentUnit, quantity: "4000000" },
        ],
        plutusData: serializeData(mConStr0([4_000_000n, [holder.stake], mConStr0([])])),
      },
    }]);

    // Reclaim before deadline rejects 409
    await expect(
      buildServicing(makeContext(), { ...baseDistParams, action: "distribution_reclaim" }),
    ).rejects.toMatchObject({ status: 409 });

    // Advance window past deadline -> reclaim succeeds
    windowNow = { from: deadline + 1_000, until: deadline + 300_000 };
    const reclaimRes = await buildServicing(makeContext(), {
      ...baseDistParams,
      action: "distribution_reclaim",
    });
    const decodedReclaim = decodeTx(reclaimRes.built.tx);
    expect(reclaimRes.built.signers.keyHashes).toContain(issuer.payment);
    expect(
      decodedReclaim.outputs.some(
        (o) => o.address === treasury.address && o.assets.some(([u, q]) => u === paymentUnit && q === "4000000"),
      ),
    ).toBe(true);
  });

  test("vote_open, vote_commit, vote_reveal, and vote_close enforce commit-reveal salt and phases", async () => {
    const authSeed = walletUtxos[3].input;
    const cpSeed = walletUtxos[4].input;
    const { checkpointRef } = setupLiveCheckpoint(authSeed, cpSeed);
    const voteSeed = walletUtxos[3].input;
    const opensAt = windowNow.from;
    const voteDeadline = opensAt + 400_000;
    const revealDeadline = opensAt + 800_000;
    const proposalHash = "5a".repeat(32);
    const salt = "b4".repeat(32);

    const voteParams = {
      policyId: instrument.policy.policyId,
      authoritySeed: refOf(authSeed),
      administrator: issuer.payment,
      checkpointName: checkpointRef.name,
      voteSeed: refOf(voteSeed),
      proposalHash,
      choices: 2,
      opensAt,
      voteDeadline,
      revealDeadline,
    };

    const openRes = await buildServicing(makeContext(), { ...voteParams, action: "vote_open" });
    expect(openRes.built.signers.keyHashes).toContain(issuer.payment);

    const poll = prepareCheckpointVote(checkpointRef, {
      seed: voteSeed,
      proposalHash,
      choices: 2,
      opensAt,
      voteDeadline,
      revealDeadline,
    });
    const digest = voteCommitment(poll, holder.stake, 1, salt);
    const emptyState: UTxO = {
      input: { txHash: "f3".repeat(32), outputIndex: 0 },
      output: {
        address: poll.address,
        amount: [{ unit: "lovelace", quantity: "3000000" }, { unit: poll.unit, quantity: "1" }],
        plutusData: serializeData(mConStr0([mConStr0([]), [], [0n, 0n]])),
      },
    };
    provider.utxosByAddress.set(poll.address, [emptyState]);

    const holderUtxos = [
      makeUtxo(holder.address, "a3", 0, 40_000_000n),
      makeUtxo(holder.address, "a4", 0, 10_000_000n),
    ];

    // Transparent vote_cast rejected on commit-reveal poll
    await expect(
      buildServicing(makeContext(holder, holderUtxos), { ...voteParams, action: "vote_cast", choice: 1 }),
    ).rejects.toMatchObject({ status: 400 });

    const commitRes = await buildServicing(makeContext(holder, holderUtxos), {
      ...voteParams,
      action: "vote_commit",
      choice: 1,
      salt,
    });
    expect(commitRes.built.signers.keyHashes).toContain(holder.stake);

    // Update live state with committed ballot
    const committedState: UTxO = {
      ...emptyState,
      input: { txHash: "f4".repeat(32), outputIndex: 0 },
      output: {
        ...emptyState.output,
        plutusData: serializeData(
          mConStr0([mConStr0([]), [mConStr0([holder.stake, mConStr0([digest]), mConStr1([])])], [0n, 0n]]),
        ),
      },
    };
    provider.utxosByAddress.set(poll.address, [committedState]);

    // Move to reveal window
    windowNow = { from: voteDeadline + 1_000, until: revealDeadline - 1_000 };
    await expect(
      buildServicing(makeContext(holder, holderUtxos), {
        ...voteParams,
        action: "vote_reveal",
        choice: 0,
        salt,
      }),
    ).rejects.toMatchObject({ status: 400 });

    const revealRes = await buildServicing(makeContext(holder, holderUtxos), {
      ...voteParams,
      action: "vote_reveal",
      choice: 1,
      salt,
    });
    expect(revealRes.built.signers.keyHashes).toContain(holder.stake);

    // Move past revealDeadline -> close poll
    windowNow = { from: revealDeadline + 1_000, until: revealDeadline + 300_000 };
    const closeRes = await buildServicing(makeContext(), { ...voteParams, action: "vote_close" });
    expect(decodeTx(closeRes.built.tx).inputs).toContain(refOf(committedState.input));
  });

  test("vesting_attach, settings_apply, vesting_fund, vesting_release, and vesting_revoke complete end-to-end", async () => {
    const vestSeed = walletUtxos[3].input;
    const startsAt = windowNow.from - 100_000;
    const cliff = startsAt + 50_000;
    const endsAt = startsAt + 300_000;
    const vestParams = {
      policyId: instrument.policy.policyId,
      administrator: issuer.payment,
      vestingSeed: refOf(vestSeed),
      beneficiary: holder.address,
      reserve: issuer.address,
      amount: "4",
      startsAt,
      cliff,
      endsAt,
      revocable: true,
    };

    const attachRes = await buildServicing(makeContext(), { ...vestParams, action: "vesting_attach" });
    const decodedAttach = decodeTx(attachRes.built.tx);
    expect(decodedAttach.inputs).toContain(refOf(settingsUtxo.input));
    expect(decodedAttach.inputs).toContain(refOf(vestSeed));
    expect(attachRes.built.signers.keyHashes).toContain(issuer.payment);

    const vesting = prepareInstrumentVesting(
      { deployment, instrument: instrument.policy },
      {
        seed: vestSeed,
        administrator: issuer.payment,
        beneficiary: holder.stake,
        reserve: issuer.stake,
        amount: 4n,
        startsAt,
        cliff,
        endsAt,
        revocable: true,
      },
    );

    // Simulate pending Settings proposal containing vesting.escrow
    const nextConfig = {
      ...config,
      eligibleHolders: [...config.eligibleHolders, vesting.escrow],
    };
    settingsUtxo = {
      ...settingsUtxo,
      input: { txHash: "ad".repeat(32), outputIndex: 0 },
      output: {
        ...settingsUtxo.output,
        plutusData: serializeData(
          mConStr0([
            instrumentConfigData(config),
            mConStr0([instrumentConfigData(nextConfig)]),
            mConStr0([windowNow.from - 1_000]),
          ]),
        ),
      },
    };

    const vestingState: UTxO = {
      input: { txHash: "f5".repeat(32), outputIndex: 0 },
      output: {
        address: vesting.address,
        amount: [{ unit: "lovelace", quantity: "3000000" }, { unit: vesting.unit, quantity: "1" }],
        plutusData: serializeData(mConStr0([0n, mConStr0([])])),
      },
    };
    provider.utxosByAddress.set(vesting.address, [vestingState]);

    // Fund before settings_apply must fail with 409 pointing to pending proposal
    await expect(
      buildServicing(makeContext(), { ...vestParams, action: "vesting_fund" }),
    ).rejects.toMatchObject({ status: 409 });

    const applyRes = await buildServicing(makeContext(), {
      action: "settings_apply",
      policyId: instrument.policy.policyId,
    });
    expect(decodeTx(applyRes.built.tx).inputs).toContain(refOf(settingsUtxo.input));

    // Update settings to applied config
    config = nextConfig;
    settingsUtxo = {
      ...settingsUtxo,
      input: { txHash: "ae".repeat(32), outputIndex: 0 },
      output: {
        ...settingsUtxo.output,
        plutusData: serializeData(mConStr0([instrumentConfigData(config), mConStr1([]), mConStr1([])])),
      },
    };

    const unit = instrument.policy.policyId + instrument.policy.assetName;
    const issuerHoldingAddr = issuerHoldingAddress(deployment, issuer.stake);
    provider.utxosByAddress.set(issuerHoldingAddr, [
      makeUtxo(issuerHoldingAddr, "e5", 0, 2_000_000n, { [unit]: 4n }),
    ]);

    const fundRes = await buildServicing(makeContext(), { ...vestParams, action: "vesting_fund" });
    const decodedFund = decodeTx(fundRes.built.tx);
    expect(decodedFund.outputs.some((o) => o.address === vesting.escrowAddress)).toBe(true);

    // Put funded holding in escrow -> test release & revoke
    const escrowHolding = makeUtxo(vesting.escrowAddress, "e6", 0, 2_000_000n, { [unit]: 4n });
    provider.utxosByAddress.set(vesting.escrowAddress, [escrowHolding]);

    const holderUtxos = [
      makeUtxo(holder.address, "a5", 0, 40_000_000n),
      makeUtxo(holder.address, "a6", 0, 10_000_000n),
    ];
    const releaseRes = await buildServicing(makeContext(holder, holderUtxos), {
      ...vestParams,
      action: "vesting_release",
      quantity: "1",
    });
    expect(releaseRes.built.signers.keyHashes).toContain(holder.stake);

    const revokeRes = await buildServicing(makeContext(), {
      ...vestParams,
      action: "vesting_revoke",
    });
    expect(revokeRes.built.signers.keyHashes).toContain(issuer.payment);
  });

  test("redemption_fund, redemption_publish_ref, redemption_redeem, and redemption_cancel enforce 0.3.0 rules", async () => {
    const redemption = instrumentRedemption({ deployment, instrument: instrument.policy });
    const ctx = makeContext();

    const fundRes = await buildServicing(ctx, {
      action: "redemption_fund",
      policyId: instrument.policy.policyId,
    });
    const decodedFund = decodeTx(fundRes.built.tx);
    expect(decodedFund.inputs).toContain(refOf(redemptionSeed.input));
    expect(decodedFund.mintEntries).toEqual([{ unit: redemption.unit, quantity: "1" }]);

    const pubRefRes = await buildServicing(ctx, {
      action: "redemption_publish_ref",
      policyId: instrument.policy.policyId,
    });
    const publishedRefOut = decodeTx(pubRefRes.built.tx).outputs.find((o) => o.address === redemption.address && o.scriptRef);
    expect(publishedRefOut).toBeDefined();

    // Seed live redemption state + ref script + holder tokens for redeem
    const stateUtxo: UTxO = {
      input: { txHash: "f7".repeat(32), outputIndex: 0 },
      output: {
        address: redemption.address,
        amount: [
          { unit: "lovelace", quantity: "4000000" },
          { unit: redemption.unit, quantity: "1" },
          { unit: paymentUnit, quantity: "20000000" },
        ],
        plutusData: serializeData(mConStr0([0n])),
      },
    };
    const refUtxo: UTxO = {
      input: { txHash: "f8".repeat(32), outputIndex: 0 },
      output: {
        address: redemption.address,
        amount: [{ unit: "lovelace", quantity: publishedRefOut!.lovelace }],
        scriptRef: publishedRefOut!.scriptRef,
        scriptHash: redemption.hash,
      },
    };
    provider.utxosByAddress.set(redemption.address, [stateUtxo, refUtxo]);

    const unit = instrument.policy.policyId + instrument.policy.assetName;
    const holderHoldingAddr = issuerHoldingAddress(deployment, holder.stake);
    provider.utxosByAddress.set(holderHoldingAddr, [
      makeUtxo(holderHoldingAddr, "e7", 0, 2_000_000n, { [unit]: 5n }),
    ]);
    const holderUtxos = [
      makeUtxo(holder.address, "a7", 0, 40_000_000n),
      makeUtxo(holder.address, "a8", 0, 10_000_000n),
    ];

    const redeemRes = await buildServicing(makeContext(holder, holderUtxos), {
      action: "redemption_redeem",
      policyId: instrument.policy.policyId,
      quantity: "3",
    });
    const decodedRedeem = decodeTx(redeemRes.built.tx);
    expect(decodedRedeem.referenceInputs).toContain(refOf(refUtxo.input));
    expect(decodedRedeem.mintEntries).toEqual([{ unit, quantity: "-3" }]);
    // 3 units * 2_000_000 principal = 6_000_000 paymentUnit payout
    expect(
      decodedRedeem.outputs.some(
        (o) => o.address === holder.address && o.assets.some(([u, q]) => u === paymentUnit && q === "6000000"),
      ),
    ).toBe(true);

    // Cancel unissued redemption spends reserved issuanceSeed and burns vault NFT
    const cancelRes = await buildServicing(ctx, {
      action: "redemption_cancel",
      policyId: instrument.policy.policyId,
      recipientAddress: treasury.address,
    });
    const decodedCancel = decodeTx(cancelRes.built.tx);
    expect(decodedCancel.inputs).toContain(refOf(issueSeed.input));
    expect(decodedCancel.mintEntries).toEqual([{ unit: redemption.unit, quantity: "-1" }]);
    expect(
      decodedCancel.outputs.some(
        (o) => o.address === treasury.address && o.assets.some(([u, q]) => u === paymentUnit && q === "20000000"),
      ),
    ).toBe(true);
  });

  test("rejects non-preprod deployment and unsupported actions", async () => {
    const ctx = makeContext();
    await expect(
      buildServicing(ctx, { action: "unknown_op", policyId: instrument.policy.policyId }),
    ).rejects.toBeInstanceOf(PreprodServicingError);

    deployment.config.networkId = 1;
    await expect(
      buildServicing(ctx, { action: "redemption_publish_ref", policyId: instrument.policy.policyId }),
    ).rejects.toMatchObject({ status: 503 });
  });
});
