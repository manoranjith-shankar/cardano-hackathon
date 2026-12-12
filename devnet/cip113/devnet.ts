/**
 * Yaci DevKit provider, Scalus evaluator, slot clock, and wallet helpers
 * traced from IOG ContractsLibrary v0.2.0 (`e2e/src/devnet.ts`).
 */

import {
  type Action,
  certificate,
  customNetwork,
  deserializeAddress,
  type IEvaluator,
  type IFetcher,
  MeshTxBuilder,
  MeshWallet,
  type PartsInput,
  type PlutusScript,
  pubKeyAddress,
  type SlotConfig,
  serializeAddressObj,
  serializeRewardAddress,
  TxBuilder,
  type UTxO,
  YaciProvider,
} from "@meshsdk/core";
import { OfflineEvaluatorScalus } from "@meshsdk/core-cst";

import { registerWithdrawalScript } from "./core.js";

export type { YaciProvider };

export const NETWORK_ID = 0;
export const PROPOSE_TTL_MS = 10_000;

export function getStoreUrl(): string {
  const raw = (
    process.env.YACI_STORE_URL ??
    process.env.INDEXER_URL ??
    "http://localhost:8080/api/v1/"
  ).trim();
  return raw.endsWith("/") ? raw : `${raw}/`;
}

export function getAdminUrl(): string {
  return (process.env.YACI_ADMIN_URL ?? "http://localhost:10000").trim();
}

