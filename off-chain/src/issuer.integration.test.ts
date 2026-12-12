import { readFileSync } from "node:fs";
import { applyParts, launchParts, proposalTiming, proposeParts, registerWithdrawalScript, type CoreDeployment } from "@contracts-library/meshjs";
import { addWitnesses, deserializeAddress, deserializeDatum, mConStr0, mint, output, resolveFingerprint, resolveNativeScriptHash, type PartEntry, type UTxO } from "@meshsdk/core";
import { expect, test } from "vitest";
import {
  buildWith, chainNowMs, fundedAccount, makeProvider, waitForTx, waitUntilChainTimeMs, type Account,
} from "../test-fixtures/issuer-core/devnet.js";
import {
  describeIssuerInstrument, instrumentConfigData, issueInitialParts, issuerHoldingAddress, issuerIssueAction, issuerSettlementParts,
  issuerTransferAction, issuerTransferParts, prepareIssuerInstrument, readIssuerRegistryNode,
  registerIssuerParts, verifyIssuerRegistration,
} from "./issuer.js";
import {
  USDCX_ASSET_NAME, USDCX_POLICIES, attachUsdcxOfferingParts, buyUsdcxOfferingParts, finalizeUsdcxOfferingParts,
  manageUsdcxOfferingParts, prepareUsdcxOffering, quoteUsdcxPurchase, readUsdcxOffering,
} from "./usdcx-sto.js";

const manifestPath = process.env.CIP113_DEPLOYMENT_PATH;
const key = (hash: string) => ({ kind: "key" as const, hash });
const stake = (account: Account) => deserializeAddress(account.address).stakeCredentialHash;
const ref = (utxo: UTxO) => `${utxo.input.txHash}#${utxo.input.outputIndex}`;
const quantity = (utxo: UTxO, unit: string) => utxo.output.amount.find(asset => asset.unit === unit)?.quantity;

