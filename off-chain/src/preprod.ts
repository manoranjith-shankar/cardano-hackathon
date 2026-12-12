import { readFileSync } from "node:fs";
import { parse } from "dotenv";
import type { ProviderConfig } from "./node.js";

export const preprodFile = new URL("../.env.preprod.local", import.meta.url);

type PreprodConfig =
  | { ok: true; provider: ProviderConfig; mnemonic?: string[] }
  | { ok: false; issue: string };

export function loadPreprodConfig(): PreprodConfig {
  let settings: Record<string, string>;
  try {
    settings = parse(readFileSync(preprodFile));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    settings = {};
  }

  const mnemonic = settings.MNEMONIC?.trim();
  const apiKey = settings.DEMETER_API_KEY?.trim();
  if (!apiKey || !/^[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?$/.test(apiKey)) {
    return { ok: false, issue: "Set a Cardano Preprod DEMETER_API_KEY in .env.preprod.local." };
  }
  return {
    ok: true,
    provider: {
      kind: "blockfrost",
      url: `https://${apiKey}.cardano-preprod.blockfrost-m1.dmtr.host/api/v0/`,
    },
    mnemonic: mnemonic?.split(/\s+/),
  };
}
