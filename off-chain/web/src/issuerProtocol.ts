/**
 * Explicit JSON fetch transport contract for the CIP-113 Issuer Toolkit UI.
 *
 * Endpoints:
 *   GET  /api/issuer/config[?policyId=...&assetName=...&settingsNft=...&instrumentId=...]
 *   POST /api/issuer/build
 *   POST /api/issuer/submit
 *
 * Planned operations stay disabled in the UI unless `/api/issuer/config`
 * explicitly reports `capabilities[operation].enabled === true`.
 */

export type IssuerOperationId =
  | "create_issuer"
  | "inspect_instrument"
  | "issue_tokens"
  | "update_eligibility"
  | "transfer_settle";

export type SigningMode = "eternl" | "server";
export type EligibilityStage = "propose" | "apply";
export type TransferSettleMode = "transfer" | "settle";
export type SettlementRole = "seller" | "buyer";

export interface OperationCapability {
  enabled: boolean;
  status?: "available" | "planned" | "unavailable";
  reason?: string;
  requiresWalletSignature?: boolean;
  supportedModes?: string[];
}

export type IssuerCapabilities = Record<IssuerOperationId, OperationCapability>;

export interface CoreDeploymentInfo {
  network: string;
  factoryVersion?: string;
  registryAddress?: string;
  registryPolicyId?: string;
  settingsScriptHash?: string;
}

export interface ModuleCatalogueItem {
  id: string;
  name: string;
  version?: string;
  description?: string;
  configurable?: boolean;
  defaultEnabled?: boolean;
}

export interface InstrumentModuleSummary {
  id: string;
  name: string;
  version?: string;
  enabled: boolean;
  summary?: string;
}

export interface PendingSettingsProposal {
  proposalId: string;
  effectiveAfter?: string;
  summary?: string;
}

export interface InstrumentDescriptor {
  instrumentId?: string;
  network: string;
  policyId: string;
  assetName: string;
  ticker?: string;
  factoryVersion?: string;
  settingsNft?: string;
  settingsAddress?: string;
  registryStatus?: "verified" | "unverified" | "pending";
  termsUri?: string;
  termsHash?: string;
  termsHashVerified?: boolean;
  totalIssued?: string;
  transferStartTime?: string | null;
  modules: InstrumentModuleSummary[];
  eligibleCount?: number;
  eligibleHolders?: string[];
  pendingProposals?: PendingSettingsProposal[];
}

export interface IssuerConfigResponse {
  network?: "local" | "preprod" | string;
  height?: number;
  toolkitVersion?: string;
  serverWalletAvailable?: boolean;
  coreDeployment?: CoreDeploymentInfo;
  capabilities?: Partial<Record<IssuerOperationId, Partial<OperationCapability>>>;
  modules?: ModuleCatalogueItem[];
  knownInstruments?: InstrumentDescriptor[];
  inspectedInstrument?: InstrumentDescriptor | null;
  error?: string;
}

export interface InspectInstrumentQuery {
  policyId?: string;
  assetName?: string;
  settingsNft?: string;
  instrumentId?: string;
}

/** Public CIP-30 wallet snapshot produced by `readEternl`. */
export interface IssuerWalletContext {
  networkId: number;
  changeAddress: string;
  utxos: string[];
  collateral: string[];
}

export interface CreateIssuerParams {
  assetName: string;
  ticker?: string;
  initialSupply: string;
  factoryVersion?: string;
  modules: {
    eligibilityRequired: boolean;
    transferStartTime?: string;
  };
  roles?: {
    issuanceAddress?: string;
    proposerAddress?: string;
    applierAddress?: string;
  };
  termsUri?: string;
  termsHash?: string;
  initialEligibleHolders?: string[];
}

export interface TokenAllocation {
  recipientAddress: string;
  amount: string;
}

export interface IssueTokensParams {
  policyId: string;
  assetName: string;
  settingsNft?: string;
  allocations: TokenAllocation[];
}

export interface EligibilityChange {
  holderAddress: string;
  eligible: boolean;
}

export interface UpdateEligibilityParams {
  stage: EligibilityStage;
  policyId: string;
  settingsNft?: string;
  proposalId?: string;
  changes: EligibilityChange[];
  note?: string;
}

export interface TransferSettleParams {
  mode: TransferSettleMode;
  policyId: string;
  assetName: string;
  amount: string;
  fromAddress?: string;
  toAddress: string;
  settlementAda?: string;
  sellerAddress?: string;
  buyerAddress?: string;
  role?: SettlementRole;
  quoteRef?: string;
}

export type IssuerBuildRequest =
  | {
      operation: "create_issuer";
      signingMode: SigningMode;
      wallet?: IssuerWalletContext;
      params: CreateIssuerParams;
    }
  | {
      operation: "issue_tokens";
      signingMode: SigningMode;
      wallet?: IssuerWalletContext;
      params: IssueTokensParams;
    }
  | {
      operation: "update_eligibility";
      signingMode: SigningMode;
      wallet?: IssuerWalletContext;
      params: UpdateEligibilityParams;
    }
  | {
      operation: "transfer_settle";
      signingMode: SigningMode;
      wallet?: IssuerWalletContext;
      params: TransferSettleParams;
    };

export interface IssuerBuildSummary {
  description?: string;
  feeLovelace?: string;
  warnings?: string[];
}

export interface IssuerBuildResponse {
  draftId: string;
  unsignedTx: string;
  partialSign?: boolean;
  requiredSigners?: string[];
  summary?: IssuerBuildSummary;
}

export interface IssuerSubmitRequest {
  draftId: string;
  operation: Exclude<IssuerOperationId, "inspect_instrument">;
  signingMode: SigningMode;
  witnesses?: string;
  additionalWitnesses?: string[];
  signerRole?: string;
}

export interface IssuerSubmitResponse {
  status?: "submitted" | "awaiting_counterparty";
  txHash?: string;
  draftId?: string;
  missingSigners?: string[];
  message?: string;
  instrument?: InstrumentDescriptor;
}

export const OPERATION_LABELS: Record<IssuerOperationId, string> = {
  create_issuer: "Create issuer",
  inspect_instrument: "Inspect instrument",
  issue_tokens: "Issue tokens",
  update_eligibility: "Eligibility updates",
  transfer_settle: "Transfer & settle",
};

const DEFAULT_PLANNED_REASON = "Planned — endpoint capability not yet enabled by /api/issuer/config.";

export function normalizeCapabilities(raw?: IssuerConfigResponse["capabilities"]): IssuerCapabilities {
  const ids: IssuerOperationId[] = [
    "create_issuer",
    "inspect_instrument",
    "issue_tokens",
    "update_eligibility",
    "transfer_settle",
  ];
  const out = {} as IssuerCapabilities;
  for (const id of ids) {
    const entry = raw?.[id];
    const enabled = entry?.enabled === true;
    out[id] = {
      enabled,
      status: entry?.status ?? (enabled ? "available" : "planned"),
      reason: entry?.reason ?? (enabled ? undefined : DEFAULT_PLANNED_REASON),
      requiresWalletSignature: entry?.requiresWalletSignature ?? id !== "inspect_instrument",
      supportedModes: entry?.supportedModes,
    };
  }
  return out;
}