test.runIf(Boolean(manifestPath))("two independent issuers enforce eligibility and settle a purchase atomically", async () => {
  const deployment: CoreDeployment = JSON.parse(readFileSync(manifestPath!, "utf8"));
  const provider = makeProvider();
  const issuerA = await fundedAccount(provider, [1000, 1001, 1002, 1003]);
  const issuerB = await fundedAccount(provider, [1000, 1001, 1002, 1003]);
  const seller = await fundedAccount(provider, [1000, 1001]);
  const buyer = await fundedAccount(provider, [1000, 1001]);
  const treasury = await fundedAccount(provider, [20]);
  const feeAmount = 5_000_000n;
  const sellerStake = stake(seller);
  const buyerStake = stake(buyer);
  expect(sellerStake).toMatch(/^[a-f0-9]{56}$/);
  expect(buyerStake).toMatch(/^[a-f0-9]{56}$/);

  const registryAddress = deployment.refs.originNode.output.address;
  const termsHash = "a5".repeat(32);
  const transferStart = await chainNowMs();
  const applyDelay = 2000;
  const sellerOnly = instrumentConfigData({ eligibleHolders: [key(sellerStake)], termsHash, transferStart });
  const bothHolders = instrumentConfigData({ eligibleHolders: [key(sellerStake), key(buyerStake)], termsHash, transferStart });

  async function submit(wallet: Account, parts: PartEntry[], funding?: UTxO[]) {
    const tx = await buildWith(provider, wallet, parts, funding);
    const signed = await wallet.wallet.signTx(tx, true);
    const hash = await provider.submitTx(signed);
    await waitForTx(provider, hash);
    return provider.fetchUTxOs(hash);
  }

  async function launch(issuer: Account, name: string, config: ReturnType<typeof instrumentConfigData>, chargeFee = false) {
    const [settingsSeed, issuanceSeed] = await provider.fetchAddressUTxOs(issuer.address);
    const auth = key(issuer.keyHash);
    const funding = async () => (await provider.fetchAddressUTxOs(issuer.address)).filter(utxo =>
      ![ref(settingsSeed), ref(issuanceSeed)].includes(ref(utxo)));
    const terms = {
      settingsSeed: settingsSeed.input, issuanceSeed: issuanceSeed.input, issuer: auth, proposer: auth, applier: auth,
      applyDelay, assetName: Buffer.from(name).toString("hex"), initialSupply: 100n,
      enforceEligibility: true, enforceTransferStart: true,
      ...(chargeFee ? { issuanceFee: { address: treasury.address, lovelace: feeAmount } } : {}),
    };
    const instrument = prepareIssuerInstrument(deployment, terms);
    const { policy, settings } = instrument;
    const datum = { current: config, next: null, nextApply: null };
    const settingsOutputs = await submit(issuer, launchParts({
      script: settings, seedUtxo: settingsSeed, applyAuth: auth, datum, minUtxoLovelace: 3_000_000n,
    }), await funding());
    const state = settingsOutputs.find(utxo => quantity(utxo, instrument.settingsNft) === "1")!;
    expect(state.output.address).toBe(instrument.settingsAddress);

    await submit(issuer, [policy.issuance, policy.transfer].flatMap(registerWithdrawalScript), await funding());

    const registry = await provider.fetchAddressUTxOs(registryAddress);
    const covering = registry.find(utxo => {
      const node = readIssuerRegistryNode(deployment, utxo);
      return node.key < policy.policyId && policy.policyId < node.next;
    });
    expect(covering).toBeDefined();
    const registration = await submit(issuer, registerIssuerParts({ deployment, policy, covering: covering!, issuer: auth }), await funding());
    const node = registration.find(utxo => quantity(utxo, deployment.core.registryNodeCs + policy.policyId) === "1")!;
    expect(verifyIssuerRegistration(deployment, policy, node).globalStateCs).toBe(policy.settingsPolicy);
    expect(registration.some(utxo => utxo.output.address === treasury.address)).toBe(false);
    const descriptor = describeIssuerInstrument(deployment, terms, node);
    expect(descriptor.factoryVersion).toBe(chargeFee ? "0.2.0" : "0.1.0");
    expect(() => JSON.stringify(descriptor)).not.toThrow();
    const issue = {
      deployment, policy, seed: issuanceSeed, node, issuer: auth,
      allocations: [{ owner: sellerStake, quantity: 100n }], issueAction: issuerIssueAction(state, node),
    };
    const issueFunding = await funding();
    if (chargeFee) {
      const withoutFee = issueInitialParts({ ...issue, policy: { ...policy, issuanceFee: undefined } });
      const wrongPolicyReceipt = output({
        address: treasury.address,
        value: { lovelace: feeAmount },
        datum: { type: "inline", data: mConStr0(["00".repeat(28)]) },
      });
      await expect(buildWith(provider, issuer, withoutFee, issueFunding)).rejects.toMatchObject({ code: "EVALUATION_FAILED" });
      await expect(buildWith(provider, issuer, [...withoutFee, wrongPolicyReceipt], issueFunding)).rejects.toMatchObject({ code: "EVALUATION_FAILED" });
      await expect(buildWith(provider, issuer, issueInitialParts({
        ...issue, policy: { ...policy, issuanceFee: { address: treasury.address, lovelace: feeAmount - 1n } },
      }), issueFunding)).rejects.toMatchObject({ code: "EVALUATION_FAILED" });
    }
    const issued = await submit(issuer, issueInitialParts(issue), issueFunding);
    const receipt = issued.find(utxo => utxo.output.address === treasury.address);
    if (chargeFee) {
      expect(quantity(receipt!, "lovelace")).toBe(feeAmount.toString());
      expect(deserializeDatum(receipt!.output.plutusData!)).toEqual({ constructor: 0n, fields: [{ bytes: policy.policyId }] });
    } else {
      expect(receipt).toBeUndefined();
    }
    const unit = policy.policyId + policy.assetName;
    const holding = issued.find(utxo => quantity(utxo, unit) === "100")!;
    expect(holding.output.address).toBe(issuerHoldingAddress(deployment, sellerStake));
    return { ...instrument, state, datum, holding, unit };
  }

  const a = await launch(issuerA, "NOTE-A", sellerOnly);
  const b = await launch(issuerB, "NOTE-B", bothHolders, true);
  expect(a.policy.policyId).not.toBe(b.policy.policyId);
  expect(a.settingsNft).not.toBe(b.settingsNft);

  async function transfer(instrument: typeof a, settings: UTxO = instrument.state) {
    const registry = await provider.fetchAddressUTxOs(registryAddress, deployment.core.registryNodeCs + instrument.policy.policyId);
    expect(registry).toHaveLength(1);
    const [node] = registry;
    const validFrom = await chainNowMs();
    return {
      deployment, policy: instrument.policy, node, holding: instrument.holding, recipient: buyerStake,
      transferAction: issuerTransferAction(settings, node), validFrom, expiresAt: validFrom + 120_000,
    };
  }

  await expect(buildWith(provider, seller, issuerTransferParts(await transfer(a)))).rejects.toMatchObject({ code: "EVALUATION_FAILED" });
  const bTransfer = issuerTransferParts(await transfer(b));
  const unsigned = await buildWith(provider, seller, bTransfer);
  const sellerSigned = await seller.wallet.signTx(unsigned, true);
  const bHash = await provider.submitTx(await addWitnesses(sellerSigned, await seller.wallet.signTxWitnesses(unsigned, [sellerStake])));
  await waitForTx(provider, bHash);
  expect((await provider.fetchUTxOs(bHash)).some(utxo =>
    utxo.output.address === issuerHoldingAddress(deployment, buyerStake) && quantity(utxo, b.unit) === "100")).toBe(true);

  const validFrom = await chainNowMs();
  const timing = proposalTiming({ validFrom, applyDelay, ttlMs: 15_000 });
  const proposal = await submit(issuerA, proposeParts({
    script: a.settings, settingsUtxo: a.state, datum: a.datum, newValue: bothHolders,
    proposeAuth: key(issuerA.keyHash), applyDelay, validFrom, ttlMs: 15_000,
  }));
  const proposed = proposal.find(utxo => quantity(utxo, a.settingsNft) === "1")!;
  await expect(buildWith(provider, seller, issuerTransferParts(await transfer(a, proposed)))).rejects.toMatchObject({ code: "EVALUATION_FAILED" });
  await waitUntilChainTimeMs(timing.nextApply);
  const applied = await submit(issuerA, applyParts({
    script: a.settings, settingsUtxo: proposed, datum: { current: sellerOnly, next: bothHolders, nextApply: timing.nextApply },
    applyAuth: key(issuerA.keyHash), validFrom: await chainNowMs(),
  }));
  const active = applied.find(utxo => quantity(utxo, a.settingsNft) === "1")!;
  const transferTerms = await transfer(a, active);
  expect(() => issuerTransferParts({ ...transferTerms, quantity: 101n })).toThrow(/covered by the holding/);
  const sale = issuerSettlementParts({ ...transferTerms, quantity: 40n, sellerAddress: seller.address, priceLovelace: 5_000_000n });
  const saleTx = await buildWith(provider, buyer, sale);
  const buyerSigned = await buyer.wallet.signTx(saleTx, true);
  const saleHash = await provider.submitTx(await addWitnesses(buyerSigned, await seller.wallet.signTxWitnesses(saleTx, [sellerStake])));
  await waitForTx(provider, saleHash);
  const settlement = await provider.fetchUTxOs(saleHash);
  expect(settlement.some(utxo => utxo.output.address === seller.address && quantity(utxo, "lovelace") === "5000000")).toBe(true);
  expect(settlement.some(utxo => utxo.output.address === issuerHoldingAddress(deployment, buyerStake) && quantity(utxo, a.unit) === "40")).toBe(true);
  const sellerChange = await provider.fetchAddressUTxOs(issuerHoldingAddress(deployment, sellerStake), a.unit);
  expect(sellerChange.map(utxo => quantity(utxo, a.unit))).toEqual(["60"]);
}, 240_000);

