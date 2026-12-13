import {
  applyParts,
  launchParts,
  proposeParts,
  registryNodeToData,
  scriptAddressOf,
  scriptHashOf,
  type CoreDeployment,
  type CoreScripts,
} from "@contracts-library/meshjs";
import {
  DEFAULT_PROTOCOL_PARAMETERS,
  MeshWallet,
  OfflineEvaluator,
  TxBuilder,
  applyParamsToScript,
  deserializeAddress,
  mConStr0,
  resolveTxHash,
  serializeData,
  type UTxO,
} from "@meshsdk/core";
import { deserializeTx } from "@meshsdk/core-cst";
import { describe, expect, test } from "vitest";
import { bundledBlueprint } from "./blueprint.js";
import {
  instrumentConfigData,
  issueInitialParts,
  issuerHoldingAddress,
  issuerIssueAction,
  prepareIssuerInstrument,
  registerIssuerParts,
  type InstrumentTerms,
} from "./issuer.js";
import { PreprodInputError, type PreprodActionContext, type PreprodInstrumentState } from "./preprod-actions.js";
import { buildOffering, offeringStatus, publicOfferingTerms, readOfferingQuote } from "./preprod-offering.js";
import { USDCX_ASSET_NAME, USDCX_POLICIES, prepareUsdcxOffering, readUsdcxOffering } from "./usdcx-sto.js";

class MockPreprodProvider {
  readonly utxosByAddress = new Map<string, UTxO[]>();
  latestTimeSec = Math.floor(Date.now() / 1000);
  private readonly evaluator = new OfflineEvaluator(this as never, "preprod");

  setUtxos(address: string, utxos: UTxO[]) {
    this.utxosByAddress.set(address, utxos);
  }

  addUtxo(utxo: UTxO) {
    const existing = this.utxosByAddress.get(utxo.output.address) ?? [];
    this.utxosByAddress.set(utxo.output.address, [...existing, utxo]);
  }

  removeUtxo(input: UTxO["input"]) {
    for (const [address, rows] of this.utxosByAddress.entries()) {
      const filtered = rows.filter(
        (u) => !(u.input.txHash === input.txHash && u.input.outputIndex === input.outputIndex),
      );
      if (filtered.length !== rows.length) {
        this.utxosByAddress.set(address, filtered);
      }
    }
  }

  applyBuiltTx(txHex: string) {
    const tx = deserializeTx(txHex);
    const body = tx.body();
    const txHash = resolveTxHash(txHex);
    for (const input of body.inputs().values()) {
      this.removeUtxo({
        txHash: String(input.transactionId()),
        outputIndex: Number(input.index()),
      });
    }
    const outputs = body.outputs();
    for (let i = 0; i < outputs.length; i++) {
      const out = outputs[i];
      const assets = [...(out.amount().multiasset()?.entries() ?? [])].map(([unit, qty]) => ({
        unit: String(unit),
        quantity: qty.toString(),
      }));
      this.addUtxo({
        input: { txHash, outputIndex: i },
        output: {
          address: out.address().toBech32(),
          amount: [{ unit: "lovelace", quantity: out.amount().coin().toString() }, ...assets],
          plutusData: out.datum()?.asInlineData()?.toCbor(),
        },
      });
    }
    return txHash;
  }

  async fetchUTxOs(hash: string, index?: number): Promise<UTxO[]> {
    const all = [...this.utxosByAddress.values()].flat().filter((u) => u.input.txHash === hash);
    return index === undefined ? all : all.filter((u) => u.input.outputIndex === index);
  }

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
    return this.evaluator.evaluateTx(txHex);
  }

  async get(path: string) {
    if (path === "blocks/latest") return { time: this.latestTimeSec };
    throw new Error(JSON.stringify({ status_code: 404 }));
  }
}

function buildMockDeployment(): CoreDeployment {
  const alwaysSucceeds = { code: "525101010023259800a518a4d136564004ae69", version: "V3" as const };
  const twoArgAlwaysSucceeds = "5352010100223259800a518a4d136564004ae681";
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
  const issuanceMintCode = "53520101002223259800a518a4d136564004ae69";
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
    stake: decoded.stakeCredentialHash!,
  };
}

