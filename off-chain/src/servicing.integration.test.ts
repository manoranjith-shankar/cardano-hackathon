import { readFileSync } from "node:fs";
import { launchParts, proposeParts, registerWithdrawalScript, type CoreDeployment } from "@contracts-library/meshjs";
import { addWitnesses, deserializeAddress, mint, output, resolveNativeScriptHash, type PartEntry, type UTxO } from "@meshsdk/core";
import { expect, test } from "vitest";
import { buildWith, chainNowMs, fundedAccount, makeProvider, STORE_URL, waitForTx, waitUntilChainTimeMs, type Account } from "../test-fixtures/issuer-core/devnet.js";
import {
  instrumentConfigData, issueInitialParts, issuerHoldingAddress, issuerIssueAction, prepareIssuerInstrument,
  readIssuerRegistryNode, registerIssuerParts, USDCX_ASSET_NAME, attachCheckpointAuthorityParts, checkpointHoldings,
  prepareCheckpointAuthority, publishCheckpointParts, readCheckpoint, prepareDistribution, fundDistributionParts,
  claimDistributionParts, readDistribution, quoteDistribution, reclaimDistributionParts, prepareCheckpointVote,
  openCheckpointVoteParts, checkpointVoteParts, readCheckpointVote, voteCommitment, prepareInstrumentVesting,
  attachInstrumentVestingParts, readInstrumentVesting, instrumentVestingParts, vestedInstrumentQuantity,
  instrumentRedemption, fundInstrumentRedemptionParts, readInstrumentRedemption, redeemInstrumentParts, cancelInstrumentRedemptionParts, publishRedemptionReferenceParts,
} from "./index.js";

const manifest = process.env.CIP113_DEPLOYMENT_PATH;
const key = (hash: string) => ({ kind: "key" as const, hash });
const stake = (account: Account) => deserializeAddress(account.address).stakeCredentialHash;
const outputRef = (utxo: UTxO) => `${utxo.input.txHash}#${utxo.input.outputIndex}`;
const quantity = (utxo: UTxO, unit: string) => BigInt(utxo.output.amount.find(asset => asset.unit === unit)?.quantity ?? "0");
const atUnit = (outputs: UTxO[], unit: string) => outputs.find(utxo => quantity(utxo, unit) > 0n)!;
const paidTo = (outputs: UTxO[], address: string, unit: string) => outputs.filter(out => out.output.address === address)
  .reduce((total, out) => total + quantity(out, unit), 0n);