test("pins the USDCx assets published by Circle", () => {
  expect(resolveFingerprint(USDCX_POLICIES.mainnet, USDCX_ASSET_NAME)).toBe("asset1e7eewpjw8ua3f2gpfx7y34ww9vjl63hayn80kl");
  expect(resolveFingerprint(USDCX_POLICIES.preprod, USDCX_ASSET_NAME)).toBe("asset1ejelsh8crza8dyghxzsjhkjqutzr7q3dnregng");
});

test.runIf(Boolean(manifestPath))("attaches, manages and settles a two-tier USDCx offering", async () => {
  const deployment: CoreDeployment = JSON.parse(readFileSync(manifestPath!, "utf8"));
  const provider = makeProvider();
  const issuer = await fundedAccount(provider, [1000, 1001, 1002, 1003, 1004]);
  const buyer = await fundedAccount(provider, [1000, 1001]);
  const treasury = await fundedAccount(provider, [20]);
  const [settingsSeed, issuanceSeed, saleSeed] = await provider.fetchAddressUTxOs(issuer.address);
  const reserved = new Set([settingsSeed, issuanceSeed, saleSeed].map(ref));
  const funding = async (payer: Account) => (await provider.fetchAddressUTxOs(payer.address)).filter(utxo => !reserved.has(ref(utxo)));
  async function confirm(payer: Account, parts: PartEntry[], extraKey?: string) {
    const unsigned = await buildWith(provider, payer, parts, await funding(payer));
    let signed = await payer.wallet.signTx(unsigned, true);
    if (extraKey) signed = await addWitnesses(signed, await payer.wallet.signTxWitnesses(unsigned, [extraKey]));
    const hash = await provider.submitTx(signed);
    await waitForTx(provider, hash);
    return provider.fetchUTxOs(hash);
  }

  const auth = key(issuer.keyHash);
  const instrument = prepareIssuerInstrument(deployment, {
    settingsSeed: settingsSeed.input, issuanceSeed: issuanceSeed.input, issuer: auth, proposer: auth, applier: auth,
    applyDelay: 0, assetName: Buffer.from("TIERED-NOTE").toString("hex"), initialSupply: 20n,
    enforceEligibility: true, enforceTransferStart: false,
  });
  const { policy } = instrument;
  const testPayment = { type: "sig" as const, keyHash: issuer.keyHash };
  const devnetPolicyId = resolveNativeScriptHash(testPayment);
  const start = await chainNowMs();
  const sale = prepareUsdcxOffering(deployment, policy, {
    seed: saleSeed.input, payment: { devnetPolicyId }, administrator: issuer.keyHash, reserve: stake(issuer), treasury: treasury.address,
    startsAt: start, endsAt: start + 80_000, tiers: [{ capacity: 10n, price: 1_000_000n }, { capacity: 10n, price: 2_000_000n }],
    minimum: 3_000_000n, investorLimit: 13_000_000n,
  });
  expect(quoteUsdcxPurchase(sale, 0n, 12n)).toBe(14_000_000n);
  await confirm(issuer, [
    ...[policy.issuance, policy.transfer].map(registerWithdrawalScript),
    mint.native({ script: testPayment, assets: { [USDCX_ASSET_NAME]: 100_000_000n } }),
    output({ address: buyer.address, value: { [sale.paymentUnit]: 100_000_000n } }),
  ]);
  const registryAddress = deployment.refs.originNode.output.address;
  const covering = (await provider.fetchAddressUTxOs(registryAddress)).find(utxo => {
    const node = readIssuerRegistryNode(deployment, utxo);
    return node.key < policy.policyId && policy.policyId < node.next;
  })!;
  const registryOutputs = await confirm(issuer, registerIssuerParts({ deployment, policy, covering, issuer: auth }));
  const registry = registryOutputs.find(utxo => quantity(utxo, deployment.core.registryNodeCs + policy.policyId) === "1")!;
  const attach = attachUsdcxOfferingParts(sale, saleSeed, registry, { lovelace: 5_000_000n });
  await expect(buildWith(provider, issuer, attach, await funding(issuer))).rejects.toMatchObject({ code: "EVALUATION_FAILED" });
  const setup = await confirm(issuer, [
    ...launchParts({ script: instrument.settings, seedUtxo: settingsSeed, applyAuth: auth, minUtxoLovelace: 3_000_000n,
      datum: { current: instrumentConfigData({ eligibleHolders: [sale.escrow, key(stake(buyer)), key(stake(issuer))], termsHash: "42".repeat(32), transferStart: null }), next: null, nextApply: null } }),
    ...attach,
  ]);
  const stateOf = (outputs: UTxO[]) => outputs.find(utxo => quantity(utxo, sale.stateUnit) === "1")!;
  const settings = setup.find(utxo => quantity(utxo, instrument.settingsNft) === "1")!;
  const draft = stateOf(setup);
  expect(readUsdcxOffering(sale, draft).status).toBe("draft");
  const issued = await confirm(issuer, issueInitialParts({
    deployment, policy, node: registry, seed: issuanceSeed, issuer: auth,
    allocations: [{ owner: sale.escrow, quantity: 20n }], issueAction: issuerIssueAction(settings, registry),
  }));
  const inventory = issued.find(utxo => utxo.output.address === sale.escrowAddress)!;
  const active = stateOf(await confirm(issuer, manageUsdcxOfferingParts(sale, draft, { type: "activate", inventory })));
  const paused = stateOf(await confirm(issuer, manageUsdcxOfferingParts(sale, active, { type: "pause" })));
  const purchase = { sale, state: paused, registry, settings, inventory, buyer: stake(buyer), quantity: 12n, maxCost: 14_000_000n,
    validFrom: await chainNowMs(), expiresAt: sale.terms.endsAt };
  expect(() => buyUsdcxOfferingParts(purchase)).toThrow(/active offering/);
  const resumed = stateOf(await confirm(issuer, manageUsdcxOfferingParts(sale, paused, { type: "resume" })));
  expect(() => buyUsdcxOfferingParts({ ...purchase, state: resumed, quantity: 1n })).toThrow(/purchase limits/);
  expect(() => buyUsdcxOfferingParts({ ...purchase, state: resumed })).toThrow(/investor limit/);
  const ready = stateOf(await confirm(issuer, manageUsdcxOfferingParts(sale, resumed, { type: "accredit", holders: [stake(buyer)] })));
  const order = buyUsdcxOfferingParts({ ...purchase, state: ready, validFrom: await chainNowMs() });
  const orderWithoutPayment = order.filter(part => !part || typeof part !== "object" || !("label" in part) || part.label !== "stoTreasury");
  await expect(buildWith(provider, buyer, orderWithoutPayment, await funding(buyer)))
    .rejects.toMatchObject({ code: "EVALUATION_FAILED" });
  const bought = await confirm(buyer, order, stake(buyer));
  const instrumentUnit = policy.policyId + policy.assetName;
  expect(quantity(bought.find(utxo => utxo.output.address === treasury.address)!, sale.paymentUnit)).toBe("14000000");
  expect(quantity(bought.find(utxo => utxo.output.address === issuerHoldingAddress(deployment, stake(buyer)))!, instrumentUnit)).toBe("12");
  const remainder = bought.find(utxo => utxo.output.address === sale.escrowAddress)!;
  expect(quantity(remainder, instrumentUnit)).toBe("8");
  expect(readUsdcxOffering(sale, stateOf(bought))).toMatchObject({ sold: 12n, raised: 14_000_000n, investors: [{ holder: stake(buyer), paid: 14_000_000n }] });
  const followOn = await confirm(buyer, buyUsdcxOfferingParts({ ...purchase, state: stateOf(bought), inventory: remainder,
    quantity: 1n, maxCost: 2_000_000n, validFrom: await chainNowMs() }), stake(buyer));
  expect(readUsdcxOffering(sale, stateOf(followOn))).toMatchObject({ sold: 13n, raised: 16_000_000n, investors: [{ holder: stake(buyer), paid: 16_000_000n }] });

  await waitUntilChainTimeMs(sale.terms.endsAt);
  const now = await chainNowMs();
  const closed = await confirm(issuer, finalizeUsdcxOfferingParts({ sale, state: stateOf(followOn), registry, settings,
    inventory: followOn.find(utxo => utxo.output.address === sale.escrowAddress)!,
    validFrom: now, expiresAt: now + 60_000 }));
  expect(readUsdcxOffering(sale, stateOf(closed)).status).toBe("finalized");
  expect(quantity(closed.find(utxo => utxo.output.address === issuerHoldingAddress(deployment, stake(issuer)))!, instrumentUnit)).toBe("7");
}, 240_000);
