import { mConStr0, mConStr1, referenceInput, resolveDataHash, validity, type Data, type PartEntry, type UTxO } from "@meshsdk/core";
import { addressToData, outputRefToData } from "@contracts-library/meshjs";
import { bundledBlueprint } from "./blueprint.js";
import {
  boolData, checkKey, checkSeed, checkWindow, checkpointData, ctor, datumFields, holderLimit,
  initModuleParts, keyParts, readBool, serviceModule, servicePayout, snapshotWeight, unitAsset, updateModuleParts,
  type Bool, type Bytes, type CheckpointReference, type Constructor, type Int, type List, type ModuleOutput, type ValidityWindow,
} from "./servicing.js";

type Funding = { seed: UTxO; window: ValidityWindow; lovelace?: bigint };
type Change = { state: UTxO; window: ValidityWindow; lovelace?: bigint };

export type DistributionTerms = {
  seed: UTxO["input"];
  paymentUnit: string;
  gross: bigint;
  deadline: number;
  reclaim: string;
  withholdingAddress: string;
  exclusions?: readonly string[];
  withholding?: readonly { holder: string; basisPoints: number }[];
};
export type Distribution = ModuleOutput & { checkpoint: CheckpointReference; terms: DistributionTerms };
export type DistributionState = { remaining: bigint; claimed: string[]; closed: boolean };

const distributionMarker = "646973747269627574696f6e";
const dividendData = (s: DistributionState) => mConStr0([s.remaining, s.claimed, boolData(s.closed)]);
const nativeValue = (unit: string, quantity: bigint): Record<string, bigint> => quantity > 0n ? { [unit]: quantity } : {};

export function prepareDistribution(checkpoint: CheckpointReference, terms: DistributionTerms, blueprint = bundledBlueprint): Distribution {
  const exclusions = terms.exclusions ?? [];
  const withholding = terms.withholding ?? [];
  exclusions.forEach(checkKey);
  if (!Number.isSafeInteger(terms.deadline) || terms.deadline <= checkpoint.snapshot.recordAt || terms.gross <= 0n ||
      exclusions.length > holderLimit || withholding.length > holderLimit || !checkpoint.snapshot.holders.some(row => !exclusions.includes(row.holder)) ||
      withholding.some(rule => !Number.isInteger(rule.basisPoints) || rule.basisPoints < 0 || rule.basisPoints > 10_000 || snapshotWeight(checkpoint, rule.holder) <= 0n) ||
      new Set(withholding.map(rule => rule.holder)).size !== withholding.length) throw new Error("Invalid distribution amount, deadline, exclusions or withholding.");
  const data = mConStr0([checkpointData(checkpoint), checkpoint.authority.administrator, unitAsset(terms.paymentUnit), terms.gross, terms.deadline,
    addressToData(terms.reclaim), addressToData(terms.withholdingAddress), [...exclusions], withholding.map(rule => mConStr0([rule.holder, rule.basisPoints]))]);
  return { ...serviceModule(checkpoint.authority.deployment.config.networkId, blueprint, "distribution.mint", [outputRefToData(terms.seed), data], distributionMarker), terms, checkpoint };
}

export function readDistribution(state: UTxO): DistributionState {
  const [remaining, claimed, closed] = datumFields<[Int, List<Bytes>, Bool]>(state, 3);
  return { remaining: remaining.int, claimed: claimed.list.map(holder => holder.bytes), closed: readBool(closed) };
}

export function fundDistributionParts(distribution: Distribution, p: Funding): PartEntry[] {
  const { terms, checkpoint } = distribution;
  checkWindow(p.window);
  checkSeed(terms.seed, p.seed);
  if (p.window.until > terms.deadline) throw new Error("Fund the distribution before its deadline.");
  const funding = terms.paymentUnit === "lovelace" ? { lovelace: (p.lovelace ?? 3_000_000n) + terms.gross }
    : { lovelace: p.lovelace ?? 3_000_000n, assets: { [terms.paymentUnit]: terms.gross } };
  return [...keyParts(checkpoint.authority.administrator), ...initModuleParts({ module: distribution, seed: p.seed, ...funding,
    datum: dividendData({ remaining: terms.gross, claimed: [], closed: false }),
    redeemer: tx => mConStr0([tx.output("serviceState"), tx.referenceInput(checkpoint.utxo)]) }),
    referenceInput({ utxo: checkpoint.utxo }), validity(p.window)];
}

export function quoteDistribution(distribution: Distribution, holder: string) {
  const { terms, checkpoint } = distribution;
  const exclusions = terms.exclusions ?? [];
  const eligible = checkpoint.snapshot.holders.filter(row => !exclusions.includes(row.holder));
  const units = eligible.find(row => row.holder === holder)?.units ?? 0n;
  const gross = terms.gross * units / eligible.reduce((total, row) => total + row.units, 0n);
  const withheld = gross * BigInt(terms.withholding?.find(rule => rule.holder === holder)?.basisPoints ?? 0) / 10_000n;
  return { gross, withheld, net: gross - withheld };
}

