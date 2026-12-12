/**
 * `IssuanceCborHex` registration template splitter traced from
 * IOG ContractsLibrary v0.2.0 (`e2e/src/cip113/template.ts`).
 */

import { applyParamsToScript, mConStr1 } from "@meshsdk/core";

import { unwrapCborBytes } from "./core.js";

export interface IssuanceTemplate {
  prefix: string;
  postfix: string;
}

export function issuanceTemplate(
  issuanceMintCode: string,
  mintingLogicHash: string,
  paramsPolicy: string,
): IssuanceTemplate {
  const applied = applyParamsToScript(
    issuanceMintCode,
    [mConStr1([mintingLogicHash]), paramsPolicy],
    "Mesh",
  ) as string;
  const content = unwrapCborBytes(applied);

  const anchor = `d87a9f581c${mintingLogicHash}`;
  const at = content.indexOf(anchor);
  if (at === -1) {
    throw new Error(
      "issuance_mint: minting-logic credential not found in applied program",
    );
  }
  const hashStart = at + "d87a9f581c".length;
  const hashEnd = hashStart + mintingLogicHash.length;
  if (content.slice(hashEnd, hashEnd + 2) !== "ff") {
    throw new Error("issuance_mint: unexpected credential framing");
  }

  const prefix = content.slice(0, hashStart);
  const postfix = content.slice(hashEnd);
  if (prefix + mintingLogicHash + postfix !== content) {
    throw new Error(
      "issuance_mint: template split does not reconstruct the program",
    );
  }
  return { prefix, postfix };
}
