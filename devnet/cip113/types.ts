/**
 * CIP-113 core deployment types traced from IOG ContractsLibrary v0.2.0
 * (`input-output-hk/contracts-library/offchain/meshjs/lib/src/cip113/types.ts`).
 */

import type { PlutusScript, UTxO } from "@meshsdk/core";

export type Credential =
  | { kind: "key"; hash: string }
  | { kind: "script"; hash: string };

export interface OneShot {
  txHash: string;
  outputIndex: number;
}

export interface CoreConfig {
  networkId: 0 | 1;
  maxInlineDatumBytes: number;
  alwaysFailNonce: string;
  protocolParamsRef: OneShot;
  registryRef: OneShot;
  cborHexRef: OneShot;
  upgradeConfigRef: OneShot;
}

export interface CoreScripts {
  alwaysFail: PlutusScript;
  protocolParams: PlutusScript;
  issuanceCborHexMint: PlutusScript;
  registry: PlutusScript;
  programmableLogicBase: PlutusScript;
  transfer: PlutusScript;
  thirdParty: PlutusScript;
  unfracking: PlutusScript;
  issuanceLogic: PlutusScript;
  programmableLogicGlobal: PlutusScript;
  upgradeMultisig: PlutusScript;

  alwaysFailHash: string;
  cborHexCs: string;
  registryNodeCs: string;
  paramsPolicy: string;
  programmableLogicBaseCred: Credential;
  transferHash: string;
  thirdPartyHash: string;
  unfrackingHash: string;
  issuanceLogicHash: string;
  programmableLogicGlobalHash: string;
  upgradeMultisigHash: string;
}

export interface CoreRefs {
  protocolParams: UTxO;
  cborHex: UTxO;
  originNode: UTxO;
}

export interface CoreDeployment {
  config: CoreConfig;
  core: CoreScripts;
  refs: CoreRefs;
  issuanceMintCode: string;
}

export interface RegistryNode {
  key: string;
  next: string;
  mintingLogic: Credential;
  transferLogic: Credential;
  thirdPartyLogic: Credential;
  unfrackingLogic: Credential;
  globalStateCs: string;
}

export const cip113PlutusVersion = "V3" as const;
