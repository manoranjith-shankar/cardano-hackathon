// SPDX-License-Identifier: Apache-2.0
// Adapted from the IOG ContractsLibrary v0.2.0 MeshJS e2e helpers.

import {
  customNetwork,
  deserializeAddress,
  MeshWallet,
  type PartsInput,
  type SlotConfig,
  TxBuilder,
  type UTxO,
  YaciProvider,
} from "@meshsdk/core";

export type { YaciProvider };

// `INDEXER_URL` is the convention used by the shared devnet lifecycle script.
export const STORE_URL =
  process.env.YACI_STORE_URL ??
  process.env.INDEXER_URL ??
  "http://localhost:8080/api/v1/";
export const ADMIN_URL = process.env.YACI_ADMIN_URL ?? "http://localhost:10000";

export const NETWORK_ID = 0;

/** Pull the most informative message out of an error (axios bodies, etc.). */
function describeError(err: unknown): string {
  const e = err as
    | {
        response?: { data?: unknown };
        message?: unknown;
      }
    | string;
  if (typeof e === "string") return e;
  if (e?.response?.data !== undefined) {
    const data = e.response.data;
    return typeof data === "string" ? data : JSON.stringify(data);
  }
  if (e?.message !== undefined) return String(e.message);
  try {
    return JSON.stringify(e);
  } catch {
    return String(e);
  }
}

export function makeProvider(): YaciProvider {
  const provider = new YaciProvider(STORE_URL, ADMIN_URL);
  // YaciProvider surfaces ledger rejections as terse axios errors; rethrow with
  // the response body so the actual reason (script failure, validity interval,
  // value mismatch, ...) appears in the test output instead of "status code 400".
  const patch = provider as unknown as Record<
    string,
    (...args: unknown[]) => Promise<unknown>
  >;

  // YaciProvider does not implement cost models (it throws "Method not
  // implemented"), and MeshJS's built-in defaults are the previous protocol
  // era's: pinning them makes the script-data hash fail with
  // `ScriptIntegrityHashMismatch` once the devnet runs a newer node (Yaci 0.12
  // / node 11 / PV11). Fetch the live devnet params instead, as
  // `BlockfrostProvider.fetchCostModels` does, so the hash always matches.
  patch.fetchCostModels = fetchCostModels;

  // YaciProvider.submitTx only accepts HTTP 202; Yaci Store 2.0.7 answers 200
  // with the tx hash as the body, so submit directly and accept any 2xx.
  patch.submitTx = async (...args: unknown[]) => {
    const txHex = args[0] as string;
    try {
      const res = await fetch(`${STORE_URL}tx/submit`, {
        method: "POST",
        headers: { "Content-Type": "text/plain" },
        body: txHex,
      });
      const body = await res.text();
      if (!res.ok) {
        throw new Error(`HTTP ${res.status}: ${body}`);
      }
      try {
        return JSON.parse(body) as string;
      } catch {
        return body;
      }
    } catch (err) {
      throw new Error(`submitTx rejected: ${describeError(err)}`);
    }
  };

  return provider;
}

/**
 * The devnet's Plutus cost models, as `[PlutusV1, PlutusV2, PlutusV3]` flat
 * lists. Cached: every provider instance and builder shares one fetch.
 */
let costModels: Promise<[number[], number[], number[]]> | null = null;
function fetchCostModels(): Promise<[number[], number[], number[]]> {
  costModels ??= (async () => {
    const res = await fetch(`${STORE_URL}epochs/latest/parameters`);
    if (!res.ok) {
      throw new Error(`fetchCostModels: HTTP ${res.status}`);
    }
    const data = (await res.json()) as {
      cost_models_raw?: {
        PlutusV1: number[];
        PlutusV2: number[];
        PlutusV3: number[];
      };
      cost_models?: Record<string, Record<string, number>>;
    };
    const raw = data.cost_models_raw;
    if (raw?.PlutusV1 && raw.PlutusV2 && raw.PlutusV3) {
      return [raw.PlutusV1, raw.PlutusV2, raw.PlutusV3];
    }
    const models = data.cost_models;
    if (!models?.PlutusV1 || !models.PlutusV2 || !models.PlutusV3) {
      throw new Error("fetchCostModels: devnet params carry no cost models");
    }
    const toList = (model: Record<string, number>) =>
      Object.entries(model)
        .sort(([a], [b]) => Number(a) - Number(b))
        .map(([, value]) => value);
    return [
      toList(models.PlutusV1),
      toList(models.PlutusV2),
      toList(models.PlutusV3),
    ];
  })();
  return costModels;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

interface Tip {
  slot: number;
  /** POSIX seconds (Blockfrost-compatible). */
  time: number;
}

async function chainTip(): Promise<Tip> {
  const res = await fetch(`${STORE_URL}blocks/latest`);
  if (!res.ok) throw new Error(`blocks/latest failed: ${res.status}`);
  const b = (await res.json()) as Tip;
  return { slot: b.slot, time: b.time };
}

/** Current devnet wall-clock, in POSIX milliseconds. */
export async function chainNowMs(): Promise<number> {
  return (await chainTip()).time * 1000;
}

/**
 * Slot config for the devnet, so the library's time→slot conversion matches
 * this chain. Yaci's default devnet uses 1s slots starting at its genesis.
 */
export async function devnetSlotConfig(): Promise<SlotConfig> {
  const tip = await chainTip();
  const slotLength = 1000;
  return {
    zeroTime: tip.time * 1000 - tip.slot * slotLength,
    zeroSlot: 0,
    slotLength,
    startEpoch: 0,
    epochLength: 432000,
  };
}

/** Poll until the devnet's wall-clock reaches `targetMs`. */
export async function waitUntilChainTimeMs(
  targetMs: number,
  timeoutMs = 90_000,
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if ((await chainNowMs()) >= targetMs) return;
    await sleep(1000);
  }
  throw new Error(
    `devnet did not reach time ${targetMs} within ${timeoutMs}ms`,
  );
}