function makeContext(
  provider: MockPreprodProvider,
  deployment: CoreDeployment,
  walletAddress: string,
  payment: string,
  getInstrumentState: () => PreprodInstrumentState,
): PreprodActionContext {
  const window = async () => {
    const from = provider.latestTimeSec * 1000;
    return { from, until: from + 180_000 };
  };
  return {
    provider: provider as never,
    deployment,
    wallet: {
      address: walletAddress,
      payment,
      utxos: provider.utxosByAddress.get(walletAddress) ?? [],
      collateral: [],
    },
    resolveInstrument: async () => getInstrumentState(),
    window,
    proposeSettings(state, next, bounds) {
      return proposeParts({
        script: state.instrument.settings,
        settingsUtxo: state.settings,
        datum: { current: instrumentConfigData(state.config), next: null, nextApply: null },
        newValue: instrumentConfigData(next),
        proposeAuth: state.terms.proposer,
        applyDelay: state.terms.applyDelay,
        validFrom: bounds.from,
        ttlMs: bounds.until - bounds.from,
      });
    },
    async build(parts, description, options) {
      const excluded = new Set((options?.exclude ?? []).map((u) => `${u.txHash}#${u.outputIndex}`));
      let validUntil = options?.validUntil ?? (await window()).until;
      let validFrom: number | undefined;
      const txParts: unknown[] = [];
      function collect(part: unknown) {
        if (part && typeof part === "object" && !("kind" in part)) {
          for (const entry of part as Iterable<unknown>) collect(entry);
          return;
        }
        const p = part as { kind?: string; from?: number; until?: number };
        if (p?.kind === "validity") {
          if (p.from !== undefined) validFrom = Math.max(validFrom ?? p.from, p.from);
          if (p.until !== undefined) validUntil = Math.min(validUntil, p.until);
        } else {
          txParts.push(part);
        }
      }
      for (const part of parts) collect(part);
      const utxos = (provider.utxosByAddress.get(walletAddress) ?? []).filter(
        (u) => !excluded.has(`${u.input.txHash}#${u.input.outputIndex}`),
      );
      const built = await new TxBuilder({ provider: provider as never, network: "preprod" }).build(
        [...(txParts as never[]), { kind: "validity", from: validFrom, until: validUntil } as never],
        { payer: { changeAddress: walletAddress, utxos } },
      );
      return { built, description, validUntil };
    },
  };
}

