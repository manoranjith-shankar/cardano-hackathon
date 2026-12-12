/**
 * CIP-113 core & deploy encoders traced from IOG ContractsLibrary v0.2.0
 * (`lib/src/cip113/data.ts`, `e2e/src/cip113/data.ts`, `event_triggered/datum.ts`).
 */

import { type Data, mConStr, mConStr0, mConStr1 } from "@meshsdk/core";

import { credentialToData } from "./core.js";
import type { Credential, RegistryNode } from "./types.js";

export interface ProtocolParams {
  programmableLogicGlobalCred: Credential;
  issuanceLogicCred: Credential;
  transferCred: Credential;
  thirdPartyCred: Credential;
  upgradeCred: Credential;
  pendingUpgradeCred: Credential | null;
}

export function protocolParamsToData(p: ProtocolParams): Data {
  return mConStr0([
    credentialToData(p.programmableLogicGlobalCred),
    credentialToData(p.issuanceLogicCred),
    credentialToData(p.transferCred),
    credentialToData(p.thirdPartyCred),
    credentialToData(p.upgradeCred),
    p.pendingUpgradeCred === null
      ? mConStr1([])
      : mConStr0([credentialToData(p.pendingUpgradeCred)]),
  ]);
}

export function issuanceCborHexToData(prefix: string, postfix: string): Data {
  return mConStr0([prefix, postfix]);
}

export function registryNodeToData(n: RegistryNode): Data {
  return mConStr0([
    n.key,
    n.next,
    credentialToData(n.mintingLogic),
    credentialToData(n.transferLogic),
    credentialToData(n.thirdPartyLogic),
    credentialToData(n.unfrackingLogic),
    n.globalStateCs,
  ]);
}

export function registryInsertRedeemer(
  key: string,
  mintingLogic: Credential,
): Data {
  return mConStr1([key, credentialToData(mintingLogic)]);
}

export function baseSpendRedeemer(paramsIdx: number, wdrlIdx: number): Data {
  return mConStr0([paramsIdx, wdrlIdx]);
}

export function transferAct(): Data {
  return mConStr0([]);
}

export function thirdPartyAct(): Data {
  return mConStr1([]);
}

interface RegistryProof {
  nodeIdx: number;
}

export function transferRedeemer(proofs: RegistryProof[]): Data {
  return mConStr0([proofs.map((p) => mConStr0([p.nodeIdx]))]);
}

export function thirdPartyRedeemer(
  registryNodeIdx: number,
  outputsStartIdx: number,
): Data {
  return mConStr0([registryNodeIdx, outputsStartIdx]);
}

export function issuanceMintRedeemer(paramsIdx: number): Data {
  return mConStr0([paramsIdx]);
}

export function issuanceLogicRedeemer(
  entries: { policy: string; index: number; proof?: "output" | "ref" }[],
): Data {
  return new Map(
    entries.map(
      (e) =>
        [
          e.policy,
          e.proof === "ref" ? mConStr0([e.index]) : mConStr1([e.index]),
        ] as [string, Data],
    ),
  );
}

export type MultisigScript =
  | { kind: "signature"; keyHash: string }
  | { kind: "allOf"; scripts: MultisigScript[] }
  | { kind: "anyOf"; scripts: MultisigScript[] }
  | { kind: "atLeast"; required: number; scripts: MultisigScript[] }
  | { kind: "before"; time: number }
  | { kind: "after"; time: number }
  | { kind: "script"; scriptHash: string };

export function multisigToData(s: MultisigScript): Data {
  switch (s.kind) {
    case "signature":
      return mConStr(0, [s.keyHash]);
    case "allOf":
      return mConStr(1, [s.scripts.map(multisigToData)]);
    case "anyOf":
      return mConStr(2, [s.scripts.map(multisigToData)]);
    case "atLeast":
      return mConStr(3, [s.required, s.scripts.map(multisigToData)]);
    case "before":
      return mConStr(4, [s.time]);
    case "after":
      return mConStr(5, [s.time]);
    case "script":
      return mConStr(6, [s.scriptHash]);
  }
}

export function multisigSignature(keyHash: string): MultisigScript {
  return { kind: "signature", keyHash };
}