test.runIf(Boolean(manifest))("services a CIP-113 instrument from checkpoint to funded maturity", async () => {
  const deployment: CoreDeployment = JSON.parse(readFileSync(manifest!, "utf8"));
  const provider = makeProvider();
  const issuer = await fundedAccount(provider, [1000, 1001]);
  const holder = await fundedAccount(provider, [1000, 1001]);
  const treasury = await fundedAccount(provider, [50]);
  const withheld = await fundedAccount(provider, [50]);
  const reserved = new Set<string>();
  const issuerStake = stake(issuer);
  const holderStake = stake(holder);
  const issuerAuth = key(issuer.keyHash);
  const window = async (deadline?: number) => {
    const from = await chainNowMs();
    return { from, until: Math.min(deadline ?? Infinity, from + 90_000) };
  };
  async function funding(payer: Account) {
    return (await provider.fetchAddressUTxOs(payer.address)).filter(utxo => !reserved.has(outputRef(utxo)));
  }
  async function submit(payer: Account, parts: PartEntry[], stakeSigner?: string) {
    const unsigned = await buildWith(provider, payer, parts, await funding(payer));
    let signed = await payer.wallet.signTx(unsigned, true);
    if (stakeSigner) signed = await addWitnesses(signed, await payer.wallet.signTxWitnesses(unsigned, [stakeSigner]));
    const hash = await provider.submitTx(signed);
    await waitForTx(provider, hash);
    return provider.fetchUTxOs(hash);
  }
  const seeds = (await submit(issuer, Array.from({ length: 13 }, () => output({ address: issuer.address, value: { lovelace: 8_000_000n } }))))
    .filter(utxo => quantity(utxo, "lovelace") === 8_000_000n);
  expect(seeds).toHaveLength(13);
  seeds.forEach(seed => reserved.add(outputRef(seed)));
  const [settingsSeed, issueSeed, redemptionSeed, vestingSeed, authoritySeed, snapshotSeed, dividendSeed, voteSeed, secretSeed,
    adaSeed, cancelledSettingsSeed, cancelledIssueSeed, cancelledReserveSeed] = seeds;
  const paymentScript = { type: "sig" as const, keyHash: issuer.keyHash };
  const paymentUnit = resolveNativeScriptHash(paymentScript) + USDCX_ASSET_NAME;
  const start = await chainNowMs();
  const dueAt = start + 80_000;
  const prepared = prepareIssuerInstrument(deployment, {
    settingsSeed: settingsSeed.input, issuanceSeed: issueSeed.input, issuer: issuerAuth, proposer: issuerAuth, applier: issuerAuth,
    applyDelay: 0, assetName: "424f4e44", initialSupply: 24n, enforceEligibility: true, enforceTransferStart: false,
    redemption: { seed: redemptionSeed.input, repayment: { dueAt, paymentUnit, unitPrincipal: 2_000_000n } },
  });
  const binding = { deployment, instrument: prepared.policy };
  const asset = prepared.policy.policyId + prepared.policy.assetName;
  const vesting = prepareInstrumentVesting(binding, { seed: vestingSeed.input, administrator: issuer.keyHash, beneficiary: holderStake,
    reserve: issuerStake, amount: 6n, startsAt: start, cliff: start + 5_000, endsAt: start + 120_000, revocable: true });
  const authority = prepareCheckpointAuthority(binding, authoritySeed.input, issuer.keyHash);
  const redemption = instrumentRedemption(binding);

  await submit(issuer, [
    ...[prepared.policy.issuance, prepared.policy.transfer].map(registerWithdrawalScript),
    mint.native({ script: paymentScript, assets: { [USDCX_ASSET_NAME]: 100_000_000n } }),
    output({ address: issuer.address, value: { [paymentUnit]: 100_000_000n } }),
  ]);
  const covering = (await provider.fetchAddressUTxOs(deployment.refs.originNode.output.address)).find(utxo => {
    const node = readIssuerRegistryNode(deployment, utxo);
    return node.key < prepared.policy.policyId && node.next > prepared.policy.policyId;
  })!;
  const registry = atUnit(await submit(issuer, registerIssuerParts({ deployment, policy: prepared.policy, issuer: issuerAuth, covering })),
    deployment.core.registryNodeCs + prepared.policy.policyId);
  const config = (termsHash: string) => instrumentConfigData({ eligibleHolders: [key(issuerStake), key(holderStake), vesting.escrow], termsHash, transferStart: null });
  const current = config("42".repeat(32));
  const initialSettings = { current, next: null, nextApply: null };
  const setup = await submit(issuer, [
    ...launchParts({ script: prepared.settings, seedUtxo: settingsSeed, applyAuth: issuerAuth, datum: initialSettings, minUtxoLovelace: 4_000_000n }),
    ...attachInstrumentVestingParts(vesting, vestingSeed, registry, { lovelace: 4_000_000n }),
  ]);
  const vestingState = atUnit(setup, vesting.unit);
  const attached = await submit(issuer, [
    ...proposeParts({ script: prepared.settings, settingsUtxo: atUnit(setup, prepared.settingsNft), datum: initialSettings,
      newValue: config("43".repeat(32)), proposeAuth: issuerAuth, applyDelay: 0, validFrom: await chainNowMs(), ttlMs: 20_000 }),
    ...attachCheckpointAuthorityParts(authority, authoritySeed, registry),
  ]);
  const settings = atUnit(attached, prepared.settingsNft);
  const authorityState = atUnit(attached, authority.unit);
  const vault = atUnit(await submit(issuer, fundInstrumentRedemptionParts(redemption, redemptionSeed, issuerAuth, 4_000_000n)), redemption.unit);
  const scriptReference = (await submit(issuer, publishRedemptionReferenceParts(redemption))).find(out => out.output.address === redemption.address)!;
  expect(quantity(vault, paymentUnit)).toBe(48_000_000n);
  const issued = await submit(issuer, issueInitialParts({ deployment, policy: prepared.policy, node: registry, seed: issueSeed,
    issuer: issuerAuth, redemptionState: vault, issueAction: issuerIssueAction(settings, registry),
    allocations: [{ owner: holderStake, quantity: 12n }, { owner: issuerStake, quantity: 6n }, { owner: vesting.escrow, quantity: 6n }],
  }));
  const holderAsset = issued.find(out => out.output.address === issuerHoldingAddress(deployment, holderStake))!;
  const vestedAsset = issued.find(out => out.output.address === vesting.escrowAddress)!;
  const tip = await (await fetch(`${STORE_URL}blocks/latest`)).json() as { hash: string; time: number };
  const snapshot = publishCheckpointParts(authority, authorityState, snapshotSeed, {
    recordAt: tip.time * 1000, blockHash: tip.hash, holders: checkpointHoldings(binding, issued),
  }, await window(), 4_000_000n);
  const checkpoint = readCheckpoint(authority, snapshot.name, atUnit(await submit(issuer, snapshot.parts), snapshot.unit));
  expect(checkpoint.snapshot.holders.find(entry => entry.holder === holderStake)?.units).toBe(12n);

  const firstVesting = start + 20_000;
  await waitUntilChainTimeMs(firstVesting);
  const vestedTx = await submit(holder, instrumentVestingParts({ vesting, state: vestingState, registry, settings, holding: vestedAsset,
    window: await window(), action: { type: "release", quantity: 1n } }), holderStake);
  expect(readInstrumentVesting(atUnit(vestedTx, vesting.unit)).released).toBe(1n);
  const revokeFrom = await chainNowMs();
  const revokeWindow = { from: start, until: revokeFrom + 12_000 };
  const revoked = await submit(issuer, instrumentVestingParts({ vesting, state: atUnit(vestedTx, vesting.unit), registry, settings,
    holding: vestedTx.find(out => out.output.address === vesting.escrowAddress)!, window: revokeWindow, action: { type: "revoke" } }));
  expect(paidTo(revoked, issuerHoldingAddress(deployment, issuerStake), asset)).toBe(6n - vestedInstrumentQuantity(vesting.terms, revokeWindow.until));
  expect(readInstrumentVesting(atUnit(revoked, vesting.unit)).closed).toBe(true);

  const opensAt = await chainNowMs();
  const voteDeadline = opensAt + 32_000;
  const revealDeadline = opensAt + 56_000;
  const claimDeadline = opensAt + 55_000;
  const dividend = prepareDistribution(checkpoint, { seed: dividendSeed.input, paymentUnit, gross: 18_000_000n,
    deadline: claimDeadline, reclaim: treasury.address, withholdingAddress: withheld.address, withholding: [{ holder: holderStake, basisPoints: 1000 }] });
  const dividendInitial = atUnit(await submit(issuer, fundDistributionParts(dividend, { seed: dividendSeed, window: await window(claimDeadline), lovelace: 4_000_000n })), dividend.unit);
  expect(quoteDistribution(dividend, holderStake)).toEqual({ gross: 12_000_000n, withheld: 1_200_000n, net: 10_800_000n });
  const receipt = await submit(holder, claimDistributionParts(dividend, { state: dividendInitial, window: await window(claimDeadline), holder: holderStake, recipient: holder.address }), holderStake);
  expect(paidTo(receipt, holder.address, paymentUnit)).toBe(10_800_000n);
  expect(paidTo(receipt, withheld.address, paymentUnit)).toBe(1_200_000n);
  const dividendClaimed = atUnit(receipt, dividend.unit);
  expect(readDistribution(dividendClaimed).remaining).toBe(6_000_000n);
  expect(() => claimDistributionParts(dividend, { state: dividendClaimed, window: { from: opensAt, until: claimDeadline }, holder: holderStake, recipient: holder.address })).toThrow(/no available distribution/);

  const common = { proposalHash: "5a".repeat(32), choices: 2, opensAt, voteDeadline };
  const openPoll = prepareCheckpointVote(checkpoint, { ...common, seed: voteSeed.input });
  const sealedPoll = prepareCheckpointVote(checkpoint, { ...common, seed: secretSeed.input, revealDeadline });
  const openInitial = atUnit(await submit(issuer, openCheckpointVoteParts(openPoll, { seed: voteSeed, window: await window(voteDeadline), lovelace: 4_000_000n })), openPoll.unit);
  const sealedInitial = atUnit(await submit(issuer, openCheckpointVoteParts(sealedPoll, { seed: secretSeed, window: await window(voteDeadline), lovelace: 4_000_000n })), sealedPoll.unit);
  const openVoted = atUnit(await submit(holder, checkpointVoteParts(openPoll, { state: openInitial, window: await window(voteDeadline), action: { type: "vote", holder: holderStake, choice: 1 } }), holderStake), openPoll.unit);
  expect(readCheckpointVote(openVoted).tallies).toEqual([0n, 12n]);
  const salt = "b4".repeat(32);
  const digest = voteCommitment(sealedPoll, holderStake, 0, salt);
  const committed = atUnit(await submit(holder, checkpointVoteParts(sealedPoll, { state: sealedInitial, window: await window(voteDeadline), action: { type: "commit", holder: holderStake, digest } }), holderStake), sealedPoll.unit);
  expect(readCheckpointVote(committed).tallies).toEqual([0n, 0n]);
  await waitUntilChainTimeMs(voteDeadline);
  const revealWindow = await window(revealDeadline);
  expect(() => checkpointVoteParts(sealedPoll, { state: committed, window: revealWindow, action: { type: "reveal", holder: holderStake, choice: 1, salt } })).toThrow(/commitment/);
  const revealed = atUnit(await submit(holder, checkpointVoteParts(sealedPoll, { state: committed, window: revealWindow, action: { type: "reveal", holder: holderStake, choice: 0, salt } }), holderStake), sealedPoll.unit);
  expect(readCheckpointVote(revealed).tallies).toEqual([12n, 0n]);

  await waitUntilChainTimeMs(Math.max(dueAt, claimDeadline, revealDeadline));
  const closedPoll = atUnit(await submit(issuer, checkpointVoteParts(sealedPoll, { state: revealed, window: await window(), action: { type: "close" } })), sealedPoll.unit);
  expect(readCheckpointVote(closedPoll).closed).toBe(true);
  const reclaimed = await submit(issuer, reclaimDistributionParts(dividend, { state: dividendClaimed, window: await window() }));
  expect(paidTo(reclaimed, treasury.address, paymentUnit)).toBe(6_000_000n);
  expect(readDistribution(atUnit(reclaimed, dividend.unit)).closed).toBe(true);

  const retirement = redeemInstrumentParts({ redemption, scriptReference, registry, settings, holding: holderAsset, state: vault,
    window: await window(), quantity: 5n, recipient: holder.address });
  await expect(buildWith(provider, holder, retirement.filter(part => !part || typeof part !== "object" || !("label" in part) || part.label !== "servicePayment0"), await funding(holder)))
    .rejects.toMatchObject({ code: "EVALUATION_FAILED" });
  const repaid = await submit(holder, retirement, holderStake);
  const updatedVault = atUnit(repaid, redemption.unit);
  expect(readInstrumentRedemption(updatedVault)).toBe(5n);
  expect(quantity(updatedVault, paymentUnit)).toBe(38_000_000n);
  expect(repaid.some(out => out.output.address === holder.address && out.output.plutusData && quantity(out, paymentUnit) === 10_000_000n)).toBe(true);
  expect(paidTo(repaid, holderAsset.output.address, asset)).toBe(7n);

  const adaDeadline = (await chainNowMs()) + 20_000;
  const adaDividend = prepareDistribution(checkpoint, { seed: adaSeed.input, paymentUnit: "lovelace", gross: 18_000_000n,
    deadline: adaDeadline, reclaim: treasury.address, withholdingAddress: withheld.address });
  const adaInitial = atUnit(await submit(issuer, fundDistributionParts(adaDividend, { seed: adaSeed, window: await window(adaDeadline), lovelace: 4_000_000n })), adaDividend.unit);
  const adaPaid = await submit(holder, claimDistributionParts(adaDividend, { state: adaInitial, window: await window(adaDeadline), holder: holderStake, recipient: holder.address }), holderStake);
  const adaState = atUnit(adaPaid, adaDividend.unit);
  expect(quantity(adaState, "lovelace")).toBe(10_000_000n);
  expect(adaPaid.some(out => out.output.address === holder.address && out.output.plutusData && quantity(out, "lovelace") === 12_000_000n)).toBe(true);
  await waitUntilChainTimeMs(adaDeadline);
  const adaReclaimed = await submit(issuer, reclaimDistributionParts(adaDividend, { state: adaState, window: await window() }));
  expect(paidTo(adaReclaimed, treasury.address, "lovelace")).toBe(6_000_000n);
  expect(quantity(atUnit(adaReclaimed, adaDividend.unit), "lovelace")).toBe(4_000_000n);

  const cancelledPolicy = prepareIssuerInstrument(deployment, { settingsSeed: cancelledSettingsSeed.input, issuanceSeed: cancelledIssueSeed.input,
    issuer: issuerAuth, proposer: issuerAuth, applier: issuerAuth, applyDelay: 0, assetName: "41424f5254", initialSupply: 3n,
    enforceEligibility: true, enforceTransferStart: false,
    redemption: { seed: cancelledReserveSeed.input, repayment: { dueAt, paymentUnit, unitPrincipal: 2_000_000n } } }).policy;
  const cancelledModule = instrumentRedemption({ deployment, instrument: cancelledPolicy });
  const unusedVault = atUnit(await submit(issuer, fundInstrumentRedemptionParts(cancelledModule, cancelledReserveSeed, issuerAuth, 4_000_000n)), cancelledModule.unit);
  const cancelled = await submit(issuer, cancelInstrumentRedemptionParts(cancelledModule, { state: unusedVault,
    issuanceSeed: cancelledIssueSeed, issuer: issuerAuth, recipient: treasury.address }));
  expect(paidTo(cancelled, treasury.address, paymentUnit)).toBe(6_000_000n);
  expect(cancelled.some(out => quantity(out, cancelledModule.unit) > 0n)).toBe(false);
  expect((await provider.fetchAddressUTxOs(issuer.address)).some(out => outputRef(out) === outputRef(cancelledIssueSeed))).toBe(false);
}, 300_000);
