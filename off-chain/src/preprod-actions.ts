import type { CoreDeployment } from "@contracts-library/meshjs";
import type { BlockfrostProvider, BuiltTx, PartEntry, UTxO } from "@meshsdk/core";
import type { InstrumentTerms, IssuerInstrument, instrumentConfigData } from "./issuer.js";

export type PreprodInstrumentConfig = Parameters<typeof instrumentConfigData>[0];
export type PreprodWindow = { from: number; until: number };
export type PreprodPrepared = { built: BuiltTx; description: string; validUntil?: number };

export interface PreprodInstrumentState {
  instrument: IssuerInstrument;
  node: UTxO;
  settings: UTxO;
  config: PreprodInstrumentConfig;
  terms: InstrumentTerms;
}

export interface PreprodActionContext {
  provider: BlockfrostProvider;
  deployment: CoreDeployment;
  wallet: { address: string; payment: string; utxos: UTxO[]; collateral: UTxO[] };
  resolveInstrument(params: Record<string, unknown>): Promise<PreprodInstrumentState>;
  window(): Promise<PreprodWindow>;
  proposeSettings(state: PreprodInstrumentState, next: PreprodInstrumentConfig, window: PreprodWindow): PartEntry[];
  build(parts: PartEntry[], description: string, options?: {
    exclude?: UTxO["input"][];
    validUntil?: number;
  }): Promise<PreprodPrepared>;
}

export class PreprodInputError extends Error {}

export function coversInstrumentHolding(utxo: UTxO, unit: string, quantity: bigint): boolean {
  const { amount, plutusData, dataHash, scriptRef } = utxo.output;
  if (plutusData || dataHash || scriptRef) return false;
  const tokens = amount.filter(asset => asset.unit !== "lovelace");
  return tokens.length === 1 && tokens[0].unit === unit && BigInt(tokens[0].quantity) >= quantity;
}
