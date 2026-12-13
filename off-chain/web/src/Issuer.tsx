import { useCallback, useEffect, useMemo, useState, type FormEvent } from "react";
import type { Cip30WalletApi } from "@meshsdk/core";
import { connectEternl, walletErrorCode, walletErrorMessage } from "./eternl";
import {
  buildConfigUrl,
  executeIssuerTx,
  fetchIssuerConfig,
  fetchOwnedInstruments,
  issuerApiPath,
  workspaceNetwork,
  type ExecutionStage,
} from "./issuerClient";
import WorkspaceOverview from "./WorkspaceOverview";
import { TOOLKIT_DOCS, TOOLKIT_NAME } from "./toolkit";
import OfferingPanel from "./OfferingPanel";
import ServicingPanel from "./ServicingPanel";
import WorkspaceGuide from "./WorkspaceGuide";
import {
  normalizeCapabilities,
  OPERATION_LABELS,
  type CreateIssuerParams,
  type EligibilityChange,
  type EligibilityStage,
  type InstrumentDescriptor,
  type IssuerBuildRequest,
  type IssuerConfigResponse,
  type IssuerOperationId,
  type IssuerSubmitResponse,
  type OperationCapability,
  type OwnedInstrument,
  type SigningMode,
  type TokenAllocation,
  type TransferSettleMode,
} from "./issuerProtocol";

interface IssuerActivityEntry {
  id: string;
  operation: Exclude<IssuerOperationId, "inspect_instrument">;
  status: "submitted" | "awaiting_counterparty";
  txHash?: string;
  draftId: string;
  missingSigners?: string[];
  message?: string;
}

interface PendingIssuerCreation {
  id: string;
  next: "register_rules" | "register_instrument" | "finish_registration";
  txHashes: string[];
  params: CreateIssuerParams;
}

const WORKSPACE_LINKS = [
  { view: "overview", path: "", label: "Overview" },
  { view: "create_issuer", path: "create", label: OPERATION_LABELS.create_issuer },
  { view: "inspect_instrument", path: "find", label: OPERATION_LABELS.inspect_instrument },
  { view: "issue_tokens", path: "issue", label: OPERATION_LABELS.issue_tokens },
  { view: "update_eligibility", path: "holders", label: OPERATION_LABELS.update_eligibility },
  { view: "transfer_settle", path: "transfers", label: "Transfer assets" },
  { view: "offering", path: "offerings", label: "Offerings" },
  { view: "servicing", path: "servicing", label: "Instrument servicing" },
  { view: "guide", path: "help", label: "Help" },
] as const;

type WorkspaceView = typeof WORKSPACE_LINKS[number]["view"];

const DEFAULT_INITIAL_HOLDERS = [
  "addr_test1qpxpuzwdwean2fr7vp26n9r5njwujqvy28ndtshqfj7nt7cy9s6keny2d0npmmz4a62uk69ye7pdch0p5yg8j5mp4g2s4pcmmy",
  "addr_test1qr08y0my3tsaa9rxnw3xlm3h2q77yhydqwnh473vntue9703lkp8vnnt8g7w7ky7nhcyczffq74jdn44u756phf7lq3qn62x6y",
  "addr_test1qqq3g87mnvwmzcufgm7d6fkuh7x6p8lhlakzmgvp9azzum444y0fn8g7t269zepu68khfquadzx8n2prm02phnjk6n8qncskse",
].join("\n");
const DEFAULT_ISSUANCE_FEE = {
  address: "addr_test1qrsuz383mn3zvqzk3qmkmtuytkqlh7d5qepxg3u6fqy368tgzn5949zwxhtju0c02u6eugprfyz02zk2ezan4kkfvxustpk09n",
  lovelace: "2000000",
};

const WORKSPACE_GROUPS = [
  { title: "Instruments", links: WORKSPACE_LINKS.slice(0, 3) },
  { title: "Operations", links: WORKSPACE_LINKS.slice(3, -1) },
  { title: "", links: WORKSPACE_LINKS.slice(-1) },
];

function currentView(): WorkspaceView {
  if (window.location.hash === "#guide") return "guide";
  return WORKSPACE_LINKS.find(({ path }) => `#${path}` === window.location.hash)?.view ?? "overview";
}

export function parsePendingCreation(value: string | null): PendingIssuerCreation | undefined {
  if (!value) return undefined;
  let parsed: unknown;
  try {
    parsed = JSON.parse(value);
  } catch {
    return undefined;
  }
  if (!parsed || typeof parsed !== "object") return undefined;
  const record = parsed as Record<string, unknown>;
  const params = record.params;
  if (
    typeof record.id !== "string" ||
    !record.id ||
    (record.next !== "register_rules" &&
      record.next !== "register_instrument" &&
      record.next !== "finish_registration") ||
    !Array.isArray(record.txHashes) ||
    !params ||
    typeof params !== "object"
  ) {
    return undefined;
  }
  const txHashes: string[] = [];
  for (const savedHash of record.txHashes as unknown[]) {
    if (typeof savedHash === "string" && /^[a-f0-9]{64}$/i.test(savedHash)) {
      txHashes.push(savedHash);
    } else if (
      savedHash && typeof savedHash === "object" &&
      "kind" in savedHash && savedHash.kind === "BuiltTx" &&
      "txHash" in savedHash && typeof savedHash.txHash === "string" && /^[a-f0-9]{64}$/i.test(savedHash.txHash)
    ) {
      // Older submit responses stored the full MeshJS object in the hash list.
      txHashes.push(savedHash.txHash);
    } else {
      return undefined;
    }
  }
  const createParams = params as CreateIssuerParams;
  if (
    typeof createParams.assetName !== "string" ||
    typeof createParams.initialSupply !== "string" ||
    typeof createParams.modules !== "object" ||
    createParams.modules === null ||
    typeof createParams.modules.eligibilityRequired !== "boolean" ||
    (createParams.modules.transferStartTime !== undefined &&
      typeof createParams.modules.transferStartTime !== "string") ||
    (createParams.ticker !== undefined && typeof createParams.ticker !== "string") ||
    (createParams.factoryVersion !== undefined && typeof createParams.factoryVersion !== "string") ||
    (createParams.termsUri !== undefined && typeof createParams.termsUri !== "string") ||
    (createParams.termsHash !== undefined && typeof createParams.termsHash !== "string") ||
    (createParams.initialEligibleHolders !== undefined &&
      (!Array.isArray(createParams.initialEligibleHolders) ||
        !createParams.initialEligibleHolders.every((holder) => typeof holder === "string"))) ||
    (createParams.roles !== undefined &&
      (typeof createParams.roles !== "object" ||
        createParams.roles === null ||
        (createParams.roles.issuanceAddress !== undefined && typeof createParams.roles.issuanceAddress !== "string") ||
        (createParams.roles.proposerAddress !== undefined && typeof createParams.roles.proposerAddress !== "string") ||
        (createParams.roles.applierAddress !== undefined && typeof createParams.roles.applierAddress !== "string")))
  ) {
    return undefined;
  }
  return {
    id: record.id,
    next: record.next,
    txHashes,
    params: createParams,
  };
}

export function setupStepLabel(step: PendingIssuerCreation["next"]): string {
  if (step === "register_rules") return "Register rules";
  if (step === "register_instrument") return "Create settings";
  return "Register instrument";
}

export function shouldClearPendingCreation(
  pending: PendingIssuerCreation | undefined,
  submit: IssuerSubmitResponse,
): boolean {
  if (!pending || submit.creation) return false;
  return Boolean(submit.instrument || pending.next === "finish_registration");
}

const STAGE_MESSAGES: Record<ExecutionStage, string> = {
  reading_wallet: "Reading your Eternl wallet…",
  building: "Preparing the transaction…",
  signing: "Review the transaction in Eternl…",
  submitting: "Submitting to Cardano…",
};

function parseList(raw: string): string[] {
  return raw
    .split(/[\n,]+/)
    .map((entry) => entry.trim())
    .filter((entry) => entry.length > 0);
}

function shortenHex(value: string, head = 12, tail = 8): string {
  if (value.length <= head + tail + 3) return value;
  return `${value.slice(0, head)}…${value.slice(-tail)}`;
}