describe("preprod-offering Create offering and Buy units", () => {
  test("executes Create offering -> apply -> fund -> activate -> quote -> Buy units across multiple buyers -> finalize with Plutus V3 evaluation", async () => {
    expect(bundledBlueprint).not.toBeNull();
    const provider = new MockPreprodProvider();
    const deployment = buildMockDeployment();
    provider.setUtxos(deployment.refs.originNode.output.address, [deployment.refs.originNode]);
    provider.setUtxos(deployment.refs.protocolParams.output.address, [deployment.refs.protocolParams]);
    provider.setUtxos(deployment.refs.cborHex.output.address, [deployment.refs.cborHex]);

    const issuer = await createTestWallet();
    const buyerA = await createTestWallet();
    const buyerB = await createTestWallet();
    const unapprovedBuyer = await createTestWallet();
    const treasury = await createTestWallet();
    const usdcxUnit = USDCX_POLICIES.preprod + USDCX_ASSET_NAME;

    const settingsSeed: UTxO = {
      input: { txHash: "10".repeat(32), outputIndex: 0 },
      output: { address: issuer.address, amount: [{ unit: "lovelace", quantity: "5000000" }] },
    };
    const issuanceSeed: UTxO = {
      input: { txHash: "10".repeat(32), outputIndex: 1 },
      output: { address: issuer.address, amount: [{ unit: "lovelace", quantity: "5000000" }] },
    };
    const offeringSeed: UTxO = {
      input: { txHash: "10".repeat(32), outputIndex: 2 },
      output: { address: issuer.address, amount: [{ unit: "lovelace", quantity: "5000000" }] },
    };
    const issuerFunding: UTxO = {
      input: { txHash: "10".repeat(32), outputIndex: 3 },
      output: { address: issuer.address, amount: [{ unit: "lovelace", quantity: "50000000" }] },
    };
    provider.setUtxos(issuer.address, [settingsSeed, issuanceSeed, offeringSeed, issuerFunding]);

    provider.setUtxos(buyerA.address, [
      {
        input: { txHash: "20".repeat(32), outputIndex: 0 },
        output: {
          address: buyerA.address,
          amount: [
            { unit: "lovelace", quantity: "50000000" },
            { unit: usdcxUnit, quantity: "100000000" },
          ],
        },
      },
      {
        input: { txHash: "20".repeat(32), outputIndex: 1 },
        output: { address: buyerA.address, amount: [{ unit: "lovelace", quantity: "10000000" }] },
      },
    ]);
    provider.setUtxos(buyerB.address, [
      {
        input: { txHash: "21".repeat(32), outputIndex: 0 },
        output: {
          address: buyerB.address,
          amount: [
            { unit: "lovelace", quantity: "50000000" },
            { unit: usdcxUnit, quantity: "100000000" },
          ],
        },
      },
      {
        input: { txHash: "21".repeat(32), outputIndex: 1 },
        output: { address: buyerB.address, amount: [{ unit: "lovelace", quantity: "10000000" }] },
      },
    ]);
    provider.setUtxos(unapprovedBuyer.address, [
      {
        input: { txHash: "22".repeat(32), outputIndex: 0 },
        output: {
          address: unapprovedBuyer.address,
          amount: [
            { unit: "lovelace", quantity: "50000000" },
            { unit: usdcxUnit, quantity: "100000000" },
          ],
        },
      },
      {
        input: { txHash: "22".repeat(32), outputIndex: 1 },
        output: { address: unapprovedBuyer.address, amount: [{ unit: "lovelace", quantity: "10000000" }] },
      },
    ]);

    const auth = { kind: "key" as const, hash: issuer.payment };
    const terms: InstrumentTerms = {
      settingsSeed: settingsSeed.input,
      issuanceSeed: issuanceSeed.input,
      issuer: auth,
      proposer: auth,
      applier: auth,
      applyDelay: 0,
      assetName: Buffer.from("Test STO").toString("hex"),
      initialSupply: 20n,
      enforceEligibility: true,
      enforceTransferStart: false,
    };
    const instrument = prepareIssuerInstrument(deployment, terms);
    const initialConfig = {
      termsHash: "a5".repeat(32),
      transferStart: null,
      eligibleHolders: [
        { kind: "key" as const, hash: issuer.stake },
        { kind: "key" as const, hash: buyerA.stake },
        { kind: "key" as const, hash: buyerB.stake },
      ],
    };

    const builder = new TxBuilder({ provider: provider as never, network: "preprod" });
    const launchTx = await builder.build(
      [
        ...launchParts({
          script: instrument.settings,
          seedUtxo: settingsSeed,
          applyAuth: auth,
          datum: { current: instrumentConfigData(initialConfig), next: null, nextApply: null },
          minUtxoLovelace: 3_000_000n,
        }),
        ...registerIssuerParts({
          deployment,
          policy: instrument.policy,
          covering: deployment.refs.originNode,
          issuer: auth,
        }),
      ],
      { payer: { changeAddress: issuer.address, utxos: [issuerFunding] } },
    );
    provider.applyBuiltTx(launchTx.tx);

    let activeConfig = initialConfig;
    const getState = (): PreprodInstrumentState => {
      const node = provider.utxosByAddress.get(deployment.refs.originNode.output.address)!.find((u) =>
        u.output.amount.some((a) => a.unit === deployment.core.registryNodeCs + instrument.policy.policyId),
      )!;
      const settings = provider.utxosByAddress.get(instrument.settingsAddress)![0];
      return { instrument, node, settings, config: activeConfig, terms };
    };

    const st1 = getState();
    const issueTx = await builder.build(
      issueInitialParts({
        deployment,
        policy: instrument.policy,
        node: st1.node,
        seed: issuanceSeed,
        issuer: auth,
        allocations: [{ owner: issuer.stake, quantity: 20n }],
        issueAction: issuerIssueAction(st1.settings, st1.node),
      }),
      {
        payer: {
          changeAddress: issuer.address,
          utxos: (provider.utxosByAddress.get(issuer.address) ?? []).filter(
            (u) => u.input.txHash !== offeringSeed.input.txHash || u.input.outputIndex !== offeringSeed.input.outputIndex,
          ),
        },
      },
    );
    provider.applyBuiltTx(issueTx.tx);

    const offeringParams = {
      policyId: instrument.policy.policyId,
      seed: offeringSeed.input,
      administrator: issuer.payment,
      reserve: issuer.stake,
      treasury: treasury.address,
      startsAt: provider.latestTimeSec * 1000 + 100_000,
      endsAt: provider.latestTimeSec * 1000 + 800_000,
      tiers: [{ capacity: "10", price: "1000000" }, { capacity: "10", price: "2000000" }],
      minimum: "1000000",
      investorLimit: "20000000",
    };

    // Invalid Create offering terms must surface as PreprodInputError (400), never 503
    const badCtx = makeContext(provider, deployment, issuer.address, issuer.payment, getState);
    await expect(
      buildOffering(badCtx, { ...offeringParams, endsAt: offeringParams.startsAt, action: "attach" }),
    ).rejects.toBeInstanceOf(PreprodInputError);

    // 1. Create offering (attach) + verify issuer witness signing
    const attachPrepared = await buildOffering(badCtx, { ...offeringParams, action: "attach" });
    const savedTerms = JSON.parse(JSON.stringify(publicOfferingTerms(offeringParams)));
    await expect(offeringStatus(badCtx, instrument.policy, savedTerms)).resolves.toBeUndefined();
    const issuerAttachSigned = await issuer.wallet.signTx(attachPrepared.built.tx, true);
    await attachPrepared.built.addWitnesses(deserializeTx(issuerAttachSigned).witnessSet().toCbor());
    expect(attachPrepared.built.missing).toEqual([]);
    provider.applyBuiltTx(attachPrepared.built.tx);
    await expect(offeringStatus(badCtx, instrument.policy, savedTerms)).resolves.toBe("draft");
    const paymentPolicyId = "ab".repeat(28);
    const customTerms = publicOfferingTerms({ ...offeringParams, paymentPolicyId });
    expect(customTerms.paymentPolicyId).toBe(paymentPolicyId);
    await expect(offeringStatus(badCtx, instrument.policy, customTerms)).resolves.toBeUndefined();

    // 2. Apply settings proposal
    const sale = prepareUsdcxOffering(deployment, instrument.policy, {
      seed: offeringSeed.input,
      payment: "preprod",
      administrator: issuer.payment,
      reserve: issuer.stake,
      treasury: treasury.address,
      startsAt: offeringParams.startsAt,
      endsAt: offeringParams.endsAt,
      tiers: [{ capacity: 10n, price: 1_000_000n }, { capacity: 10n, price: 2_000_000n }],
      minimum: 1_000_000n,
      investorLimit: 20_000_000n,
    });
    activeConfig = {
      ...initialConfig,
      eligibleHolders: [...initialConfig.eligibleHolders, sale.escrow],
    };
    const applyTx = await builder.build(
      applyParts({
        script: instrument.settings,
        settingsUtxo: getState().settings,
        datum: {
          current: instrumentConfigData(initialConfig),
          next: instrumentConfigData(activeConfig),
          nextApply: provider.latestTimeSec * 1000 + 180_000,
        },
        applyAuth: auth,
        validFrom: provider.latestTimeSec * 1000 + 180_000,
      }),
      { payer: { changeAddress: issuer.address, utxos: provider.utxosByAddress.get(issuer.address) ?? [] } },
    );
    provider.latestTimeSec += 200;
    provider.applyBuiltTx(applyTx.tx);

    // Buying before activation fails cleanly with PreprodInputError
    const buyerCtxA0 = makeContext(provider, deployment, buyerA.address, buyerA.payment, getState);
    await expect(
      buildOffering(buyerCtxA0, { ...offeringParams, action: "buy", quantity: "1", maxCost: "1000000" }),
    ).rejects.toThrow(/Activate the offering/);

    // 3. Fund & Activate
    const fundCtx = makeContext(provider, deployment, issuer.address, issuer.payment, getState);
    const fundPrepared = await buildOffering(fundCtx, { ...offeringParams, action: "fund" });
    provider.applyBuiltTx(fundPrepared.built.tx);

    // Advance chain time to just before startsAt to verify early buy error, then enter sale window
    provider.latestTimeSec = Math.floor(offeringParams.startsAt / 1000) - 20;
    const actPrepared = await buildOffering(fundCtx, { ...offeringParams, action: "activate" });
    provider.applyBuiltTx(actPrepared.built.tx);
    await expect(offeringStatus(fundCtx, instrument.policy, savedTerms)).resolves.toBe("active");

    const buyerCtxEarly = makeContext(provider, deployment, buyerA.address, buyerA.payment, getState);
    await expect(
      buildOffering(buyerCtxEarly, { ...offeringParams, action: "buy", quantity: "1", maxCost: "1000000" }),
    ).rejects.toThrow(/not started/);

    provider.latestTimeSec = Math.floor(offeringParams.startsAt / 1000) + 10;

    // 4. Quote purchase
    const quote = await readOfferingQuote(fundCtx, { ...offeringParams, quantity: "12" });
    expect(quote).toMatchObject({ status: "active", sold: "0", available: "20", cost: "14000000" });

    // Unapproved buyer fails cleanly with PreprodInputError before tx evaluation
    const unapprovedCtx = makeContext(provider, deployment, unapprovedBuyer.address, unapprovedBuyer.payment, getState);
    await expect(
      buildOffering(unapprovedCtx, { ...offeringParams, action: "buy", quantity: "2", maxCost: "2000000" }),
    ).rejects.toThrow(/Holder eligibility/);

    // Insufficient maxCost or missing USDCx fails cleanly with PreprodInputError
    const buyerCtxA = makeContext(provider, deployment, buyerA.address, buyerA.payment, getState);
    await expect(
      buildOffering(buyerCtxA, { ...offeringParams, action: "buy", quantity: "12", maxCost: "13000000" }),
    ).rejects.toThrow(/exceeds your maximum payment/);

    const poorBuyer = await createTestWallet();
    provider.setUtxos(poorBuyer.address, [
      { input: { txHash: "23".repeat(32), outputIndex: 0 }, output: { address: poorBuyer.address, amount: [{ unit: "lovelace", quantity: "50000000" }] } },
    ]);
    activeConfig = {
      ...activeConfig,
      eligibleHolders: [...activeConfig.eligibleHolders, { kind: "key", hash: poorBuyer.stake }],
    };
    const poorCtx = makeContext(provider, deployment, poorBuyer.address, poorBuyer.payment, getState);
    await expect(
      buildOffering(poorCtx, { ...offeringParams, action: "buy", quantity: "1", maxCost: "1000000" }),
    ).rejects.toThrow(/Preprod USDCx/);

    // 5. First Buy units (12 units for 14 USDCx) - verify stake + payment witnesses & min-ADA bump!
    const buyAPrepared = await buildOffering(buyerCtxA, {
      ...offeringParams,
      action: "buy",
      quantity: "12",
      maxCost: "14000000",
    });
    const buyerAPaymentWitness = await buyerA.wallet.signTx(buyAPrepared.built.tx, true);
    const buyerAStakeWitness = await buyerA.wallet.signTxWitnesses(buyAPrepared.built.tx, [buyerA.stake]);
    await buyAPrepared.built.addWitnesses(deserializeTx(buyerAPaymentWitness).witnessSet().toCbor());
    await buyAPrepared.built.addWitnesses(buyerAStakeWitness);
    expect(buyAPrepared.built.missing).toEqual([]);
    provider.applyBuiltTx(buyAPrepared.built.tx);

    // 6. Second Buy units from a different buyer (8 units for 16 USDCx) - datum grows again!
    const quote2 = await readOfferingQuote(fundCtx, { ...offeringParams, quantity: "8" });
    expect(quote2).toMatchObject({ status: "active", sold: "12", available: "8", cost: "16000000" });

    const buyerCtxB = makeContext(provider, deployment, buyerB.address, buyerB.payment, getState);
    const buyBPrepared = await buildOffering(buyerCtxB, {
      ...offeringParams,
      action: "buy",
      quantity: "8",
      maxCost: "16000000",
    });
    provider.applyBuiltTx(buyBPrepared.built.tx);

    const finalState = readUsdcxOffering(sale, provider.utxosByAddress.get(sale.stateAddress)![0]);
    expect(finalState.sold).toBe(20n);
    expect(finalState.raised).toBe(30_000_000n);
    expect(finalState.investors).toHaveLength(2);
    expect(provider.utxosByAddress.get(issuerHoldingAddress(deployment, buyerA.stake))).toHaveLength(1);
    expect(provider.utxosByAddress.get(issuerHoldingAddress(deployment, buyerB.stake))).toHaveLength(1);
    expect(provider.utxosByAddress.get(treasury.address)).toHaveLength(2);
  });
});