export function describeError(err: unknown): string {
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

const costModelsCache = new Map<
  string,
  Promise<[number[], number[], number[]]>
>();

export function fetchCostModels(
  storeUrl = getStoreUrl(),
): Promise<[number[], number[], number[]]> {
  let pending = costModelsCache.get(storeUrl);
  if (!pending) {
    pending = (async () => {
      const res = await fetch(`${storeUrl}epochs/latest/parameters`);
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
    costModelsCache.set(storeUrl, pending);
  }
  return pending;
}

export function makeProvider(
  storeUrl = getStoreUrl(),
  adminUrl = getAdminUrl(),
): YaciProvider {
  const provider = new YaciProvider(storeUrl, adminUrl);
  const patch = provider as unknown as Record<
    string,
    (...args: unknown[]) => Promise<unknown>
  >;

  // Yaci 0.12 / PV11 cost models from live devnet parameters.
  patch.fetchCostModels = () => fetchCostModels(storeUrl);

  // Yaci Store 2.0.7 returns HTTP 200 on tx/submit while Mesh expects 202.
  patch.submitTx = async (...args: unknown[]) => {
    const txHex = args[0] as string;
    try {
      const res = await fetch(`${storeUrl}tx/submit`, {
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

export class DevnetEvaluator implements IEvaluator {
  readonly acceptsKnownUtxos = true;
  private inner?: Promise<OfflineEvaluatorScalus>;

  constructor(
    private readonly fetcher: IFetcher,
    private readonly storeUrl = getStoreUrl(),
  ) {}

  evaluateTx(
    tx: string,
    additionalUtxos?: UTxO[],
    additionalTxs?: string[],
  ): Promise<Omit<Action, "data">[]> {
    this.inner ??= (async () => {
      const { zeroTime, zeroSlot, slotLength } = await devnetSlotConfig(
        this.storeUrl,
      );
      return new OfflineEvaluatorScalus(
        this.fetcher,
        "testnet",
        { zeroTime, zeroSlot, slotLength },
        await fetchCostModels(this.storeUrl),
      );
    })();
    return this.inner.then((e) =>
      e.evaluateTx(tx, additionalUtxos, additionalTxs),
    );
  }
}

export function newTxBuilder(
  provider: YaciProvider,
  storeUrl = getStoreUrl(),
): MeshTxBuilder {
  return new MeshTxBuilder({
    fetcher: provider,
    submitter: provider,
    evaluator: new DevnetEvaluator(provider, storeUrl),
  });
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export async function devnetReachable(
  storeUrl = getStoreUrl(),
): Promise<boolean> {
  const url = `${storeUrl}blocks/latest`;
  try {
    const res = await fetch(url, { signal: AbortSignal.timeout(5000) });
    return res.ok;
  } catch {
    return false;
  }
}

interface Tip {
  slot: number;
  time: number;
}

async function chainTip(storeUrl = getStoreUrl()): Promise<Tip> {
  const res = await fetch(`${storeUrl}blocks/latest`);
  if (!res.ok) throw new Error(`blocks/latest failed: ${res.status}`);
  const b = (await res.json()) as Tip;
  return { slot: b.slot, time: b.time };
}

export async function chainNowMs(storeUrl = getStoreUrl()): Promise<number> {
  return (await chainTip(storeUrl)).time * 1000;
}

export async function devnetSlotConfig(
  storeUrl = getStoreUrl(),
): Promise<SlotConfig> {
  const tip = await chainTip(storeUrl);
  const slotLength = 1000;
  return {
    zeroTime: tip.time * 1000 - tip.slot * slotLength,
    zeroSlot: 0,
    slotLength,
    startEpoch: 0,
    epochLength: 432000,
  };
}

export async function waitUntilChainTimeMs(
  targetMs: number,
  timeoutMs = 90_000,
  storeUrl = getStoreUrl(),
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if ((await chainNowMs(storeUrl)) >= targetMs) return;
    await sleep(1000);
  }
  throw new Error(
    `devnet did not reach time ${targetMs} within ${timeoutMs}ms`,
  );
}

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
  keyHash: string;
  enterpriseAddress: string;
}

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
  const enterpriseAddress = serializeAddressObj(
    pubKeyAddress(pubKeyHash),
    NETWORK_ID,
  );
  return { wallet, address, keyHash: pubKeyHash, enterpriseAddress };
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

export async function scriptOutputOf(
  provider: YaciProvider,
  txHash: string,
  scriptAddress: string,
): Promise<UTxO> {
  const outs = await provider.fetchUTxOs(txHash);
  const found = outs.find((u) => u.output.address === scriptAddress);
  if (!found) {
    throw new Error(`no script output at ${scriptAddress} in ${txHash}`);
  }
  return found;
}

export function lovelaceOf(utxo: UTxO): bigint {
  const a = utxo.output.amount.find((x) => x.unit === "lovelace");
  return BigInt(a?.quantity ?? "0");
}

export async function collateralOf(account: Account): Promise<UTxO> {
  return (await account.wallet.getCollateral())[0];
}

export async function signAndSubmit(
  account: Account,
  tx: string,
): Promise<string> {
  return account.wallet.submitTx(await account.wallet.signTx(tx, true));
}

export async function devnetTxBuilder(
  provider: YaciProvider,
  storeUrl = getStoreUrl(),
): Promise<TxBuilder> {
  const slots = await devnetSlotConfig(storeUrl);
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
      utxos: utxos ?? (await payer.wallet.getUtxos()),
    },
  });
  return tx;
}

export async function registerStakeCredential(
  provider: YaciProvider,
  payer: Account,
  scriptHash: string,
  utxos?: UTxO[],
): Promise<void> {
  const builder = await devnetTxBuilder(provider);
  const { tx } = await builder.build(
    certificate.legacyStakeRegistration({
      stake: serializeRewardAddress(scriptHash, true, NETWORK_ID),
    }),
    {
      payer: {
        changeAddress: payer.address,
        utxos: utxos ?? (await payer.wallet.getUtxos()),
      },
    },
  );
  const hash = await payer.wallet.submitTx(await payer.wallet.signTx(tx, true));
  await waitForTx(provider, hash);
}

export async function registerScriptStakeCredential(
  provider: YaciProvider,
  payer: Account,
  script: PlutusScript,
): Promise<void> {
  const tx = await buildWith(provider, payer, registerWithdrawalScript(script));
  await waitForTx(provider, await signAndSubmit(payer, tx));
}

export async function finishRawTx(
  provider: YaciProvider,
  txBuilder: MeshTxBuilder,
  signer: Account,
): Promise<string> {
  const col = await collateralOf(signer);
  const unsigned = await txBuilder
    .txInCollateral(
      col.input.txHash,
      col.input.outputIndex,
      col.output.amount,
      col.output.address,
    )
    .changeAddress(signer.address)
    .selectUtxosFrom(await signer.wallet.getUtxos())
    .complete();
  return provider.submitTx(await signer.wallet.signTx(unsigned, true));
}