function IssuerReceipt({ entry, preprod }: { entry: IssuerActivityEntry; preprod: boolean }) {
  const [height, setHeight] = useState<number>();
  const [failed, setFailed] = useState(false);
  const [waiting, setWaiting] = useState(true);
  const [copyLabel, setCopyLabel] = useState("Copy");

  useEffect(() => {
    if (entry.status !== "submitted" || !entry.txHash) return;
    const controller = new AbortController();
    let timer: number;
    let attempts = 0;
    async function check() {
      try {
        const response = await fetch(issuerApiPath(`tx/${entry.txHash}`), { signal: controller.signal });
        if (response.ok) {
          const { blockHeight, valid } = (await response.json()) as { blockHeight: number | null; valid?: boolean };
          if (blockHeight !== null) {
            setFailed(valid === false);
            setHeight(blockHeight);
            return;
          }
        }
      } catch {
        // Provider may still be indexing the block.
      }
      if (controller.signal.aborted) return;
      if (++attempts < 60) timer = window.setTimeout(check, 5000);
      else setWaiting(false);
    }
    void check();
    return () => {
      controller.abort();
      window.clearTimeout(timer);
    };
  }, [entry.status, entry.txHash]);

  const valueToCopy = entry.txHash ?? entry.draftId;

  async function copy() {
    try {
      await navigator.clipboard.writeText(valueToCopy);
      setCopyLabel("Copied");
    } catch {
      setCopyLabel("Select to copy");
    }
  }

  return (
    <li className="receipt">
      <div>
        <strong>{OPERATION_LABELS[entry.operation]}</strong>
        {entry.status === "awaiting_counterparty" ? (
          <span className="receipt-state">
            Awaiting counterparty signature
            {entry.missingSigners?.length ? ` · Missing: ${entry.missingSigners.join(", ")}` : ""}
          </span>
        ) : (
          <span className={failed ? "receipt-state failed" : height === undefined ? "receipt-state" : "receipt-state confirmed"}>
            {height === undefined
              ? waiting
                ? "Submitted · waiting for block"
                : "Submitted · confirmation pending"
              : failed ? `Script failed · Block ${height}` : `Confirmed · Block ${height}`}
          </span>
        )}
        <code>{entry.txHash ? `tx: ${entry.txHash}` : `draft: ${entry.draftId}`}</code>
        {preprod && entry.status === "submitted" && entry.txHash && /^[a-f0-9]{64}$/i.test(entry.txHash) && (
          <a href={`https://preprod.cardanoscan.io/transaction/${entry.txHash}`} target="_blank" rel="noopener noreferrer">
            View on Cardanoscan
          </a>
        )}
        {entry.message && <p className="issuer-receipt-note">{entry.message}</p>}
      </div>
      <button type="button" className="copy" onClick={() => void copy()}>
        {copyLabel}
      </button>
    </li>
  );
}

function CapabilityNote({ capability }: { capability: OperationCapability }) {
  if (capability.enabled) return null;
  return (
    <p className="issuer-planned-note" role="status">
      {capability.reason ?? "The transaction service is unavailable."}
    </p>
  );
}

function InstrumentView({
  instrument,
  onUseInstrument,
}: {
  instrument: InstrumentDescriptor;
  onUseInstrument: (instrument: InstrumentDescriptor) => void;
}) {
  return (
    <div className="issuer-descriptor">
      <div className="issuer-descriptor-head">
        <div>
          <h3>
            {instrument.ticker ? `${instrument.ticker} · ` : ""}
            {instrument.assetName}
          </h3>
          <span className="issuer-meta">Network: {instrument.network}</span>
        </div>
        <div className="issuer-descriptor-actions">
          {instrument.registryStatus && (
            <span className={`issuer-badge ${instrument.registryStatus === "verified" ? "is-ready" : "is-planned"}`}>
              Registry: {instrument.registryStatus}
            </span>
          )}
          <button type="button" className="copy" onClick={() => onUseInstrument(instrument)}>
            Load into forms
          </button>
        </div>
      </div>

      <dl className="issuer-kv">
        <div>
          <dt>Policy ID</dt>
          <dd><code>{instrument.policyId}</code></dd>
        </div>
        <div>
          <dt>Asset name</dt>
          <dd><code>{instrument.assetName}</code></dd>
        </div>
        {instrument.factoryVersion && (
          <div>
            <dt>Factory version</dt>
            <dd>{instrument.factoryVersion}</dd>
          </div>
        )}
        {instrument.settingsNft && (
          <div>
            <dt>Settings NFT</dt>
            <dd><code>{instrument.settingsNft}</code></dd>
          </div>
        )}
        {instrument.settingsAddress && (
          <div>
            <dt>Settings address</dt>
            <dd><code>{instrument.settingsAddress}</code></dd>
          </div>
        )}
        {instrument.totalIssued !== undefined && (
          <div>
            <dt>Total issued</dt>
            <dd>{instrument.totalIssued}</dd>
          </div>
        )}
        <div>
          <dt>Transfer start time</dt>
          <dd>{instrument.transferStartTime ?? "Immediate / none"}</dd>
        </div>
        {instrument.termsUri && (
          <div>
            <dt>Terms URI</dt>
            <dd>
              <code>{instrument.termsUri}</code>
              {instrument.termsHashVerified !== undefined && (
                <span className="issuer-inline-status">
                  {instrument.termsHashVerified ? " · Hash verified" : " · Hash unverified"}
                </span>
              )}
            </dd>
          </div>
        )}
        {instrument.termsHash && (
          <div>
            <dt>Terms hash</dt>
            <dd><code>{instrument.termsHash}</code></dd>
          </div>
        )}
      </dl>

      <div className="issuer-subgrid">
        <section className="issuer-box">
          <h4>Attached modules ({instrument.modules.length})</h4>
          {instrument.modules.length === 0 ? (
            <p>No modules reported.</p>
          ) : (
            <ul className="issuer-list">
              {instrument.modules.map((mod) => (
                <li key={mod.id}>
                  <div className="output-owner">
                    <strong>{mod.name}</strong>
                    <span>{mod.enabled ? "Enabled" : "Disabled"}{mod.version ? ` · ${mod.version}` : ""}</span>
                  </div>
                  {mod.summary && <div className="output-detail">{mod.summary}</div>}
                </li>
              ))}
            </ul>
          )}
        </section>

        <section className="issuer-box">
          <h4>
            Eligible holders
            {instrument.eligibleCount !== undefined ? ` (${instrument.eligibleCount})` : ""}
          </h4>
          {instrument.eligibleHolders && instrument.eligibleHolders.length > 0 ? (
            <ul className="issuer-list">
              {instrument.eligibleHolders.map((holder) => (
                <li key={holder}><code>{holder}</code></li>
              ))}
            </ul>
          ) : (
            <p>No eligible holder addresses returned in this snapshot.</p>
          )}

          {instrument.pendingProposals && instrument.pendingProposals.length > 0 && (
            <>
              <h4 className="issuer-subhead">Pending Settings proposals</h4>
              <ul className="issuer-list">
                {instrument.pendingProposals.map((proposal) => (
                  <li key={proposal.proposalId}>
                    <strong>{proposal.proposalId}</strong>
                    {proposal.effectiveAfter && <div className="output-detail">Effective: {proposal.effectiveAfter}</div>}
                    {proposal.summary && <div className="output-detail">{proposal.summary}</div>}
                  </li>
                ))}
              </ul>
            </>
          )}
        </section>
      </div>
    </div>
  );
}

