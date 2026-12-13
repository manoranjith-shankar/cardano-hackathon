import type { Cip30WalletApi } from "@meshsdk/core";

type CardanoWindow = Window & {
  cardano?: { eternl?: { enable(): Promise<Cip30WalletApi> } };
};

export async function checkTestnet(wallet: Cip30WalletApi) {
  const networkId = await wallet.getNetworkId();
  if (networkId !== 0) throw new Error("Eternl is on mainnet. Switch to a testnet and reconnect.");
  return networkId;
}

export async function connectEternl() {
  const connector = (window as CardanoWindow).cardano?.eternl;
  if (!connector) throw new Error("Eternl wasn’t found. Open this page in a browser where the Eternl extension is enabled.");
  const wallet = await connector.enable();
  await checkTestnet(wallet);
  return wallet;
}

async function readCollateral(wallet: Cip30WalletApi) {
  // CIP-30 encodes the requested collateral amount as a CBOR Coin. 1 ADA is 1,000,000 lovelace.
  const params = { amount: "1a000f4240" };
  try {
    return await (wallet.getCollateral ? wallet.getCollateral(params) : wallet.experimental?.getCollateral?.(params)) ?? [];
  } catch (error) {
    if (walletErrorCode(error) === -4) throw error;
    // Mesh can also select collateral from the ordinary spendable outputs.
    return [];
  }
}

export async function readEternl(wallet: Cip30WalletApi) {
  const networkId = await checkTestnet(wallet);
  const [changeAddress, utxos, collateral] = await Promise.all([
    wallet.getChangeAddress(),
    wallet.getUtxos(),
    readCollateral(wallet),
  ]);
  return { networkId, changeAddress, utxos: utxos ?? [], collateral };
}

export function walletErrorCode(error: unknown) {
  return error && typeof error === "object" && "code" in error ? error.code : undefined;
}

export function walletErrorMessage(error: unknown, fallback: string) {
  if (walletErrorCode(error) === -4) return "The Eternl account changed. Reconnect Eternl and try again.";
  if (error instanceof Error) return error.message;
  if (error && typeof error === "object" && "info" in error && typeof error.info === "string") return error.info;
  return fallback;
}