/**
 * Wait for a submitted transaction to land on-chain by polling for its outputs.
 *
 * We deliberately avoid `provider.onTxConfirmed`: it only fires once the tx's
 * block has `confirmations > 0`, but on a quiet devnet that block is usually the
 * tip, so the count stays 0 and it never fires. A tx whose outputs are queryable
 * is in a block, which is all we need before spending them.
 */
export async function waitForTx(
  provider: YaciProvider,
  txHash: string,
  timeoutMs = 90_000,
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const outs = await provider.fetchUTxOs(txHash);
      if (outs.length > 0) return;
    } catch {
      // not indexed yet
    }
    await sleep(2000);
  }
  throw new Error(`tx ${txHash} not on-chain within ${timeoutMs}ms`);
}

export interface Account {
  wallet: MeshWallet;
  address: string;
  /** Payment key hash, for use as a `key` credential in a datum. */
  keyHash: string;
}

/** Create a fresh wallet, fund it with the given ada topups, and wait for funds. */
export async function fundedAccount(
  provider: YaciProvider,
  adaTopups: number[] = [10_000, 10_000],
): Promise<Account> {
  const wallet = new MeshWallet({
    networkId: 0,
    fetcher: provider,
    submitter: provider,
    key: { type: "mnemonic", words: MeshWallet.brew() as string[] },
  });
  await wallet.init();
  const address = await wallet.getChangeAddress();
  for (const amount of adaTopups) {
    // The faucet intermittently answers 500 "Topup failed" once a suite has
    // hit it many times; retry briefly before giving up.
    for (let attempt = 1; ; attempt++) {
      try {
        await provider.addressTopup(address, String(amount));
        break;
      } catch (err) {
        if (attempt >= 5) throw err;
        console.warn(
          `[devnet] topup failed (attempt ${attempt}), retrying:`,
          describeError(err).slice(0, 120),
        );
        await sleep(1_500 * attempt);
      }
    }
  }
  await waitForUtxoCount(provider, address, adaTopups.length);
  const { pubKeyHash } = deserializeAddress(address);
  return { wallet, address, keyHash: pubKeyHash };
}

async function waitForUtxoCount(
  provider: YaciProvider,
  address: string,
  atLeast: number,
  timeoutMs = 60_000,
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const utxos = await provider.fetchAddressUTxOs(address);
    if (utxos.length >= atLeast) return;
    await sleep(1000);
  }
  throw new Error(`address ${address} never reached ${atLeast} UTxOs`);
}

/**
 * A Mesh `TxBuilder` for the devnet: its slot clock (Yaci's genesis is not a
 * public network's) on network id 0. Scripts are evaluated locally, with the
 * devnet's cost models read through the provider.
 */
export async function devnetTxBuilder(
  provider: YaciProvider,
): Promise<TxBuilder> {
  const slots = await devnetSlotConfig();
  return new TxBuilder({
    network: customNetwork({
      networkId: NETWORK_ID,
      systemStart: slots.zeroTime,
      slotLengthMs: slots.slotLength,
      epochLength: slots.epochLength,
    }),
    provider,
  });
}

/**
 * Build `parts` on the devnet with `payer` paying and taking the change, and
 * return the unsigned transaction. `utxos` limits what the payer may spend
 * (defaults to all of its UTxOs).
 */
export async function buildWith(
  provider: YaciProvider,
  payer: Account,
  parts: PartsInput,
  utxos?: UTxO[],
): Promise<string> {
  const builder = await devnetTxBuilder(provider);
  const { tx } = await builder.build(parts, {
    payer: {
      changeAddress: payer.address,
      utxos: utxos ?? (await provider.fetchAddressUTxOs(payer.address)),
    },
  });
  return tx;
}
