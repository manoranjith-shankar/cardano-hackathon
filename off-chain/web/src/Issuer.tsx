import { useCallback, useEffect, useMemo, useState, type FormEvent } from "react";
import type { Cip30WalletApi } from "@meshsdk/core";
import { connectEternl, walletErrorCode, walletErrorMessage } from "./eternl";
import { buildConfigUrl, executeIssuerTx, fetchIssuerConfig, type ExecutionStage } from "./issuerClient";
import {
  normalizeCapabilities,
  OPERATION_LABELS,
  type EligibilityChange,
  type EligibilityStage,
  type InstrumentDescriptor,
  type IssuerBuildRequest,
  type IssuerConfigResponse,
  type IssuerOperationId,
  type OperationCapability,
  type SettlementRole,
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

const OPERATIONS: IssuerOperationId[] = [
  "create_issuer",
  "inspect_instrument",
  "issue_tokens",
  "update_eligibility",
  "transfer_settle",
];

const STAGE_MESSAGES: Record<ExecutionStage, string> = {
  reading_wallet: "Reading public UTxOs and collateral from Eternl…",
  building: "Building unsigned CIP-113 transaction via /api/issuer/build…",
  signing: "Review and approve the transaction signature in Eternl…",
  submitting: "Submitting signed transaction via /api/issuer/submit…",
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

function IssuerReceipt({ entry }: { entry: IssuerActivityEntry }) {
  const [height, setHeight] = useState<number>();
  const [waiting, setWaiting] = useState(true);
  const [copyLabel, setCopyLabel] = useState("Copy");

  useEffect(() => {
    if (entry.status !== "submitted" || !entry.txHash) return;
    const controller = new AbortController();
    let timer: number;
    let attempts = 0;
    async function check() {
      try {
        const response = await fetch(`/api/tx/${entry.txHash}`, { signal: controller.signal });
        if (response.ok) {
          const { blockHeight } = (await response.json()) as { blockHeight: number | null };
          if (blockHeight !== null) {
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
          <span className={height === undefined ? "receipt-state" : "receipt-state confirmed"}>
            {height === undefined
              ? waiting
                ? "Submitted · waiting for block"
                : "Submitted · confirmation pending"
              : `Confirmed · Block ${height}`}
          </span>
        )}
        <code>{entry.txHash ? `tx: ${entry.txHash}` : `draft: ${entry.draftId}`}</code>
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
      <strong>Planned operation disabled.</strong>{" "}
      {capability.reason ?? "This operation stays disabled until /api/issuer/config reports it as enabled."}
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
        <section className="lab-box">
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

        <section className="lab-box">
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
  const [activeOp, setActiveOp] = useState<IssuerOperationId>("create_issuer");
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

  // Shared active instrument identifiers
  const [policyId, setPolicyId] = useState("");
  const [assetName, setAssetName] = useState("AcmeBond2026");
  const [settingsNft, setSettingsNft] = useState("");

  // 1. Create issuer state
  const [createAssetName, setCreateAssetName] = useState("AcmeBond2026");
  const [createTicker, setCreateTicker] = useState("ACME");
  const [createSupply, setCreateSupply] = useState("1000000");
  const [createFactoryVersion, setCreateFactoryVersion] = useState("");
  const [createEligibilityRequired, setCreateEligibilityRequired] = useState(true);
  const [createTransferStart, setCreateTransferStart] = useState("");
  const [createIssuanceAddr, setCreateIssuanceAddr] = useState("");
  const [createProposerAddr, setCreateProposerAddr] = useState("");
  const [createApplierAddr, setCreateApplierAddr] = useState("");
  const [createTermsUri, setCreateTermsUri] = useState("");
  const [createTermsHash, setCreateTermsHash] = useState("");
  const [createInitialHolders, setCreateInitialHolders] = useState("");

  // 2. Inspect instrument state
  const [inspectPolicyId, setInspectPolicyId] = useState("");
  const [inspectAssetName, setInspectAssetName] = useState("");
  const [inspectSettingsNft, setInspectSettingsNft] = useState("");
  const [inspectInstrumentId, setInspectInstrumentId] = useState("");
  const [inspectedInstrument, setInspectedInstrument] = useState<InstrumentDescriptor | null>(null);

  // 3. Issue tokens state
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
  const [settlementRole, setSettlementRole] = useState<SettlementRole>("seller");
  const [sellerAddress, setSellerAddress] = useState("");
  const [buyerAddress, setBuyerAddress] = useState("");
  const [quoteRef, setQuoteRef] = useState("");
  const [additionalWitnessesText, setAdditionalWitnessesText] = useState("");

  useEffect(() => {
    document.title = "CIP-113 Issuer Toolkit · Cardano";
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

  const networkLabel =
    config?.network === "preprod"
      ? "Cardano Preprod"
      : config?.network === "local"
        ? "Local Yaci devnet"
        : config?.network ?? (loadingConfig ? "Checking /api/issuer/config" : "API unavailable");
  const apiConnected = Boolean(config) && !configError;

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
    setPolicyId(instrument.policyId);
    setAssetName(instrument.assetName);
    setSettingsNft(instrument.settingsNft ?? "");
    setInspectPolicyId(instrument.policyId);
    setInspectAssetName(instrument.assetName);
    setInspectSettingsNft(instrument.settingsNft ?? "");
    setNotice({
      message: `Loaded instrument ${instrument.ticker ?? instrument.assetName} (${shortenHex(instrument.policyId, 8, 6)}) into transaction forms.`,
    });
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
        params: {
          assetName: createAssetName.trim(),
          ticker: createTicker.trim() || undefined,
          initialSupply: createSupply.trim(),
          factoryVersion: createFactoryVersion.trim() || undefined,
          modules: {
            eligibilityRequired: createEligibilityRequired,
            transferStartTime: createTransferStart.trim() || undefined,
          },
          roles: {
            issuanceAddress: createIssuanceAddr.trim() || undefined,
            proposerAddress: createProposerAddr.trim() || undefined,
            applierAddress: createApplierAddr.trim() || undefined,
          },
          termsUri: createTermsUri.trim() || undefined,
          termsHash: createTermsHash.trim() || undefined,
          initialEligibleHolders: parseList(createInitialHolders),
        },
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
                role: settlementRole,
                sellerAddress: sellerAddress.trim() || undefined,
                buyerAddress: buyerAddress.trim() || undefined,
                quoteRef: quoteRef.trim() || undefined,
              }
            : {}),
        },
      };
    }

    return {
      build: { method: "POST", url: "/api/issuer/build", body },
      submit: {
        method: "POST",
        url: "/api/issuer/submit",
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
    options?: { signerRole?: string; additionalWitnesses?: string[] },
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
        onStage: (stage) => setNotice({ message: STAGE_MESSAGES[stage] }),
      });

      const status = submit.status ?? (submit.txHash ? "submitted" : "awaiting_counterparty");
      const entry: IssuerActivityEntry = {
        id: `${Date.now()}-${submit.txHash ?? submit.draftId ?? build.draftId}`,
        operation,
        status,
        txHash: submit.txHash,
        draftId: submit.draftId ?? build.draftId,
        missingSigners: submit.missingSigners,
        message: submit.message ?? build.summary?.description,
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
          message: submit.message ?? `${OPERATION_LABELS[operation]} submitted (${shortenHex(submit.txHash ?? entry.draftId)}).`,
        });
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
    await runTransaction(
      "create_issuer",
      {
        operation: "create_issuer",
        params: {
          assetName: createAssetName.trim(),
          ticker: createTicker.trim() || undefined,
          initialSupply: createSupply.trim(),
          factoryVersion: createFactoryVersion.trim() || undefined,
          modules: {
            eligibilityRequired: createEligibilityRequired,
            transferStartTime: createTransferStart.trim() || undefined,
          },
          roles: {
            issuanceAddress: createIssuanceAddr.trim() || undefined,
            proposerAddress: createProposerAddr.trim() || undefined,
            applierAddress: createApplierAddr.trim() || undefined,
          },
          termsUri: createTermsUri.trim() || undefined,
          termsHash: createTermsHash.trim() || undefined,
          initialEligibleHolders: parseList(createInitialHolders),
        },
      },
      { signerRole: "issuer" },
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
                role: settlementRole,
                sellerAddress: sellerAddress.trim() || undefined,
                buyerAddress: buyerAddress.trim() || undefined,
                quoteRef: quoteRef.trim() || undefined,
              }
            : {}),
        },
      },
      {
        signerRole: transferMode === "settle" ? settlementRole : "holder",
        additionalWitnesses: transferMode === "settle" ? parseList(additionalWitnessesText) : undefined,
      },
    );
  }

  const txSubmitDisabled = (op: Exclude<IssuerOperationId, "inspect_instrument">) =>
    !capabilities[op].enabled || !hasSigner || connectingWallet || pendingOp !== undefined;

  const inspectSubmitDisabled =
    !capabilities.inspect_instrument.enabled || pendingOp !== undefined;

  const supportedEligibilityModes = capabilities.update_eligibility.supportedModes;
  const supportedTransferModes = capabilities.transfer_settle.supportedModes;

  return (
    <>
      <header className="top">
        <div className="shell top-inner">
          <span className="product">Cardano Hackathon</span>
          <nav className="top-nav" aria-label="Main navigation">
            <a href="/">Gift Card Playground</a>
            <a href="/learn">Learn</a>
            <a href="/issuer" aria-current="page">Issuer Toolkit</a>
          </nav>
          <span className={apiConnected ? "connection online" : "connection"} role="status">
            <span aria-hidden="true" />
            {networkLabel}
            {typeof config?.height === "number" ? ` · Block ${config.height}` : ""}
          </span>
        </div>
      </header>

      <main className="shell">
        <header className="intro">
          <h1>CIP-113 Issuer Toolkit</h1>
          <p>
            Reference application for programmable Cardano instruments: deploy an issuer instance,
            inspect verified descriptors, issue supply, govern eligibility via Settings, and transfer or settle compliant trades.
          </p>
        </header>

        {configError && (
          <p className="notice error" role="status">
            <strong>Issuer API unavailable:</strong> {configError} Planned operations stay disabled until{" "}
            <code>/api/issuer/config</code> reports active capabilities.
          </p>
        )}
        {notice && (
          <p className={notice.error ? "notice error" : "notice"} role="status">
            {notice.message}
          </p>
        )}

        <section className="panel signing-wallet" aria-labelledby="issuer-wallet-title">
          <div>
            <h2 id="issuer-wallet-title">Signing wallet (CIP-30)</h2>
            <p role="status">
              {eternl
                ? `Eternl connected${eternlAddress ? ` · ${shortenHex(eternlAddress, 14, 10)}` : ""}`
                : testWalletSelected && config?.serverWalletAvailable
                  ? "Server test wallet selected"
                  : "Connect Eternl on testnet / Preprod to sign built issuer transactions."}
            </p>
          </div>
          <div className="signing-actions">
            {eternl ? (
              <button type="button" className="copy" disabled={pendingOp !== undefined} onClick={disconnect}>
                Disconnect Eternl
              </button>
            ) : (
              <button type="button" disabled={connectingWallet || pendingOp !== undefined} onClick={() => void connect()}>
                {connectingWallet ? "Connecting…" : "Connect Eternl"}
              </button>
            )}
            {config?.serverWalletAvailable && !testWalletSelected && (
              <button
                type="button"
                className="copy"
                disabled={connectingWallet || pendingOp !== undefined}
                onClick={() => {
                  disconnect();
                  setTestWalletSelected(true);
                  setNotice(undefined);
                }}
              >
                Use server test wallet
              </button>
            )}
            <button
              type="button"
              className="copy"
              disabled={loadingConfig || pendingOp !== undefined}
              onClick={() => void refreshConfig()}
            >
              {loadingConfig ? "Refreshing…" : "Refresh capabilities"}
            </button>
          </div>
        </section>

        <section className="panel issuer-capabilities" aria-labelledby="capabilities-title">
          <div className="issuer-cap-header">
            <div>
              <h2 id="capabilities-title">API capabilities</h2>
              <p>
                {config?.coreDeployment
                  ? `Factory ${config.coreDeployment.factoryVersion ?? "v1"} · Network ${config.coreDeployment.network}`
                  : "Operations reflect live capability flags from /api/issuer/config."}
              </p>
            </div>
            {config?.toolkitVersion && <span className="issuer-meta">Toolkit {config.toolkitVersion}</span>}
          </div>
          <ul className="issuer-cap-grid">
            {OPERATIONS.map((op) => {
              const cap = capabilities[op];
              return (
                <li key={op} className="issuer-cap-item">
                  <span>{OPERATION_LABELS[op]}</span>
                  <span className={`issuer-badge ${cap.enabled ? "is-ready" : "is-planned"}`}>
                    {cap.enabled ? "Enabled" : cap.status === "unavailable" ? "Unavailable" : "Planned · Disabled"}
                  </span>
                </li>
              );
            })}
          </ul>
        </section>

        <nav className="lesson-picker issuer-tabs" aria-label="Issuer toolkit operations">
          {OPERATIONS.map((op) => {
            const cap = capabilities[op];
            return (
              <button
                key={op}
                type="button"
                aria-pressed={activeOp === op}
                onClick={() => setActiveOp(op)}
              >
                {OPERATION_LABELS[op]}
                <span className="issuer-tab-tag">{cap.enabled ? "Ready" : "Planned"}</span>
              </button>
            );
          })}
        </nav>

        {activeOp === "create_issuer" && (
          <section className="panel" aria-labelledby="op-create-title">
            <h2 id="op-create-title">Create issuer & register instrument</h2>
            <p>
              Derives the Settings UTxO and parameterized CIP-113 scripts, then registers the asset policy in the selected deployment.
            </p>
            <CapabilityNote capability={activeCapability} />
            <form onSubmit={(event) => void handleCreateIssuer(event)}>
              <div className="issuer-form-grid">
                <div>
                  <label htmlFor="create-asset-name">Asset name (1–32 UTF-8 bytes)</label>
                  <input
                    id="create-asset-name"
                    value={createAssetName}
                    onChange={(event) => setCreateAssetName(event.target.value)}
                    maxLength={32}
                    required
                    autoComplete="off"
                  />
                </div>
                <div>
                  <label htmlFor="create-ticker">Ticker (optional display metadata)</label>
                  <input
                    id="create-ticker"
                    value={createTicker}
                    onChange={(event) => setCreateTicker(event.target.value)}
                    maxLength={12}
                    autoComplete="off"
                  />
                </div>
                <div>
                  <label htmlFor="create-supply">Initial supply (integer units)</label>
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
                <div>
                  <label htmlFor="create-factory">Factory version</label>
                  <input
                    id="create-factory"
                    value={createFactoryVersion}
                    onChange={(event) => setCreateFactoryVersion(event.target.value)}
                    placeholder={config?.coreDeployment?.factoryVersion ?? "v1"}
                    autoComplete="off"
                  />
                </div>
              </div>

              <fieldset className="issuer-fieldset">
                <legend>Module composition</legend>
                <label className="issuer-checkbox">
                  <input
                    type="checkbox"
                    checked={createEligibilityRequired}
                    onChange={(event) => setCreateEligibilityRequired(event.target.checked)}
                  />
                  <span>Require recipient and sender eligibility check via Settings</span>
                </label>
                <label htmlFor="create-transfer-start">Transfer start time (optional ISO-8601 UTC)</label>
                <input
                  id="create-transfer-start"
                  value={createTransferStart}
                  onChange={(event) => setCreateTransferStart(event.target.value)}
                  placeholder="2026-12-31T00:00:00Z"
                  autoComplete="off"
                />
              </fieldset>

              <div className="issuer-form-grid">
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
                  <label htmlFor="create-applier-addr">Settings applier address (optional)</label>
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

              <label htmlFor="create-terms-hash">Terms document Blake2b-256 hash (optional, 64 hex chars)</label>
              <input
                id="create-terms-hash"
                className="hash"
                value={createTermsHash}
                onChange={(event) => setCreateTermsHash(event.target.value)}
                pattern="^([0-9a-fA-F]{64})?$"
                maxLength={64}
                placeholder="64-character hex digest"
                autoComplete="off"
                spellCheck={false}
              />

              <label htmlFor="create-initial-holders">Initial eligible holder addresses (optional, one per line)</label>
              <textarea
                id="create-initial-holders"
                className="hash"
                rows={3}
                value={createInitialHolders}
                onChange={(event) => setCreateInitialHolders(event.target.value)}
                placeholder="addr_test1..."
              />

              <button type="submit" disabled={txSubmitDisabled("create_issuer")}>
                {pendingOp === "create_issuer" ? "Building & signing…" : "Create issuer & register"}
              </button>
            </form>
          </section>
        )}

        {activeOp === "inspect_instrument" && (
          <section className="panel" aria-labelledby="op-inspect-title">
            <h2 id="op-inspect-title">Inspect instrument descriptor</h2>
            <p>
              Queries <code>/api/issuer/config</code> with instrument identifiers to verify CIP-113 registry wiring, active modules, and current Settings state.
            </p>
            <CapabilityNote capability={activeCapability} />

            {config?.knownInstruments && config.knownInstruments.length > 0 && (
              <div className="issuer-known">
                <span>Known instruments from server:</span>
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
                    placeholder="AcmeBond2026"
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
            <h2 id="op-issue-title">Issue initial supply</h2>
            <p>
              Mints the instrument’s configured initial supply via its one-shot issuance policy into CIP-113 holding outputs for eligible recipients.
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

              <button type="submit" disabled={txSubmitDisabled("issue_tokens")}>
                {pendingOp === "issue_tokens" ? "Building & signing…" : "Issue tokens"}
              </button>
            </form>
          </section>
        )}

        {activeOp === "update_eligibility" && (
          <section className="panel" aria-labelledby="op-eligibility-title">
            <h2 id="op-eligibility-title">Eligibility updates (Settings)</h2>
            <p>
              Propose an eligibility update as the configured proposer role, or apply a matured proposal as the applier without changing token balances.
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
                      {stage === "propose" ? "1. Propose update" : "2. Apply proposal"}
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
            <h2 id="op-transfer-title">Transfer or settle</h2>
            <p>
              Execute a holder-authorized CIP-113 transfer or a two-party delivery-versus-payment settlement checked against the active Settings rules.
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
                      {mode === "transfer" ? "Holder transfer" : "Two-party settle"}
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
                  <label htmlFor="tx-to">{transferMode === "settle" ? "Buyer address" : "Recipient address"}</label>
                  <input
                    id="tx-to"
                    className="hash"
                    value={toAddress}
                    onChange={(event) => setToAddress(event.target.value)}
                    placeholder="addr_test1..."
                    required
                    autoComplete="off"
                  />
                </div>
              </div>

              <label htmlFor="tx-from">
                {transferMode === "settle" ? "Seller address (optional)" : "Sender address (optional)"}
              </label>
              <input
                id="tx-from"
                className="hash"
                value={fromAddress}
                onChange={(event) => setFromAddress(event.target.value)}
                placeholder="Defaults to connected signing wallet"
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
                    <div>
                      <label htmlFor="settle-role">Your signing role</label>
                      <select
                        id="settle-role"
                        value={settlementRole}
                        onChange={(event) => setSettlementRole(event.target.value as SettlementRole)}
                      >
                        <option value="seller">Seller (delivers tokens, receives ADA)</option>
                        <option value="buyer">Buyer (pays ADA, receives tokens)</option>
                      </select>
                    </div>
                    <div>
                      <label htmlFor="settle-seller">Explicit seller address (optional)</label>
                      <input
                        id="settle-seller"
                        className="hash"
                        value={sellerAddress}
                        onChange={(event) => setSellerAddress(event.target.value)}
                        placeholder="addr_test1..."
                        autoComplete="off"
                      />
                    </div>
                    <div>
                      <label htmlFor="settle-buyer">Explicit buyer address (optional)</label>
                      <input
                        id="settle-buyer"
                        className="hash"
                        value={buyerAddress}
                        onChange={(event) => setBuyerAddress(event.target.value)}
                        placeholder="addr_test1..."
                        autoComplete="off"
                      />
                    </div>
                  </div>
                  <label htmlFor="settle-quote">Quote reference (optional)</label>
                  <input
                    id="settle-quote"
                    value={quoteRef}
                    onChange={(event) => setQuoteRef(event.target.value)}
                    placeholder="Private quote ID"
                    autoComplete="off"
                  />
                  <label htmlFor="settle-witnesses">
                    Counterparty partial witness CBOR hex (optional, one per line)
                  </label>
                  <textarea
                    id="settle-witnesses"
                    className="hash"
                    rows={2}
                    value={additionalWitnessesText}
                    onChange={(event) => setAdditionalWitnessesText(event.target.value)}
                    placeholder="Optional CBOR witness set hex from counterparty"
                  />
                </fieldset>
              )}

              <button type="submit" disabled={txSubmitDisabled("transfer_settle")}>
                {pendingOp === "transfer_settle"
                  ? "Building & signing…"
                  : transferMode === "settle"
                    ? "Sign & submit settlement"
                    : "Transfer tokens"}
              </button>
            </form>
          </section>
        )}

        <section className="panel activity" aria-labelledby="issuer-activity-title">
          <h2 id="issuer-activity-title">Issuer transactions & drafts</h2>
          {activities.length === 0 ? (
            <p>Signed transactions and pending settlement drafts appear here once API capabilities are enabled.</p>
          ) : (
            <ol id="transactions" aria-live="polite">
              {activities.map((entry) => (
                <IssuerReceipt key={entry.id} entry={entry} />
              ))}
            </ol>
          )}
        </section>

        <details className="panel activity">
          <summary>JSON fetch transport contract (recommended payload shapes)</summary>
          <p>
            Transport uses <code>GET /api/issuer/config</code>, <code>POST /api/issuer/build</code>, and{" "}
            <code>POST /api/issuer/submit</code> with CIP-30 witness signing via Eternl.
          </p>
          <pre className="issuer-payload">
            <code>{JSON.stringify(currentBuildPreview(), null, 2)}</code>
          </pre>
        </details>

        <footer>
          On-chain enforcement uses CIP-113 scripts and authenticated Settings UTxOs; planned operations remain disabled until reported by the server.
        </footer>
      </main>
    </>
  );
}