export default function Issuer() {
  const [view, setView] = useState<WorkspaceView>(currentView);
  const isOperation = view !== "overview" && view !== "guide";
  const activeOp = isOperation ? view : "create_issuer";
  const [config, setConfig] = useState<IssuerConfigResponse>();
  const [configError, setConfigError] = useState<string>();
  const [loadingConfig, setLoadingConfig] = useState(true);

  const [eternl, setEternl] = useState<Cip30WalletApi>();
  const [eternlAddress, setEternlAddress] = useState<string>();
  const [connectingWallet, setConnectingWallet] = useState(false);
  const [testWalletSelected, setTestWalletSelected] = useState(false);

  const [pendingOp, setPendingOp] = useState<IssuerOperationId>();
  const [notice, setNotice] = useState<{ message: string; error?: boolean }>();
  const [activities, setActivities] = useState<IssuerActivityEntry[]>([]);
  const [pendingCreation, setPendingCreation] = useState<PendingIssuerCreation>();
  const [creationStorageReady, setCreationStorageReady] = useState<string>();

  // Shared active instrument identifiers
  const [policyId, setPolicyId] = useState("");
  const [assetName, setAssetName] = useState("");
  const [settingsNft, setSettingsNft] = useState("");

  // 1. Create issuer state
  const [createAssetName, setCreateAssetName] = useState("");
  const [createTicker, setCreateTicker] = useState("");
  const [createSupply, setCreateSupply] = useState("");
  const [createFactoryVersion, setCreateFactoryVersion] = useState("0.3.0");
  const [createApplyDelay, setCreateApplyDelay] = useState("");
  const [createRepayment, setCreateRepayment] = useState(false);
  const [createMaturity, setCreateMaturity] = useState("");
  const [createPaymentUnit, setCreatePaymentUnit] = useState("");
  const [createPrincipal, setCreatePrincipal] = useState("");
  const [createEligibilityRequired, setCreateEligibilityRequired] = useState(true);
  const [createTransferStart, setCreateTransferStart] = useState("");
  const [createIssuanceAddr, setCreateIssuanceAddr] = useState("");
  const [createProposerAddr, setCreateProposerAddr] = useState("");
  const [createApplierAddr, setCreateApplierAddr] = useState("");
  const [createTermsUri, setCreateTermsUri] = useState("");
  const [createTermsHash, setCreateTermsHash] = useState("");
  const [createInitialHolders, setCreateInitialHolders] = useState(DEFAULT_INITIAL_HOLDERS);

  // 2. Inspect instrument state
  const [inspectPolicyId, setInspectPolicyId] = useState("");
  const [inspectAssetName, setInspectAssetName] = useState("");
  const [inspectSettingsNft, setInspectSettingsNft] = useState("");
  const [inspectInstrumentId, setInspectInstrumentId] = useState("");
  const [inspectedInstrument, setInspectedInstrument] = useState<InstrumentDescriptor | null>(null);

  // 3. Issue assets state
  const [allocations, setAllocations] = useState<TokenAllocation[]>([
    { recipientAddress: "", amount: "1000" },
  ]);

  // 4. Eligibility updates state
  const [eligibilityStage, setEligibilityStage] = useState<EligibilityStage>("propose");
  const [proposalId, setProposalId] = useState("");
  const [eligibilityChanges, setEligibilityChanges] = useState<EligibilityChange[]>([
    { holderAddress: "", eligible: true },
  ]);
  const [eligibilityNote, setEligibilityNote] = useState("");

  // 5. Transfer / settle state
  const [transferMode, setTransferMode] = useState<TransferSettleMode>("transfer");
  const [transferAmount, setTransferAmount] = useState("100");
  const [fromAddress, setFromAddress] = useState("");
  const [toAddress, setToAddress] = useState("");
  const [settlementAda, setSettlementAda] = useState("25");
  const [settlementDraftId, setSettlementDraftId] = useState("");

  useEffect(() => {
    function onNavigate() {
      setView(currentView());
      window.scrollTo(0, 0);
    }
    window.addEventListener("hashchange", onNavigate);
    return () => window.removeEventListener("hashchange", onNavigate);
  }, []);

  const refreshConfig = useCallback(async (signal?: AbortSignal) => {
    setLoadingConfig(true);
    try {
      const next = await fetchIssuerConfig(undefined, signal);
      setConfig(next);
      setConfigError(undefined);
      if (next.coreDeployment?.factoryVersion) {
        setCreateFactoryVersion((prev) => prev || next.coreDeployment?.factoryVersion || "");
      }
      if (next.inspectedInstrument) {
        setInspectedInstrument(next.inspectedInstrument);
      }
    } catch (error) {
      if (error instanceof DOMException && error.name === "AbortError") return;
      setConfig(undefined);
      setConfigError(error instanceof Error ? error.message : "Failed to load /api/issuer/config.");
    } finally {
      setLoadingConfig(false);
    }
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    void refreshConfig(controller.signal);
    return () => controller.abort();
  }, [refreshConfig]);

  const capabilities = useMemo(
    () => normalizeCapabilities(config?.capabilities),
    [config?.capabilities],
  );

  const signingMode: SigningMode =
    !eternl && testWalletSelected && config?.serverWalletAvailable ? "server" : "eternl";
  const hasSigner = Boolean(eternl) || (testWalletSelected && Boolean(config?.serverWalletAvailable));
  const activeCapability = capabilities[activeOp];

  const selectedNetwork = workspaceNetwork ?? config?.network ?? "";
  const [owned, setOwned] = useState<{ wallet: Cip30WalletApi; instruments: OwnedInstrument[]; seed?: string;
    address?: string; paymentKeyHash?: string; stakeKeyHash?: string; error?: string }>();
  const [inventoryRevision, setInventoryRevision] = useState(0);
  const inventory = owned?.wallet === eternl ? owned : undefined;
  useEffect(() => {
    if (!eternl || selectedNetwork !== "preprod") return;
    const controller = new AbortController();
    setOwned(undefined);
    void fetchOwnedInstruments(eternl, activeOp === "offering", controller.signal)
      .then(({ instruments, demo }) => {
        if (controller.signal.aborted) return;
        setOwned({ wallet: eternl, instruments, ...demo });
      })
      .catch(error => {
        if (!controller.signal.aborted) setOwned({ wallet: eternl, instruments: [], error: walletErrorMessage(error, "Could not load owned instruments.") });
      });
    return () => controller.abort();
  }, [eternl, selectedNetwork, inventoryRevision, activeOp]);
  const creationStorageKey = selectedNetwork
    ? `issuer-toolkit:pending-creation:${window.location.origin}:${selectedNetwork}`
    : undefined;

  useEffect(() => {
    setCreationStorageReady(undefined);
    setPendingCreation(undefined);
    if (!creationStorageKey) return;

    try {
      const saved = sessionStorage.getItem(creationStorageKey);
      const restored = parsePendingCreation(saved);
      if (saved && !restored) {
        sessionStorage.removeItem(creationStorageKey);
        setNotice({ message: "Saved setup data was invalid and has been cleared.", error: true });
      }
      setPendingCreation(restored);
      if (restored) {
        setCreateAssetName(restored.params.assetName);
        setCreateTicker(restored.params.ticker ?? "");
        setCreateSupply(restored.params.initialSupply);
        setCreateFactoryVersion(restored.params.factoryVersion ?? "");
      setCreateApplyDelay(restored.params.modules.applyDelaySeconds ?? "");
      setCreateRepayment(Boolean(restored.params.repayment));
      setCreateMaturity(restored.params.repayment?.dueAt ?? "");
      setCreatePaymentUnit(restored.params.repayment?.paymentUnit ?? "");
      setCreatePrincipal(restored.params.repayment?.unitPrincipal ?? "");
        setCreateEligibilityRequired(restored.params.modules.eligibilityRequired);
        setCreateTransferStart(restored.params.modules.transferStartTime ?? "");
        setCreateIssuanceAddr(restored.params.roles?.issuanceAddress ?? "");
        setCreateProposerAddr(restored.params.roles?.proposerAddress ?? "");
        setCreateApplierAddr(restored.params.roles?.applierAddress ?? "");
        setCreateTermsUri(restored.params.termsUri ?? "");
        setCreateTermsHash(restored.params.termsHash ?? "");
        setCreateInitialHolders((restored.params.initialEligibleHolders ?? []).join("\n"));
      }
      setCreationStorageReady(creationStorageKey);
    } catch (error) {
      setNotice({
        message: error instanceof Error ? `Unable to restore the pending setup: ${error.message}` : "Unable to restore the pending setup.",
        error: true,
      });
      setCreationStorageReady(creationStorageKey);
    }
  }, [creationStorageKey]);

  useEffect(() => {
    if (!creationStorageKey || creationStorageReady !== creationStorageKey) return;
    try {
      if (pendingCreation) {
        sessionStorage.setItem(creationStorageKey, JSON.stringify(pendingCreation));
      } else {
        sessionStorage.removeItem(creationStorageKey);
      }
    } catch (error) {
      setNotice({
        message: error instanceof Error ? `Unable to save pending setup: ${error.message}` : "Unable to save pending setup.",
        error: true,
      });
    }
  }, [creationStorageKey, creationStorageReady, pendingCreation]);


  async function connect() {
    setConnectingWallet(true);
    setNotice(undefined);
    try {
      const wallet = await connectEternl();
      const addr = await wallet.getChangeAddress();
      setEternl(wallet);
      setEternlAddress(addr);
      setTestWalletSelected(false);
    } catch (error) {
      setNotice({ message: walletErrorMessage(error, "Eternl connection failed."), error: true });
    } finally {
      setConnectingWallet(false);
    }
  }

  function disconnect() {
    setEternl(undefined);
    setEternlAddress(undefined);
  }

  function applyInstrumentToForms(instrument: InstrumentDescriptor) {
    setProposalId(instrument.pendingProposals?.[0]?.proposalId ?? "");
    setPolicyId(instrument.policyId);
    setAssetName(instrument.assetName);
    setSettingsNft(instrument.settingsNft ?? "");
    setInspectPolicyId(instrument.policyId);
    setInspectAssetName(instrument.assetName);
    setInspectSettingsNft(instrument.settingsNft ?? "");
    if (instrument.initialSupply && !instrument.totalIssued) {
      setAllocations([{ recipientAddress: "", amount: instrument.initialSupply }]);
    }
    setNotice({
      message: `Loaded instrument ${instrument.ticker ?? instrument.assetName} (${shortenHex(instrument.policyId, 8, 6)}) into transaction forms.`,
    });
  }

  function renderOwnedInstruments() {
    if (selectedNetwork !== "preprod" || !eternl) return null;
    return (
      <div className="issuer-known">
        <strong>Owned instruments</strong>
        <button type="button" className="copy" onClick={() => setInventoryRevision(value => value + 1)}>Refresh</button>
        <div className="issuer-known-buttons">
          {inventory?.instruments.map(item => (
            <button type="button" className="copy" key={item.policyId}
              aria-pressed={(activeOp === "inspect_instrument" ? inspectPolicyId : policyId) === item.policyId}
              onClick={() => {
                applyInstrumentToForms(item);
                setInspectedInstrument(item);
              }}>
              {item.ticker || item.assetName || shortenHex(item.policyId, 8, 6)}
              {item.isIssuer ? " · Issuer" : ""} · {item.heldQuantity} held
            </button>
          ))}
        </div>
        {(!inventory || inventory.error || !inventory.instruments.length) && (
          <p role="status">{inventory?.error ?? (inventory ? "No workspace instruments found for this wallet." : "Loading owned instruments…")}</p>
        )}
      </div>
    );
  }

  function getCreateParams(): CreateIssuerParams {
    return {
      assetName: createAssetName.trim(),
      ticker: createTicker.trim() || undefined,
      initialSupply: createSupply.trim(),
      factoryVersion: createFactoryVersion.trim() || undefined,
      ...(["0.2.0", "0.3.0"].includes(createFactoryVersion) ? { issuanceFee: DEFAULT_ISSUANCE_FEE } : {}),
      ...(createFactoryVersion === "0.3.0" && createRepayment ? { repayment: {
        dueAt: createMaturity.trim(), paymentUnit: createPaymentUnit.trim(), unitPrincipal: createPrincipal.trim(),
      } } : {}),
      modules: {
        eligibilityRequired: createEligibilityRequired,
        transferStartTime: createTransferStart.trim() || undefined,
        applyDelaySeconds: createApplyDelay.trim() || undefined,
      },
      roles: {
        issuanceAddress: createIssuanceAddr.trim() || undefined,
        proposerAddress: createProposerAddr.trim() || undefined,
        applierAddress: createApplierAddr.trim() || undefined,
      },
      termsUri: createTermsUri.trim() || undefined,
      termsHash: createTermsHash.trim() || undefined,
      initialEligibleHolders: parseList(createInitialHolders),
    };
  }

  function currentBuildPreview(): object {
    if (activeOp === "inspect_instrument") {
      return {
        method: "GET",
        url: buildConfigUrl({
          policyId: inspectPolicyId,
          assetName: inspectAssetName,
          settingsNft: inspectSettingsNft,
          instrumentId: inspectInstrumentId,
        }),
      };
    }

    const walletPlaceholder =
      signingMode === "eternl"
        ? {
            networkId: 0,
            changeAddress: eternlAddress ?? "<cip30-change-address-hex>",
            utxos: ["<cip30-utxo-cbor-hex>"],
            collateral: ["<cip30-collateral-cbor-hex>"],
          }
        : undefined;

    let body: IssuerBuildRequest;
    if (activeOp === "create_issuer") {
      body = {
        operation: "create_issuer",
        signingMode,
        wallet: walletPlaceholder,
        params: { ...getCreateParams(), creationId: pendingCreation?.id },
      };
    } else if (activeOp === "issue_tokens") {
      body = {
        operation: "issue_tokens",
        signingMode,
        wallet: walletPlaceholder,
        params: {
          policyId: policyId.trim(),
          assetName: assetName.trim(),
          settingsNft: settingsNft.trim() || undefined,
          allocations: allocations.map((row) => ({
            recipientAddress: row.recipientAddress.trim(),
            amount: row.amount.trim(),
          })),
        },
      };
    } else if (activeOp === "update_eligibility") {
      body = {
        operation: "update_eligibility",
        signingMode,
        wallet: walletPlaceholder,
        params: {
          stage: eligibilityStage,
          policyId: policyId.trim(),
          settingsNft: settingsNft.trim() || undefined,
          proposalId: eligibilityStage === "apply" ? proposalId.trim() || undefined : undefined,
          changes: eligibilityChanges.map((row) => ({
            holderAddress: row.holderAddress.trim(),
            eligible: row.eligible,
          })),
          note: eligibilityNote.trim() || undefined,
        },
      };
    } else {
      body = {
        operation: "transfer_settle",
        signingMode,
        wallet: walletPlaceholder,
        params: {
          mode: transferMode,
          policyId: policyId.trim(),
          assetName: assetName.trim(),
          amount: transferAmount.trim(),
          fromAddress: fromAddress.trim() || undefined,
          toAddress: toAddress.trim(),
          ...(transferMode === "settle"
            ? {
                settlementAda: settlementAda.trim(),
                role: "buyer",
              }
            : {}),
        },
      };
    }

    return {
      build: { method: "POST", url: issuerApiPath("issuer/build"), body },
      submit: {
        method: "POST",
        url: issuerApiPath("issuer/submit"),
        body: {
          draftId: "<draftId-from-build>",
          operation: activeOp,
          signingMode,
          ...(signingMode === "eternl" ? { witnesses: "<cip30-witness-set-hex>" } : {}),
        },
      },
    };
  }

  async function runTransaction(
    operation: Exclude<IssuerOperationId, "inspect_instrument">,
    buildRequest: Parameters<typeof executeIssuerTx>[0]["buildRequest"],
    options?: {
      signerRole?: string;
      additionalWitnesses?: string[];
      settlementDraftId?: string;
      onSubmitted?: (submit: IssuerSubmitResponse) => void;
    },
  ) {
    const cap = capabilities[operation];
    if (!cap.enabled) {
      setNotice({ message: cap.reason ?? "This planned operation is disabled.", error: true });
      return;
    }
    if (!hasSigner) {
      setNotice({ message: "Connect Eternl (or select a server test wallet) before signing.", error: true });
      return;
    }
    if (pendingOp !== undefined) return;

    setPendingOp(operation);
    setNotice(undefined);
    try {
      const { build, submit } = await executeIssuerTx({
        buildRequest,
        signingMode,
        wallet: eternl,
        signerRole: options?.signerRole,
        additionalWitnesses: options?.additionalWitnesses,
        settlementDraftId: options?.settlementDraftId,
        onStage: (stage) => setNotice({ message: STAGE_MESSAGES[stage] }),
      });
      options?.onSubmitted?.(submit);

      const txHash = submit.txHash ?? submit.creation?.txHash;
      const status = submit.status ?? (txHash ? "submitted" : "awaiting_counterparty");
      const entry: IssuerActivityEntry = {
        id: `${Date.now()}-${txHash ?? submit.draftId ?? build.draftId}`,
        operation,
        status,
        txHash,
        draftId: submit.draftId ?? build.draftId,
        missingSigners: submit.missingSigners,
        message: build.summary?.description ?? submit.message,
      };
      setActivities((prev) => [entry, ...prev]);

      if (submit.instrument) {
        setInspectedInstrument(submit.instrument);
        applyInstrumentToForms(submit.instrument);
      }

      if (status === "awaiting_counterparty") {
        setNotice({
          message:
            submit.message ??
            `Partial signature recorded on draft ${entry.draftId}. Share the draft with the counterparty to finish signing.`,
        });
      } else {
        setNotice({
          message: submit.message ?? `${OPERATION_LABELS[operation]} submitted (${shortenHex(txHash ?? entry.draftId)}).`,
        });
        return entry.message;
      }
    } catch (error) {
      if (walletErrorCode(error) === -4) disconnect();
      setNotice({ message: walletErrorMessage(error, "Issuer transaction failed."), error: true });
    } finally {
      setPendingOp(undefined);
    }
  }

  async function handleCreateIssuer(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const params = pendingCreation?.params ?? getCreateParams();
    await runTransaction(
      "create_issuer",
      {
        operation: "create_issuer",
        params: { ...params, creationId: pendingCreation?.id },
      },
      {
        signerRole: "issuer",
        onSubmitted: (submit) => {
          const creation = submit.creation;
          if (creation) {
            setPendingCreation((previous) => ({
              id: creation.id,
              next: creation.next,
              txHashes: [
                ...new Set([
                  ...(previous?.id === creation.id ? previous.txHashes : []),
                  creation.txHash,
                ]),
              ],
              params,
            }));
          } else if (shouldClearPendingCreation(pendingCreation, submit)) {
            setPendingCreation(undefined);
          }
        },
      },
    );
  }

  async function handleInspectInstrument(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const cap = capabilities.inspect_instrument;
    if (!cap.enabled) {
      setNotice({ message: cap.reason ?? "Instrument inspection is disabled.", error: true });
      return;
    }
    if (pendingOp !== undefined) return;

    setPendingOp("inspect_instrument");
    setNotice(undefined);
    try {
      const response = await fetchIssuerConfig({
        policyId: inspectPolicyId,
        assetName: inspectAssetName,
        settingsNft: inspectSettingsNft,
        instrumentId: inspectInstrumentId,
      });
      setConfig(response);
      setConfigError(undefined);
      if (response.inspectedInstrument) {
        setInspectedInstrument(response.inspectedInstrument);
        setNotice({ message: `Loaded verified descriptor for ${response.inspectedInstrument.assetName}.` });
      } else {
        setInspectedInstrument(null);
        setNotice({ message: "No matching instrument descriptor was returned.", error: true });
      }
    } catch (error) {
      setNotice({
        message: error instanceof Error ? error.message : "Failed to inspect instrument.",
        error: true,
      });
    } finally {
      setPendingOp(undefined);
    }
  }

  async function handleIssueTokens(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    await runTransaction(
      "issue_tokens",
      {
        operation: "issue_tokens",
        params: {
          policyId: policyId.trim(),
          assetName: assetName.trim(),
          settingsNft: settingsNft.trim() || undefined,
          allocations: allocations.map((row) => ({
            recipientAddress: row.recipientAddress.trim(),
            amount: row.amount.trim(),
          })),
        },
      },
      { signerRole: "issuer" },
    );
  }

  async function handleUpdateEligibility(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    await runTransaction(
      "update_eligibility",
      {
        operation: "update_eligibility",
        params: {
          stage: eligibilityStage,
          policyId: policyId.trim(),
          settingsNft: settingsNft.trim() || undefined,
          proposalId: eligibilityStage === "apply" ? proposalId.trim() || undefined : undefined,
          changes: eligibilityChanges.map((row) => ({
            holderAddress: row.holderAddress.trim(),
            eligible: row.eligible,
          })),
          note: eligibilityNote.trim() || undefined,
        },
      },
      { signerRole: eligibilityStage === "propose" ? "proposer" : "applier" },
    );
  }

  async function handleTransferSettle(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    await runTransaction(
      "transfer_settle",
      {
        operation: "transfer_settle",
        params: {
          mode: transferMode,
          policyId: policyId.trim(),
          assetName: assetName.trim(),
          amount: transferAmount.trim(),
          fromAddress: fromAddress.trim() || undefined,
          toAddress: toAddress.trim(),
          ...(transferMode === "settle"
            ? {
                settlementAda: settlementAda.trim(),
                role: "buyer",
              }
            : {}),
        },
      },
      { signerRole: transferMode === "settle" ? "buyer" : "holder" },
    );
  }

  async function signSettlementDraft(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const draftId = settlementDraftId.trim();
    if (!/^[0-9a-f-]{36}$/.test(draftId)) return;
    await runTransaction("transfer_settle", {
      operation: "transfer_settle",
      params: { mode: "settle", policyId: "", assetName: "", amount: "", toAddress: "" },
    }, { signerRole: "seller", settlementDraftId: draftId });
  }

  const txSubmitDisabled = (op: Exclude<IssuerOperationId, "inspect_instrument">) =>
    !capabilities[op].enabled || !hasSigner || connectingWallet || pendingOp !== undefined;

  const inspectSubmitDisabled =
    !capabilities.inspect_instrument.enabled || pendingOp !== undefined;

  const supportedEligibilityModes = capabilities.update_eligibility.supportedModes;
  const supportedTransferModes = capabilities.transfer_settle.supportedModes;
  const intendedSupply = inspectedInstrument?.policyId === policyId.trim() ? inspectedInstrument.initialSupply : undefined;
  const allocated = allocations.reduce((sum, row) => /^[0-9]{1,19}$/.test(row.amount.trim())
    ? sum + BigInt(row.amount.trim()) : sum, 0n);
  const leftToAllocate = intendedSupply && /^[0-9]+$/.test(intendedSupply) ? BigInt(intendedSupply) - allocated : undefined;

  function renderOperationForm() {
    if (activeOp === "offering" || activeOp === "servicing") {
      const validPolicy = /^[0-9a-f]{56}$/i.test(policyId.trim());
      const panelProps = {
        instrument: { policyId: policyId.trim(), assetName, settingsNft: settingsNft || undefined },
        enabled: !txSubmitDisabled(activeOp) && validPolicy,
        busy: pendingOp !== undefined,
      };
      return (
        <section className="panel" aria-labelledby="module-operation-title">
          <h1 id="module-operation-title">{OPERATION_LABELS[activeOp]}</h1>
          <CapabilityNote capability={activeCapability} />
          {renderOwnedInstruments()}
          <label htmlFor="module-policy">Instrument policy ID</label>
          <input id="module-policy" className="hash" value={policyId} onChange={event => {
            setPolicyId(event.target.value);
            setAssetName("");
            setSettingsNft("");
          }} placeholder="56-character policy ID" maxLength={56} />
          {activeOp === "offering"
            ? <OfferingPanel {...panelProps} canQuote={activeCapability.enabled && validPolicy}
                run={(operation, params) => runTransaction(operation, { operation, params })}
                demoEnabled={activeCapability.enabled && Boolean(inventory?.instruments.some(item => item.policyId === policyId && item.isIssuer))}
                demoPaymentKeyHash={inventory?.paymentKeyHash} demoStakeKeyHash={inventory?.stakeKeyHash} demoSeed={inventory?.seed} />
            : <ServicingPanel key={policyId} {...panelProps}
                run={(operation, params) => runTransaction(operation, { operation, params })}
                demoEnabled={activeCapability.enabled && Boolean(inventory?.instruments.some(item => item.policyId === policyId && item.isIssuer))}
                demoWalletAddress={inventory?.address} />}
        </section>
      );
    }
    return (
      <>
        {activeOp === "create_issuer" && (
          <section className="panel" aria-labelledby="op-create-title">
            <h1 id="op-create-title">Create an instrument</h1>
            <p>
              Choose the initial supply and the rules that govern how the asset moves.
            </p>
            <CapabilityNote capability={activeCapability} />
            {activeCapability.enabled && (
              <p className="issuer-setup-disclosure">
                Approve each step in Eternl: register the rules, create the settings, then register the instrument. An extra wallet preparation step may be needed.
              </p>
            )}
            {pendingCreation && (
              <section className="issuer-setup-progress" aria-labelledby="setup-progress-title" role="status">
                <h2 id="setup-progress-title">Instrument setup in progress</h2>
                <p>
                  Next step is to {setupStepLabel(pendingCreation.next).toLowerCase()}. Wait for the previous transaction to confirm before continuing.
                </p>
                <strong>Submitted transaction hashes</strong>
                <ul>
                  {pendingCreation.txHashes.map((hash) => (
                    <li key={hash}><code>{hash}</code></li>
                  ))}
                </ul>
              </section>
            )}
            <form onSubmit={(event) => void handleCreateIssuer(event)}>
              {selectedNetwork === "preprod" && !pendingCreation && (
                <button type="button" className="copy" onClick={() => {
                  setCreateAssetName("Preprod Test Note");
                  setCreateTicker("HENT");
                  setCreateSupply("20");
                  setCreateEligibilityRequired(true);
                  setCreateTransferStart("");
                  setCreateTermsHash("60d2c3ecb0c2e08d46c326ff890036c8a530d7003730c3cc9b62a06524caa56c");
                }}>
                  Fill test values
                </button>
              )}
              <fieldset className="setup-inputs" disabled={Boolean(pendingCreation)}>
                <legend>Instrument details</legend>
              <div className="issuer-form-grid">
                <div>
                  <label htmlFor="create-asset-name">Asset name (1–32 UTF-8 bytes)</label>
                  <input
                    id="create-asset-name"
                    value={createAssetName}
                    onChange={(event) => setCreateAssetName(event.target.value)}
                    maxLength={32}
                    placeholder="Preprod Test Note"
                    required
                    autoComplete="off"
                  />
                </div>
                <div>
                  <label htmlFor="create-ticker">Ticker (optional)</label>
                  <input
                    id="create-ticker"
                    value={createTicker}
                    onChange={(event) => setCreateTicker(event.target.value)}
                    maxLength={12}
                    placeholder="HEN"
                    autoComplete="off"
                  />
                </div>
                <div>
                  <label htmlFor="create-supply">Initial supply (whole units)</label>
                  <input
                    id="create-supply"
                    value={createSupply}
                    onChange={(event) => setCreateSupply(event.target.value)}
                    pattern="[1-9][0-9]*"
                    inputMode="numeric"
                    required
                    autoComplete="off"
                  />
                </div>
              </div>

              <fieldset className="issuer-fieldset">
                <legend>Transfer rules</legend>
                <label className="issuer-checkbox">
                  <input
                    type="checkbox"
                    checked={createEligibilityRequired}
                    onChange={(event) => setCreateEligibilityRequired(event.target.checked)}
                  />
                  <span>Restrict transfers to approved holders</span>
                </label>
                <label htmlFor="create-transfer-start">Transfers open at (optional, UTC)</label>
                <input
                  id="create-transfer-start"
                  value={createTransferStart}
                  onChange={(event) => setCreateTransferStart(event.target.value)}
                  placeholder="2026-12-31T00:00:00Z"
                  autoComplete="off"
                />
              </fieldset>

              {["0.2.0", "0.3.0"].includes(createFactoryVersion) && (
                <fieldset className="issuer-fieldset">
                  <legend>Issuance fee</legend>
                  <label htmlFor="create-fee-address">Treasury payment address</label>
                  <input id="create-fee-address" value={(pendingCreation ? pendingCreation.params.issuanceFee?.address : DEFAULT_ISSUANCE_FEE.address) ?? ""} readOnly />
                  <label htmlFor="create-fee-amount">Fee in lovelace</label>
                  <input id="create-fee-amount" value={(pendingCreation ? pendingCreation.params.issuanceFee?.lovelace : DEFAULT_ISSUANCE_FEE.lovelace) ?? ""} readOnly />
                  <p>The issuance fee is paid at the initial mint.</p>
                </fieldset>
              )}
              {createFactoryVersion === "0.3.0" && (
                <fieldset className="issuer-fieldset">
                  <legend>Holder redemption</legend>
                  <label className="issuer-checkbox">
                    <input type="checkbox" checked={createRepayment} onChange={e => setCreateRepayment(e.target.checked)} />
                    <span>Repay principal at maturity</span>
                  </label>
                  {createRepayment && <>
                    <label htmlFor="create-maturity">Maturity date and time (UTC)</label>
                    <input id="create-maturity" value={createMaturity} onChange={e => setCreateMaturity(e.target.value)}
                      placeholder="2027-06-30T00:00:00Z" required />
                    <label htmlFor="create-payment-unit">Principal payment asset (policy ID plus asset name in hex)</label>
                    <input id="create-payment-unit" value={createPaymentUnit} onChange={e => setCreatePaymentUnit(e.target.value)}
                      pattern="[0-9a-fA-F]{56}([0-9a-fA-F]{2}){0,32}" required />
                    <label htmlFor="create-principal">Principal per token (smallest payment units)</label>
                    <input id="create-principal" value={createPrincipal} onChange={e => setCreatePrincipal(e.target.value)}
                      inputMode="numeric" pattern="[1-9][0-9]*" required />
                  </>}
                  <p>Fund the redemption state before minting. Maturity terms are fixed at registration.</p>
                </fieldset>
              )}

              <label htmlFor="create-initial-holders">Approved holder addresses (optional, one per line)</label>
              <textarea
                id="create-initial-holders"
                className="hash"
                rows={3}
                value={createInitialHolders}
                onChange={(event) => setCreateInitialHolders(event.target.value)}
                placeholder="Leave blank to approve the connected wallet"
              />

              <label htmlFor="create-terms-hash">
                Terms document Blake2b-256 hash {activeCapability.enabled ? "(required, exactly 64 hex chars)" : "(optional, 64 hex chars)"}
              </label>
              <input
                id="create-terms-hash"
                className="hash"
                value={createTermsHash}
                onChange={(event) => setCreateTermsHash(event.target.value)}
                pattern="[0-9a-fA-F]{64}"
                maxLength={64}
                placeholder="64-character hex digest"
                required={activeCapability.enabled}
                autoComplete="off"
                spellCheck={false}
              />

              <details className="advanced-options">
                <summary>Advanced settings</summary>
                <div className="issuer-form-grid">
                  <div>
                    <label htmlFor="create-factory">Factory version</label>
                    <select
                      id="create-factory"
                      value={createFactoryVersion}
                      onChange={(event) => setCreateFactoryVersion(event.target.value)}
                    >
                      <option value="">Standard fixed supply</option>
                      <option value="0.1.0">Standard fixed supply (0.1.0)</option>
                      <option value="0.2.0">Issuance fee (0.2.0)</option>
                      <option value="0.3.0">Holder redemption (0.3.0)</option>
                    </select>
                  </div>
                  <div>
                    <label htmlFor="create-apply-delay">Eligibility apply delay (seconds)</label>
                    <input id="create-apply-delay" value={createApplyDelay} onChange={e => setCreateApplyDelay(e.target.value)}
                      pattern="[0-9]{1,8}" inputMode="numeric" placeholder="0" />
                  </div>
                  <div>
                    <label htmlFor="create-issuance-addr">Issuance authority address (optional)</label>
                    <input
                      id="create-issuance-addr"
                      className="hash"
                      value={createIssuanceAddr}
                      onChange={(event) => setCreateIssuanceAddr(event.target.value)}
                      placeholder="Defaults to connected signing wallet"
                      autoComplete="off"
                    />
                  </div>
                  <div>
                    <label htmlFor="create-proposer-addr">Settings proposer address (optional)</label>
                    <input
                      id="create-proposer-addr"
                      className="hash"
                      value={createProposerAddr}
                      onChange={(event) => setCreateProposerAddr(event.target.value)}
                      placeholder="Defaults to issuer"
                      autoComplete="off"
                    />
                  </div>
                  <div>
                    <label htmlFor="create-applier-addr">Settings applier address (connected issuer)</label>
                    <input
                      id="create-applier-addr"
                      className="hash"
                      value={createApplierAddr}
                      onChange={(event) => setCreateApplierAddr(event.target.value)}
                      placeholder="Defaults to issuer"
                      autoComplete="off"
                    />
                  </div>
                  <div>
                    <label htmlFor="create-terms-uri">Disclosure terms URI (optional)</label>
                    <input
                      id="create-terms-uri"
                      value={createTermsUri}
                      onChange={(event) => setCreateTermsUri(event.target.value)}
                      placeholder="https://issuer.example/terms.pdf"
                      autoComplete="off"
                    />
                  </div>
                </div>

              </details>
              </fieldset>

              <button type="submit" disabled={txSubmitDisabled("create_issuer")}>
                {pendingOp === "create_issuer"
                  ? "Submitting setup step…"
                  : pendingCreation
                    ? `Continue: ${setupStepLabel(pendingCreation.next)}`
                    : "Launch setup"}
              </button>
            </form>
          </section>
        )}

        {activeOp === "inspect_instrument" && (
          <section className="panel" aria-labelledby="op-inspect-title">
            <h1 id="op-inspect-title">Find an instrument</h1>
            {renderOwnedInstruments()}
            <p>
              Look up a registered instrument to see which rules are active and who can hold it.
            </p>
            <CapabilityNote capability={activeCapability} />

            {config?.knownInstruments && config.knownInstruments.length > 0 && (
              <div className="issuer-known">
                <span>Available instruments</span>
                <div className="issuer-known-buttons">
                  {config.knownInstruments.map((item) => (
                    <button
                      key={`${item.policyId}-${item.assetName}`}
                      type="button"
                      className="copy"
                      onClick={() => {
                        setInspectPolicyId(item.policyId);
                        setInspectAssetName(item.assetName);
                        setInspectSettingsNft(item.settingsNft ?? "");
                        setInspectedInstrument(item);
                      }}
                    >
                      {item.ticker ? `${item.ticker} (${item.assetName})` : item.assetName}
                    </button>
                  ))}
                </div>
              </div>
            )}

            <form onSubmit={(event) => void handleInspectInstrument(event)}>
              <div className="issuer-form-grid">
                <div>
                  <label htmlFor="inspect-policy">Policy ID (56 hex chars)</label>
                  <input
                    id="inspect-policy"
                    className="hash"
                    value={inspectPolicyId}
                    onChange={(event) => setInspectPolicyId(event.target.value)}
                    placeholder="56-character policy ID"
                    maxLength={56}
                    autoComplete="off"
                    spellCheck={false}
                  />
                </div>
                <div>
                  <label htmlFor="inspect-asset">Asset name</label>
                  <input
                    id="inspect-asset"
                    value={inspectAssetName}
                    onChange={(event) => setInspectAssetName(event.target.value)}
                    maxLength={32}
                    placeholder="Preprod Test Note"
                    autoComplete="off"
                  />
                </div>
                <div>
                  <label htmlFor="inspect-settings">Settings NFT unit (optional)</label>
                  <input
                    id="inspect-settings"
                    className="hash"
                    value={inspectSettingsNft}
                    onChange={(event) => setInspectSettingsNft(event.target.value)}
                    placeholder="policyId.assetName"
                    autoComplete="off"
                  />
                </div>
                <div>
                  <label htmlFor="inspect-id">Instrument ID (optional)</label>
                  <input
                    id="inspect-id"
                    value={inspectInstrumentId}
                    onChange={(event) => setInspectInstrumentId(event.target.value)}
                    placeholder="Directory descriptor id"
                    autoComplete="off"
                  />
                </div>
              </div>
              <button type="submit" disabled={inspectSubmitDisabled}>
                {pendingOp === "inspect_instrument" ? "Inspecting…" : "Inspect instrument"}
              </button>
            </form>

            {inspectedInstrument && (
              <InstrumentView instrument={inspectedInstrument} onUseInstrument={applyInstrumentToForms} />
            )}
          </section>
        )}

        {activeOp === "issue_tokens" && (
          <section className="panel" aria-labelledby="op-issue-title">
            <h1 id="op-issue-title">Mint initial supply</h1>
            <p>
              Allocate the instrument’s initial supply to approved recipients. Initial issuance happens once.
            </p>
            <CapabilityNote capability={activeCapability} />
            <form onSubmit={(event) => void handleIssueTokens(event)}>
              <div className="issuer-form-grid">
                <div>
                  <label htmlFor="issue-policy">Policy ID</label>
                  <input
                    id="issue-policy"
                    className="hash"
                    value={policyId}
                    onChange={(event) => setPolicyId(event.target.value)}
                    pattern="[0-9a-fA-F]{56}"
                    maxLength={56}
                    placeholder="56-character hex policy ID"
                    required
                    autoComplete="off"
                    spellCheck={false}
                  />
                </div>
                <div>
                  <label htmlFor="issue-asset">Asset name</label>
                  <input
                    id="issue-asset"
                    value={assetName}
                    onChange={(event) => setAssetName(event.target.value)}
                    maxLength={32}
                    required
                    autoComplete="off"
                  />
                </div>
              </div>

              <label htmlFor="issue-settings">Settings NFT unit (optional)</label>
              <input
                id="issue-settings"
                className="hash"
                value={settingsNft}
                onChange={(event) => setSettingsNft(event.target.value)}
                placeholder="Optional explicit Settings NFT unit"
                autoComplete="off"
              />

              <fieldset className="issuer-fieldset">
                <legend>Recipient allocations</legend>
                {leftToAllocate !== undefined && <p role="status">
                  Allocated {allocated.toString()} of {intendedSupply} units. {leftToAllocate < 0n
                    ? `Reduce allocations by ${(-leftToAllocate).toString()} units.`
                    : `${leftToAllocate.toString()} units left to allocate.`}
                </p>}
                {allocations.map((row, index) => (
                  <div key={index} className="issuer-row">
                    <input
                      className="hash"
                      aria-label={`Recipient address ${index + 1}`}
                      value={row.recipientAddress}
                      onChange={(event) =>
                        setAllocations((prev) =>
                          prev.map((item, idx) => (idx === index ? { ...item, recipientAddress: event.target.value } : item)),
                        )
                      }
                      placeholder="addr_test1..."
                      required
                      autoComplete="off"
                    />
                    <input
                      aria-label={`Token amount ${index + 1}`}
                      value={row.amount}
                      onChange={(event) =>
                        setAllocations((prev) =>
                          prev.map((item, idx) => (idx === index ? { ...item, amount: event.target.value } : item)),
                        )
                      }
                      pattern="[1-9][0-9]*"
                      inputMode="numeric"
                      placeholder="Amount"
                      required
                      autoComplete="off"
                    />
                    <button
                      type="button"
                      className="copy"
                      disabled={allocations.length <= 1}
                      onClick={() => setAllocations((prev) => prev.filter((_, idx) => idx !== index))}
                    >
                      Remove
                    </button>
                  </div>
                ))}
                <button
                  type="button"
                  className="copy"
                  onClick={() => setAllocations((prev) => [...prev, { recipientAddress: "", amount: "" }])}
                >
                  Add allocation
                </button>
              </fieldset>

              <button type="submit" disabled={txSubmitDisabled("issue_tokens") || (leftToAllocate !== undefined && leftToAllocate !== 0n)}>
                {pendingOp === "issue_tokens" ? "Building & signing…" : "Issue tokens"}
              </button>
            </form>
          </section>
        )}

        {activeOp === "update_eligibility" && (
          <section className="panel" aria-labelledby="op-eligibility-title">
            <h1 id="op-eligibility-title">Holder eligibility</h1>
            <p>
              Propose changes to the approved holder list. An authorized signer can apply a proposal after its waiting period.
            </p>
            <CapabilityNote capability={activeCapability} />
            <form onSubmit={(event) => void handleUpdateEligibility(event)}>
              <div className="issuer-mode-switch" role="group" aria-label="Eligibility update stage">
                {(["propose", "apply"] as const).map((stage) => {
                  const stageAllowed = !supportedEligibilityModes || supportedEligibilityModes.includes(stage);
                  return (
                    <button
                      key={stage}
                      type="button"
                      className="copy"
                      aria-pressed={eligibilityStage === stage}
                      disabled={!stageAllowed}
                      onClick={() => setEligibilityStage(stage)}
                    >
                      {stage === "propose" ? "Propose update" : "Apply proposal"}
                    </button>
                  );
                })}
              </div>

              <div className="issuer-form-grid">
                <div>
                  <label htmlFor="elig-policy">Policy ID</label>
                  <input
                    id="elig-policy"
                    className="hash"
                    value={policyId}
                    onChange={(event) => setPolicyId(event.target.value)}
                    pattern="[0-9a-fA-F]{56}"
                    maxLength={56}
                    placeholder="56-character hex policy ID"
                    required
                    autoComplete="off"
                    spellCheck={false}
                  />
                </div>
                <div>
                  <label htmlFor="elig-settings">Settings NFT unit (optional)</label>
                  <input
                    id="elig-settings"
                    className="hash"
                    value={settingsNft}
                    onChange={(event) => setSettingsNft(event.target.value)}
                    placeholder="policyId.assetName"
                    autoComplete="off"
                  />
                </div>
              </div>

              {eligibilityStage === "apply" && (
                <>
                  <label htmlFor="elig-proposal-id">Proposal ID</label>
                  <input
                    id="elig-proposal-id"
                    className="hash"
                    value={proposalId}
                    onChange={(event) => setProposalId(event.target.value)}
                    placeholder="Settings proposal reference"
                    required
                    autoComplete="off"
                  />
                </>
              )}

              <fieldset className="issuer-fieldset">
                <legend>Holder eligibility changes</legend>
                {eligibilityChanges.map((row, index) => (
                  <div key={index} className="issuer-row">
                    <input
                      className="hash"
                      aria-label={`Holder address ${index + 1}`}
                      value={row.holderAddress}
                      onChange={(event) =>
                        setEligibilityChanges((prev) =>
                          prev.map((item, idx) => (idx === index ? { ...item, holderAddress: event.target.value } : item)),
                        )
                      }
                      placeholder="addr_test1..."
                      required
                      autoComplete="off"
                    />
                    <select
                      aria-label={`Eligibility action ${index + 1}`}
                      value={row.eligible ? "allow" : "revoke"}
                      onChange={(event) =>
                        setEligibilityChanges((prev) =>
                          prev.map((item, idx) =>
                            idx === index ? { ...item, eligible: event.target.value === "allow" } : item,
                          ),
                        )
                      }
                    >
                      <option value="allow">Allow holder</option>
                      <option value="revoke">Revoke holder</option>
                    </select>
                    <button
                      type="button"
                      className="copy"
                      disabled={eligibilityChanges.length <= 1}
                      onClick={() => setEligibilityChanges((prev) => prev.filter((_, idx) => idx !== index))}
                    >
                      Remove
                    </button>
                  </div>
                ))}
                <button
                  type="button"
                  className="copy"
                  onClick={() => setEligibilityChanges((prev) => [...prev, { holderAddress: "", eligible: true }])}
                >
                  Add holder change
                </button>
              </fieldset>

              <label htmlFor="elig-note">Operator note (optional)</label>
              <input
                id="elig-note"
                value={eligibilityNote}
                onChange={(event) => setEligibilityNote(event.target.value)}
                placeholder="Reason or compliance batch reference"
                autoComplete="off"
              />

              <button type="submit" disabled={txSubmitDisabled("update_eligibility")}>
                {pendingOp === "update_eligibility"
                  ? "Building & signing…"
                  : eligibilityStage === "propose"
                    ? "Propose eligibility update"
                    : "Apply eligibility proposal"}
              </button>
            </form>
          </section>
        )}

        {activeOp === "transfer_settle" && (
          <section className="panel" aria-labelledby="op-transfer-title">
            <h1 id="op-transfer-title">Transfer assets</h1>
            <p>
              Move assets from the connected holder to an approved recipient. The instrument’s rules are checked on-chain.
            </p>
            <CapabilityNote capability={activeCapability} />
            <form onSubmit={(event) => void handleTransferSettle(event)}>
              <div className="issuer-mode-switch" role="group" aria-label="Transfer or settle mode">
                {(["transfer", "settle"] as const).map((mode) => {
                  const modeAllowed = !supportedTransferModes || supportedTransferModes.includes(mode);
                  return (
                    <button
                      key={mode}
                      type="button"
                      className="copy"
                      aria-pressed={transferMode === mode}
                      disabled={!modeAllowed}
                      onClick={() => setTransferMode(mode)}
                    >
                      {mode === "transfer" ? "Holder transfer" : "Settle a sale"}
                    </button>
                  );
                })}
              </div>

              <div className="issuer-form-grid">
                <div>
                  <label htmlFor="tx-policy">Policy ID</label>
                  <input
                    id="tx-policy"
                    className="hash"
                    value={policyId}
                    onChange={(event) => setPolicyId(event.target.value)}
                    pattern="[0-9a-fA-F]{56}"
                    maxLength={56}
                    placeholder="56-character hex policy ID"
                    required
                    autoComplete="off"
                    spellCheck={false}
                  />
                </div>
                <div>
                  <label htmlFor="tx-asset">Asset name</label>
                  <input
                    id="tx-asset"
                    value={assetName}
                    onChange={(event) => setAssetName(event.target.value)}
                    maxLength={32}
                    required
                    autoComplete="off"
                  />
                </div>
                <div>
                  <label htmlFor="tx-amount">Token quantity</label>
                  <input
                    id="tx-amount"
                    value={transferAmount}
                    onChange={(event) => setTransferAmount(event.target.value)}
                    pattern="[1-9][0-9]*"
                    inputMode="numeric"
                    required
                    autoComplete="off"
                  />
                </div>
                <div>
                  <label htmlFor="tx-to">{transferMode === "settle" ? "Buyer address (optional)" : "Recipient address"}</label>
                  <input
                    id="tx-to"
                    className="hash"
                    value={toAddress}
                    onChange={(event) => setToAddress(event.target.value)}
                    placeholder="addr_test1..."
                    required={transferMode === "transfer"}
                    autoComplete="off"
                  />
                </div>
              </div>

              <label htmlFor="tx-from">
                {transferMode === "settle" ? "Seller address" : "Sender address (optional)"}
              </label>
              <input
                id="tx-from"
                className="hash"
                value={fromAddress}
                onChange={(event) => setFromAddress(event.target.value)}
                placeholder={transferMode === "settle" ? "addr_test1?" : "Defaults to connected signing wallet"}
                required={transferMode === "settle"}
                autoComplete="off"
              />

              {transferMode === "settle" && (
                <fieldset className="issuer-fieldset">
                  <legend>Atomic settlement terms</legend>
                  <div className="issuer-form-grid">
                    <div>
                      <label htmlFor="settle-ada">Payment amount</label>
                      <div className="amount">
                        <input
                          id="settle-ada"
                          value={settlementAda}
                          onChange={(event) => setSettlementAda(event.target.value)}
                          pattern="\d{1,11}(\.\d{1,6})?"
                          inputMode="decimal"
                          required
                          autoComplete="off"
                          aria-describedby="settle-ada-unit"
                        />
                        <span id="settle-ada-unit">ADA</span>
                      </div>
                    </div>
                  </div>
                </fieldset>
              )}

              <button type="submit" disabled={txSubmitDisabled("transfer_settle")}>
                {pendingOp === "transfer_settle"
                  ? "Building & signing…"
                  : transferMode === "settle"
                    ? "Build and sign as buyer"
                    : "Transfer assets"}
              </button>
            </form>
            {transferMode === "settle" && supportedTransferModes?.includes("settle") && (
              <form onSubmit={(event) => void signSettlementDraft(event)}>
                <h2>Sign an existing settlement as seller</h2>
                <p>Get the draft ID from the buyer. Both wallets must use the same workspace server. Review the payout and token quantity in Eternl.</p>
                <label htmlFor="settle-draft">Settlement draft ID</label>
                <input id="settle-draft" value={settlementDraftId} onChange={e => setSettlementDraftId(e.target.value)}
                  pattern="[0-9a-f\-]{36}" required />
                <button type="submit" disabled={txSubmitDisabled("transfer_settle")}>Review and sign draft</button>
              </form>
            )}
          </section>
        )}
      </>
    );
  }

  return (
    <div className="workspace">
      <aside className="workspace-sidebar">
        <a className="workspace-brand" href="#">
          <span className="workspace-mark" aria-hidden="true"><i /><i /><i /></span>
          <strong>{TOOLKIT_NAME}</strong>
        </a>
        <nav className="workspace-nav" aria-label="Issuer workspace">
          {WORKSPACE_GROUPS.map(({ title, links }) => (
            <div className="nav-group" key={title}>
              {title && <h2>{title}</h2>}
              {links.map((item) => (
                <a key={item.view} href={`#${item.path}`} aria-current={view === item.view ? "page" : undefined}>
                  {item.label}
                </a>
              ))}
            </div>
          ))}
        </nav>
        <div className="sidebar-footer">
          <a href={TOOLKIT_DOCS}>GitBook documentation</a><br />
          <a href="https://github.com/manoranjith-shankar/cardano-hackathon">
            Source code <span aria-hidden="true">↗</span>
          </a>
        </div>
      </aside>

      <div className="workspace-body">
        <header className="workspace-top">
          <div className="workspace-top-inner shell">
            <div className="workspace-wallet-controls">
              {selectedNetwork === "preprod" && (
                <button type="button" className="copy" disabled={txSubmitDisabled("mint_test_usdcx") || !eternl}
                  title={!capabilities.mint_test_usdcx.enabled ? capabilities.mint_test_usdcx.reason : !eternl ? "Connect Eternl to mint test USDCx" : undefined}
                  onClick={() => void runTransaction("mint_test_usdcx", { operation: "mint_test_usdcx", params: {} })}
                >
                  Mint USDCx
                </button>
              )}
              {eternl || (testWalletSelected && config?.serverWalletAvailable) ? (
                <details className="wallet-menu">
                  <summary>{eternl ? "Eternl connected" : "Test wallet connected"}</summary>
                  <div className="wallet-menu-content">
                    {eternl && eternlAddress && (
                      <p>Change address <code title={eternlAddress}>{shortenHex(eternlAddress, 10, 6)}</code></p>
                    )}
                    {eternl && selectedNetwork === "preprod" && <p>Confirm Preprod in Eternl before signing.</p>}
                    <button type="button" className="copy" disabled={pendingOp !== undefined} onClick={disconnect}>
                      Disconnect wallet
                    </button>
                  </div>
                </details>
              ) : (
                <button type="button" className="copy connect-wallet" disabled={connectingWallet || pendingOp !== undefined}
                  onClick={() => void connect()}
                >
                  {connectingWallet ? "Connecting…" : "Connect Eternl"}
                </button>
              )}
            </div>
            <div className="network-picker">
              <label htmlFor="workspace-network">Network</label>
              <select id="workspace-network" value={selectedNetwork} disabled={connectingWallet || pendingOp !== undefined}
                onChange={(event) => window.location.assign(`/${event.target.value}${window.location.hash}`)}
              >
                {selectedNetwork !== "local" && selectedNetwork !== "preprod" && (
                  <option value={selectedNetwork} disabled>{selectedNetwork || "Select a network"}</option>
                )}
                <option value="local">Local devnet</option>
                <option value="preprod">Cardano Preprod</option>
              </select>
            </div>
          </div>
        </header>

        <main className={isOperation ? "shell workspace-content operation-content" : "shell workspace-content"}>
          {notice && (
            <p className={notice.error ? "notice error" : "notice"} role="status">{notice.message}</p>
          )}
          {view === "overview" ? (
            <WorkspaceOverview canCreate={capabilities.create_issuer.enabled} canFind={capabilities.inspect_instrument.enabled}
              canIssue={capabilities.issue_tokens.enabled} />
          ) : view === "guide" ? (
            <WorkspaceGuide />
          ) : (
            <>
              {configError && (
                <p className="notice error" role="status">The workspace could not reach its transaction service.</p>
              )}
              {renderOperationForm()}

              <details className="panel activity">
                <summary>Developer details</summary>
                <dl className="connection-facts">
                  {config?.toolkitVersion && <div><dt>Toolkit version</dt><dd>{config.toolkitVersion}</dd></div>}
                  {config?.height !== undefined && <div><dt>Block height</dt><dd>{config.height}</dd></div>}
                  <div><dt>Operation status</dt><dd>{activeCapability.status ?? "Unknown"}</dd></div>
                </dl>
                {configError && <p>{configError}</p>}
                {!activeCapability.enabled && activeCapability.reason && <p>{activeCapability.reason}</p>}
                {activeOp !== "offering" && activeOp !== "servicing" && <pre className="issuer-payload">
                  <code>{JSON.stringify(currentBuildPreview(), null, 2)}</code>
                </pre>}
                <div className="developer-actions">
                  <button type="button" className="copy" disabled={loadingConfig || pendingOp !== undefined}
                    onClick={() => void refreshConfig()}
                  >
                    {loadingConfig ? "Refreshing…" : "Refresh status"}
                  </button>
                  {config?.serverWalletAvailable && !testWalletSelected && (
                    <button type="button" className="copy" disabled={connectingWallet || pendingOp !== undefined}
                      onClick={() => {
                        disconnect();
                        setTestWalletSelected(true);
                        setNotice(undefined);
                      }}
                    >
                      Use server test wallet
                    </button>
                  )}
                </div>
              </details>
            </>
          )}
          {activities.length > 0 && (
            <section className="panel activity" aria-labelledby="issuer-activity-title">
              <h2 id="issuer-activity-title">Transactions and drafts</h2>
              <ol id="transactions" aria-live="polite">
                {activities.map((entry) => <IssuerReceipt key={entry.id} entry={entry} preprod={selectedNetwork === "preprod"} />)}
              </ol>
            </section>
          )}
        </main>
      </div>
    </div>
  );
}