function continuedBalance(unit: string, current: bigint, remaining: bigint, lovelace?: bigint) {
  if (unit === "lovelace") return { releasedLovelace: current - remaining, lovelace: lovelace === undefined ? undefined : lovelace + remaining };
  return { lovelace, assets: nativeValue(unit, remaining) };
}

export function claimDistributionParts(distribution: Distribution, p: Change & { holder: string; recipient: string }): PartEntry[] {
  checkWindow(p.window);
  const { terms, checkpoint } = distribution;
  const current = readDistribution(p.state);
  const quote = quoteDistribution(distribution, p.holder);
  if (current.closed || current.claimed.includes(p.holder) || p.window.until > terms.deadline || quote.gross <= 0n || quote.gross > current.remaining) {
    throw new Error("This holder has no available distribution claim.");
  }
  const next = { ...current, remaining: current.remaining - quote.gross, claimed: [p.holder, ...current.claimed] };
  return [...keyParts(p.holder), ...updateModuleParts({ module: distribution, state: p.state,
    ...continuedBalance(terms.paymentUnit, current.remaining, next.remaining, p.lovelace), datum: dividendData(next),
    redeemer: tx => mConStr0([tx.output("serviceState"), tx.referenceInput(checkpoint.utxo), p.holder, addressToData(p.recipient)]) }),
    ...servicePayout(p.recipient, terms.paymentUnit, quote.net, p.state.input, 0),
    ...servicePayout(terms.withholdingAddress, terms.paymentUnit, quote.withheld, p.state.input, 1),
    referenceInput({ utxo: checkpoint.utxo }), validity(p.window)];
}

export function reclaimDistributionParts(distribution: Distribution, p: Change): PartEntry[] {
  checkWindow(p.window);
  const { terms, checkpoint } = distribution;
  const current = readDistribution(p.state);
  if (current.closed || p.window.from < terms.deadline) throw new Error("Only an expired open distribution can be reclaimed.");
  return [...keyParts(checkpoint.authority.administrator), ...updateModuleParts({ module: distribution, state: p.state,
    ...continuedBalance(terms.paymentUnit, current.remaining, 0n, p.lovelace),
    datum: dividendData({ ...current, closed: true, remaining: 0n }), redeemer: tx => mConStr1([tx.output("serviceState")]) }),
    ...servicePayout(terms.reclaim, terms.paymentUnit, current.remaining, p.state.input, 2), validity(p.window)];
}

export type VoteTerms = {
  seed: UTxO["input"];
  proposalHash: string;
  choices: number;
  opensAt: number;
  voteDeadline: number;
  revealDeadline?: number;
};
export type CheckpointVote = ModuleOutput & { terms: VoteTerms; checkpoint: CheckpointReference };
export type Ballot = { holder: string; commitment?: string; choice?: number };
export type VoteState = { closed: boolean; ballots: Ballot[]; tallies: bigint[] };
export type VoteAction =
  | { type: "vote"; holder: string; choice: number }
  | { type: "commit"; holder: string; digest: string }
  | { type: "reveal"; holder: string; choice: number; salt: string }
  | { type: "close" };

const ballotMarker = "62616c6c6f74";
const option = (value: Data | undefined) => value === undefined ? mConStr1([]) : mConStr0([value]);
const hash = (value: string) => /^[a-f0-9]{64}$/.test(value);
const ballotData = (record: Ballot) => mConStr0([record.holder, option(record.commitment), option(record.choice)]);
const pollData = (state: VoteState) => mConStr0([boolData(state.closed), state.ballots.map(ballotData), state.tallies]);

export function prepareCheckpointVote(checkpoint: CheckpointReference, terms: VoteTerms, blueprint = bundledBlueprint): CheckpointVote {
  if (!hash(terms.proposalHash) || !Number.isInteger(terms.choices) || terms.choices < 2 || terms.choices > 8 ||
      !Number.isSafeInteger(terms.opensAt) || terms.opensAt < checkpoint.snapshot.recordAt ||
      !Number.isSafeInteger(terms.voteDeadline) || terms.voteDeadline <= terms.opensAt ||
      (terms.revealDeadline !== undefined && (!Number.isSafeInteger(terms.revealDeadline) || terms.revealDeadline <= terms.voteDeadline))) {
    throw new Error("Invalid poll choices, proposal hash or deadlines.");
  }
  const data = mConStr0([checkpointData(checkpoint), checkpoint.authority.administrator, terms.proposalHash,
    terms.choices, terms.opensAt, terms.voteDeadline, option(terms.revealDeadline)]);
  return { ...serviceModule(checkpoint.authority.deployment.config.networkId, blueprint, "checkpoint_vote.mint", [outputRefToData(terms.seed), data], ballotMarker), terms, checkpoint };
}

export function openCheckpointVoteParts(vote: CheckpointVote, p: Funding): PartEntry[] {
  const { terms, checkpoint } = vote;
  checkSeed(terms.seed, p.seed);
  checkWindow(p.window);
  if (p.window.until > terms.voteDeadline) throw new Error("Open the poll before its voting deadline.");
  return [...keyParts(checkpoint.authority.administrator), ...initModuleParts({ module: vote, seed: p.seed, lovelace: p.lovelace,
    datum: pollData({ closed: false, ballots: [], tallies: Array<bigint>(terms.choices).fill(0n) }),
    redeemer: tx => mConStr0([tx.output("serviceState"), tx.referenceInput(checkpoint.utxo)]) }),
    referenceInput({ utxo: checkpoint.utxo }), validity(p.window)];
}

export function readCheckpointVote(state: UTxO): VoteState {
  type Optional<T> = Constructor<[] | [T]>;
  const [closed, ballots, tallies] = datumFields<[Bool, List<Constructor<[Bytes, Optional<Bytes>, Optional<Int>]>>, List<Int>]>(state, 3);
  return { closed: readBool(closed), tallies: tallies.list.map(tally => tally.int),
    ballots: ballots.list.map(({ fields: [holder, commitment, choice] }) => ({ holder: holder.bytes,
      ...(commitment.fields[0] ? { commitment: commitment.fields[0].bytes } : {}),
      ...(choice.fields[0] ? { choice: Number(choice.fields[0].int) } : {}),
    })) };
}

export function voteCommitment(vote: CheckpointVote, holder: string, choice: number, salt: string): string {
  checkKey(holder);
  if (!Number.isInteger(choice) || choice < 0 || choice >= vote.terms.choices || !hash(salt)) throw new Error("Use a valid option and a random 32-byte salt.");
  return resolveDataHash(mConStr0([vote.hash, holder, choice, salt]));
}

export function checkpointVoteParts(vote: CheckpointVote, p: Change & { action: VoteAction }): PartEntry[] {
  const { terms, checkpoint } = vote;
  const { action, window } = p;
  checkWindow(window);
  const state = readCheckpointVote(p.state);
  if (state.closed) throw new Error("The poll is closed.");
  if (action.type === "close") {
    if (window.from < (terms.revealDeadline ?? terms.voteDeadline)) throw new Error("The poll is still open.");
    return [...updateModuleParts({ module: vote, state: p.state, lovelace: p.lovelace,
      datum: pollData({ ...state, closed: true }), redeemer: tx => ctor(3, [tx.output("serviceState")]) }), validity(window)];
  }
  const weight = snapshotWeight(checkpoint, action.holder);
  const old = state.ballots.find(ballot => ballot.holder === action.holder);
  if (weight <= 0n) throw new Error("The holder has no checkpoint voting weight.");
  const tallies = [...state.tallies];
  let ballots: Ballot[];
  let discriminator: number;
  let args: Data[];
  if (action.type === "reveal") {
    if (terms.revealDeadline === undefined || window.from < terms.voteDeadline || window.until > terms.revealDeadline ||
        !old || old.choice !== undefined || old.commitment !== voteCommitment(vote, action.holder, action.choice, action.salt)) throw new Error("Invalid reveal period or commitment.");
    ballots = state.ballots.map(ballot => ballot.holder === action.holder ? { ...ballot, choice: action.choice } : ballot);
    tallies[action.choice] += weight;
    discriminator = 2;
    args = [action.choice, action.salt];
  } else {
    if (old || window.from < terms.opensAt || window.until > terms.voteDeadline) throw new Error("The holder has voted or the voting window is closed.");
    if (action.type === "vote") {
      if (terms.revealDeadline !== undefined || !Number.isInteger(action.choice) || action.choice < 0 || action.choice >= terms.choices) throw new Error("Invalid transparent vote.");
      ballots = [{ holder: action.holder, choice: action.choice }, ...state.ballots];
      tallies[action.choice] += weight;
      discriminator = 0;
      args = [action.choice];
    } else {
      if (terms.revealDeadline === undefined || !hash(action.digest)) throw new Error("Invalid vote commitment.");
      ballots = [{ holder: action.holder, commitment: action.digest }, ...state.ballots];
      discriminator = 1;
      args = [action.digest];
    }
  }
  return [...keyParts(action.holder), ...updateModuleParts({ module: vote, state: p.state, lovelace: p.lovelace,
    datum: pollData({ ...state, ballots, tallies }), redeemer: tx => ctor(discriminator, [tx.output("serviceState"), tx.referenceInput(checkpoint.utxo), action.holder, ...args]) }),
    referenceInput({ utxo: checkpoint.utxo }), validity(window)];
}
