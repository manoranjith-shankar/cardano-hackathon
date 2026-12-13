import { useState, type FormEvent } from "react";
import { issuerApiPath } from "./issuerClient";

export interface ServicingPanelProps {
  instrument: { policyId: string; assetName: string; settingsNft?: string };
  enabled: boolean;
  busy: boolean;
  run: (operation: "servicing", params: Record<string, unknown>) => Promise<string | void>;
  demoEnabled?: boolean;
  demoWalletAddress?: string;
}

export type ServicingDomain = "checkpoint" | "distribution" | "vote" | "vesting" | "redemption";

export type ServicingActionId =
  | "checkpoint_attach"
  | "checkpoint_publish"
  | "distribution_fund"
  | "distribution_claim"
  | "distribution_reclaim"
  | "vote_open"
  | "vote_cast"
  | "vote_commit"
  | "vote_reveal"
  | "vote_close"
  | "vesting_attach"
  | "settings_apply"
  | "vesting_fund"
  | "vesting_release"
  | "vesting_revoke"
  | "redemption_fund"
  | "redemption_publish_ref"
  | "redemption_redeem"
  | "redemption_cancel";

export interface HolderWeightInput {
  holder: string;
  units: string;
}

export interface WithholdingInput {
  holder: string;
  basisPoints: string;
}

const DOMAIN_OPTIONS: { id: ServicingDomain; label: string; defaultAction: ServicingActionId }[] = [
  { id: "checkpoint", label: "Checkpoints", defaultAction: "checkpoint_attach" },
  { id: "distribution", label: "Distributions", defaultAction: "distribution_fund" },
  { id: "vote", label: "Voting", defaultAction: "vote_open" },
  { id: "vesting", label: "Vesting", defaultAction: "vesting_attach" },
  { id: "redemption", label: "Redemption", defaultAction: "redemption_fund" },
];

const ACTIONS_BY_DOMAIN: Record<ServicingDomain, { id: ServicingActionId; label: string }[]> = {
  checkpoint: [
    { id: "checkpoint_attach", label: "Attach authority" },
    { id: "checkpoint_publish", label: "Publish checkpoint" },
  ],
  distribution: [
    { id: "distribution_fund", label: "Fund distribution" },
    { id: "distribution_claim", label: "Claim share" },
    { id: "distribution_reclaim", label: "Reclaim expired" },
  ],
  vote: [
    { id: "vote_open", label: "Open poll" },
    { id: "vote_cast", label: "Cast vote" },
    { id: "vote_commit", label: "Commit sealed vote" },
    { id: "vote_reveal", label: "Reveal sealed vote" },
    { id: "vote_close", label: "Close poll" },
  ],
  vesting: [
    { id: "vesting_attach", label: "Attach grant" },
    { id: "settings_apply", label: "Apply Settings proposal" },
    { id: "vesting_fund", label: "Fund escrow" },
    { id: "vesting_release", label: "Release vested" },
    { id: "vesting_revoke", label: "Revoke grant" },
  ],
  redemption: [
    { id: "redemption_fund", label: "Fund reserve" },
    { id: "redemption_publish_ref", label: "Publish ref script" },
    { id: "redemption_redeem", label: "Redeem / burn" },
    { id: "redemption_cancel", label: "Cancel unissued" },
  ],
};

export function generateRandomSaltHex(): string {
  const bytes = new Uint8Array(32);
  crypto.getRandomValues(bytes);
  return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
}

export function parseLineList(raw: string): string[] {
  return raw
    .split(/[\n,]+/)
    .map((entry) => entry.trim())
    .filter((entry) => entry.length > 0);
}

function optional(value: string): string | undefined {
  const trimmed = value.trim();
  return trimmed ? trimmed : undefined;
}

export interface ServicingFormSnapshot {
  action: ServicingActionId;
  instrument: { policyId: string; assetName: string; settingsNft?: string };
  // Shared checkpoint identifiers
  authoritySeed: string;
  checkpointAdministrator: string;
  checkpointName: string;
  checkpointSeed: string;
  // Checkpoint attach / publish
  settingsAction: "auto" | "propose" | "apply";
  newTermsHash: string;
  newTransferStartTime: string;
  applyDelay: string;
  publishSeed: string;
  blockHash: string;
  explicitHolders: HolderWeightInput[];
  // Distribution
  distributionSeed: string;
  paymentUnit: string;
  gross: string;
  distributionDeadline: string;
  reclaimAddress: string;
  withholdingAddress: string;
  distributionExclusions: string;
  withholdingRules: WithholdingInput[];
  claimHolder: string;
  claimRecipient: string;
  // Vote
  voteSeed: string;
  proposalHash: string;
  choices: string;
  opensAt: string;
  voteDeadline: string;
  revealDeadline: string;
  voteHolder: string;
  voteChoice: string;
  voteSalt: string;
  voteDigest: string;
  // Vesting
  vestingSeed: string;
  vestingAdministrator: string;
  beneficiary: string;
  reserve: string;
  vestingAmount: string;
  startsAt: string;
  cliff: string;
  endsAt: string;
  revocable: boolean;
  addRecipientsToEligibility: boolean;
  vestingFromAddress: string;
  releaseQuantity: string;
  // Redemption
  redemptionQuantity: string;
  redemptionHolderAddress: string;
  redemptionRecipientAddress: string;
  redemptionIssuerAddress: string;
}

export function buildServicingParams(s: ServicingFormSnapshot): Record<string, unknown> {
  const base: Record<string, unknown> = {
    action: s.action,
    policyId: s.instrument.policyId.trim(),
    assetName: s.instrument.assetName.trim(),
    ...(optional(s.instrument.settingsNft ?? "") ? { settingsNft: s.instrument.settingsNft!.trim() } : {}),
  };

  const checkpointRef = {
    authoritySeed: s.authoritySeed.trim(),
    ...(optional(s.checkpointAdministrator) ? { administrator: s.checkpointAdministrator.trim() } : {}),
    ...(optional(s.checkpointName)
      ? { checkpointName: s.checkpointName.trim() }
      : optional(s.checkpointSeed)
        ? { checkpointSeed: s.checkpointSeed.trim() }
        : {}),
  };

  const distributionTerms: Record<string, unknown> = {
    ...(optional(s.distributionSeed) ? { distributionSeed: s.distributionSeed.trim() } : {}),
    paymentUnit: s.paymentUnit.trim() || "lovelace",
    gross: s.gross.trim(),
    deadline: s.distributionDeadline.trim(),
    reclaimAddress: s.reclaimAddress.trim(),
    withholdingAddress: s.withholdingAddress.trim(),
    exclusions: parseLineList(s.distributionExclusions),
    withholding: s.withholdingRules
      .filter((r) => r.holder.trim() && r.basisPoints.trim())
      .map((r) => ({ holder: r.holder.trim(), basisPoints: Number(r.basisPoints.trim()) })),
  };

  const voteTerms = {
    ...(optional(s.voteSeed) ? { voteSeed: s.voteSeed.trim() } : {}),
    proposalHash: s.proposalHash.trim(),
    choices: Number(s.choices.trim()),
    opensAt: s.opensAt.trim(),
    voteDeadline: s.voteDeadline.trim(),
    ...(optional(s.revealDeadline) ? { revealDeadline: s.revealDeadline.trim() } : {}),
  };

  const vestingTerms = {
    ...(optional(s.vestingSeed) ? { vestingSeed: s.vestingSeed.trim() } : {}),
    ...(optional(s.vestingAdministrator) ? { administrator: s.vestingAdministrator.trim() } : {}),
    beneficiary: s.beneficiary.trim(),
    reserve: s.reserve.trim(),
    amount: s.vestingAmount.trim(),
    startsAt: s.startsAt.trim(),
    cliff: s.cliff.trim(),
    endsAt: s.endsAt.trim(),
    revocable: s.revocable,
  };

  switch (s.action) {
    case "checkpoint_attach":
      return {
        ...base,
        ...(optional(s.authoritySeed) ? { authoritySeed: s.authoritySeed.trim() } : {}),
        ...(optional(s.checkpointAdministrator) ? { administrator: s.checkpointAdministrator.trim() } : {}),
        ...(s.settingsAction !== "auto" ? { settingsAction: s.settingsAction } : {}),
        ...(optional(s.newTermsHash) ? { newTermsHash: s.newTermsHash.trim() } : {}),
        ...(optional(s.newTransferStartTime) ? { newTransferStartTime: s.newTransferStartTime.trim() } : {}),
        ...(optional(s.applyDelay) ? { applyDelay: Number(s.applyDelay.trim()) } : {}),
      };
    case "checkpoint_publish":
      return {
        ...base,
        authoritySeed: s.authoritySeed.trim(),
        ...(optional(s.checkpointAdministrator) ? { administrator: s.checkpointAdministrator.trim() } : {}),
        ...(optional(s.publishSeed) ? { seed: s.publishSeed.trim() } : {}),
        blockHash: s.blockHash.trim(),
        holders: s.explicitHolders
          .filter((row) => row.holder.trim() && row.units.trim())
          .map((row) => ({ holder: row.holder.trim(), units: row.units.trim() })),
      };
    case "distribution_fund":
      return { ...base, ...checkpointRef, ...distributionTerms };
    case "distribution_claim":
      return {
        ...base,
        ...checkpointRef,
        ...distributionTerms,
        ...(optional(s.claimHolder) ? { holder: s.claimHolder.trim() } : {}),
        ...(optional(s.claimRecipient) ? { recipientAddress: s.claimRecipient.trim() } : {}),
      };
    case "distribution_reclaim":
      return { ...base, ...checkpointRef, ...distributionTerms };
    case "vote_open":
      return { ...base, ...checkpointRef, ...voteTerms };
    case "vote_cast":
      return {
        ...base,
        ...checkpointRef,
        ...voteTerms,
        ...(optional(s.voteHolder) ? { holder: s.voteHolder.trim() } : {}),
        choice: Number(s.voteChoice.trim()),
      };
    case "vote_commit":
      return {
        ...base,
        ...checkpointRef,
        ...voteTerms,
        ...(optional(s.voteHolder) ? { holder: s.voteHolder.trim() } : {}),
        ...(optional(s.voteDigest)
          ? { digest: s.voteDigest.trim() }
          : { choice: Number(s.voteChoice.trim()), salt: s.voteSalt.trim() }),
      };
    case "vote_reveal":
      return {
        ...base,
        ...checkpointRef,
        ...voteTerms,
        ...(optional(s.voteHolder) ? { holder: s.voteHolder.trim() } : {}),
        choice: Number(s.voteChoice.trim()),
        salt: s.voteSalt.trim(),
      };
    case "vote_close":
      return { ...base, ...checkpointRef, ...voteTerms };
    case "vesting_attach":
      return {
        ...base,
        ...vestingTerms,
        addRecipientsToEligibility: s.addRecipientsToEligibility,
        ...(s.settingsAction !== "auto" ? { settingsAction: s.settingsAction } : {}),
        ...(optional(s.applyDelay) ? { applyDelay: Number(s.applyDelay.trim()) } : {}),
      };
    case "settings_apply":
      return base;
    case "vesting_fund":
      return {
        ...base,
        ...vestingTerms,
        ...(optional(s.vestingFromAddress) ? { fromAddress: s.vestingFromAddress.trim() } : {}),
      };
    case "vesting_release":
      return {
        ...base,
        ...vestingTerms,
        quantity: s.releaseQuantity.trim(),
      };
    case "vesting_revoke":
      return { ...base, ...vestingTerms };
    case "redemption_fund":
      return {
        ...base,
        ...(optional(s.redemptionIssuerAddress) ? { issuerAddress: s.redemptionIssuerAddress.trim() } : {}),
      };
    case "redemption_publish_ref":
      return base;
    case "redemption_redeem":
      return {
        ...base,
        quantity: s.redemptionQuantity.trim(),
        ...(optional(s.redemptionHolderAddress) ? { holderAddress: s.redemptionHolderAddress.trim() } : {}),
        ...(optional(s.redemptionRecipientAddress) ? { recipientAddress: s.redemptionRecipientAddress.trim() } : {}),
      };
    case "redemption_cancel":
      return {
        ...base,
        ...(optional(s.redemptionIssuerAddress) ? { issuerAddress: s.redemptionIssuerAddress.trim() } : {}),
        ...(optional(s.redemptionRecipientAddress) ? { recipientAddress: s.redemptionRecipientAddress.trim() } : {}),
      };
  }
}

export default function ServicingPanel({ instrument, enabled, busy, run, demoEnabled, demoWalletAddress }: ServicingPanelProps) {
  const [domain, setDomain] = useState<ServicingDomain>("checkpoint");
  const [action, setAction] = useState<ServicingActionId>("checkpoint_attach");
  const [localError, setLocalError] = useState<string>();

  // Shared checkpoint state
  const [authoritySeed, setAuthoritySeed] = useState("");
  const [checkpointAdministrator, setCheckpointAdministrator] = useState("");
  const [checkpointName, setCheckpointName] = useState("");
  const [checkpointSeed, setCheckpointSeed] = useState("");

  // Checkpoint attach / publish state
  const [settingsAction, setSettingsAction] = useState<"auto" | "propose" | "apply">("auto");
  const [newTermsHash, setNewTermsHash] = useState("");
  const [newTransferStartTime, setNewTransferStartTime] = useState("");
  const [applyDelay, setApplyDelay] = useState("0");
  const [publishSeed, setPublishSeed] = useState("");
  const [blockHash, setBlockHash] = useState("");
  const [explicitHolders, setExplicitHolders] = useState<HolderWeightInput[]>([{ holder: "", units: "" }]);

  // Distribution state
  const [distributionSeed, setDistributionSeed] = useState("");
  const [paymentUnit, setPaymentUnit] = useState("lovelace");
  const [gross, setGross] = useState("");
  const [distributionDeadline, setDistributionDeadline] = useState("");
  const [reclaimAddress, setReclaimAddress] = useState("");
  const [withholdingAddress, setWithholdingAddress] = useState("");
  const [distributionExclusions, setDistributionExclusions] = useState("");
  const [withholdingRules, setWithholdingRules] = useState<WithholdingInput[]>([]);
  const [claimHolder, setClaimHolder] = useState("");
  const [claimRecipient, setClaimRecipient] = useState("");

  // Vote state
  const [voteSeed, setVoteSeed] = useState("");
  const [proposalHash, setProposalHash] = useState("");
  const [choices, setChoices] = useState("2");
  const [opensAt, setOpensAt] = useState("");
  const [voteDeadline, setVoteDeadline] = useState("");
  const [revealDeadline, setRevealDeadline] = useState("");
  const [voteHolder, setVoteHolder] = useState("");
  const [voteChoice, setVoteChoice] = useState("0");
  const [voteSalt, setVoteSalt] = useState("");
  const [voteDigest, setVoteDigest] = useState("");

  // Vesting state
  const [vestingSeed, setVestingSeed] = useState("");
  const [vestingAdministrator, setVestingAdministrator] = useState("");
  const [beneficiary, setBeneficiary] = useState("");
  const [reserve, setReserve] = useState("");
  const [vestingAmount, setVestingAmount] = useState("");
  const [startsAt, setStartsAt] = useState("");
  const [cliff, setCliff] = useState("");
  const [endsAt, setEndsAt] = useState("");
  const [revocable, setRevocable] = useState(true);
  const [addRecipientsToEligibility, setAddRecipientsToEligibility] = useState(true);
  const [vestingFromAddress, setVestingFromAddress] = useState("");
  const [releaseQuantity, setReleaseQuantity] = useState("");

  // Redemption state
  const [redemptionQuantity, setRedemptionQuantity] = useState("");
  const [redemptionHolderAddress, setRedemptionHolderAddress] = useState("");
  const [redemptionRecipientAddress, setRedemptionRecipientAddress] = useState("");
  const [redemptionIssuerAddress, setRedemptionIssuerAddress] = useState("");

  function selectDomain(nextDomain: ServicingDomain) {
    setDomain(nextDomain);
    const defaultAction = DOMAIN_OPTIONS.find((item) => item.id === nextDomain)?.defaultAction ?? "checkpoint_attach";
    setAction(defaultAction);
    setLocalError(undefined);
  }

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setLocalError(undefined);
    if (!instrument.policyId.trim()) {
      setLocalError("Load or enter an instrument Policy ID before running servicing actions.");
      return;
    }
    const params = buildServicingParams({
      action,
      instrument,
      authoritySeed,
      checkpointAdministrator,
      checkpointName,
      checkpointSeed,
      settingsAction,
      newTermsHash,
      newTransferStartTime,
      applyDelay,
      publishSeed,
      blockHash,
      explicitHolders,
      distributionSeed,
      paymentUnit,
      gross,
      distributionDeadline,
      reclaimAddress,
      withholdingAddress,
      distributionExclusions,
      withholdingRules,
      claimHolder,
      claimRecipient,
      voteSeed,
      proposalHash,
      choices,
      opensAt,
      voteDeadline,
      revealDeadline,
      voteHolder,
      voteChoice,
      voteSalt,
      voteDigest,
      vestingSeed,
      vestingAdministrator,
      beneficiary,
      reserve,
      vestingAmount,
      startsAt,
      cliff,
      endsAt,
      revocable,
      addRecipientsToEligibility,
      vestingFromAddress,
      releaseQuantity,
      redemptionQuantity,
      redemptionHolderAddress,
      redemptionRecipientAddress,
      redemptionIssuerAddress,
    });
    const receipt = await run("servicing", params);
    if (typeof receipt !== "string") return;
    if (action === "checkpoint_attach") {
      const identifiers = /authoritySeed=([a-f0-9]{64}#\d+), admin=([a-f0-9]{56})/i.exec(receipt);
      if (identifiers) {
        setAuthoritySeed(identifiers[1]);
        setCheckpointAdministrator(identifiers[2]);
      }
    }
    if (action === "checkpoint_publish") {
      const seed = /checkpointSeed=([a-f0-9]{64}#\d+)/i.exec(receipt)?.[1];
      if (seed) {
        setCheckpointSeed(seed);
        setCheckpointName("");
      }
    }
    if (action === "distribution_fund") {
      const seed = /distributionSeed=([a-f0-9]{64}#\d+)/i.exec(receipt)?.[1];
      if (seed) setDistributionSeed(seed);
    }
  }

  async function fillDemoValues() {
    if (!demoWalletAddress) return;
    setLocalError(undefined);
    if (action === "checkpoint_attach") {
      setCheckpointAdministrator(demoWalletAddress);
      setSettingsAction("auto");
      setApplyDelay("0");
    }
    setPaymentUnit("lovelace");
    setGross("10000000");
    setDistributionDeadline(new Date(Date.now() + 30 * 60_000).toISOString());
    setReclaimAddress(demoWalletAddress);
    setWithholdingAddress("");
    setDistributionExclusions("");
    setWithholdingRules([]);
    setDistributionSeed("");
    if (action === "checkpoint_publish" && !blockHash.trim()) {
      try {
        const response = await fetch(issuerApiPath("status"));
        if (!response.ok) throw Error();
        const status: { blockHash?: string } = await response.json();
        if (!status.blockHash || !/^[a-f0-9]{64}$/i.test(status.blockHash)) throw Error();
        const latestHash = status.blockHash;
        setBlockHash(current => current.trim() ? current : latestHash);
      } catch {
        setLocalError("Could not load the latest indexed block. Enter the confirmed Preprod block hash for your snapshot.");
      }
    }
    if (domain !== "checkpoint") {
      setDomain("distribution");
      setAction("distribution_fund");
    }
  }

  const submitDisabled = !enabled || busy || !instrument.policyId.trim();
  const needsCheckpointRef =
    domain === "distribution" || (domain === "vote");

  return (
    <div>
      <p>
        Run post-issuance checkpoints, distributions, weighted or commit–reveal votes, vesting grants, and tracked
        redemption on Preprod.
      </p>
      {demoEnabled && (
        <div>
          <button type="button" className="copy" disabled={busy || !demoWalletAddress} onClick={() => void fillDemoValues()}>Fill test values</button>
          <p>{domain === "checkpoint"
            ? "Fills checkpoint defaults. For publication, enter the holder balances at the selected confirmed block."
            : "Prefills a 10 ADA distribution with a 30-minute claim window. Publish a checkpoint with confirmed holder balances before funding."}</p>
        </div>
      )}

      {!instrument.policyId.trim() && (
        <p className="issuer-planned-note" role="status">
          Enter the instrument policy ID or select a registered instrument in Find.
        </p>
      )}
      {localError && (
        <p className="notice error" role="alert">
          {localError}
        </p>
      )}

      <div className="issuer-mode-switch" role="group" aria-label="Servicing domain">
        {DOMAIN_OPTIONS.map((item) => (
          <button
            key={item.id}
            type="button"
            className="copy"
            aria-pressed={domain === item.id}
            onClick={() => selectDomain(item.id)}
          >
            {item.label}
          </button>
        ))}
      </div>

      <div className="issuer-mode-switch" role="group" aria-label="Servicing action">
        {ACTIONS_BY_DOMAIN[domain].map((item) => (
          <button
            key={item.id}
            type="button"
            className="copy"
            aria-pressed={action === item.id}
            onClick={() => {
              setAction(item.id);
              setLocalError(undefined);
            }}
          >
            {item.label}
          </button>
        ))}
      </div>

      <form onSubmit={(event) => void handleSubmit(event)}>
        <div className="issuer-form-grid">
          <div>
            <label htmlFor="servicing-policy">Active Policy ID</label>
            <input id="servicing-policy" className="hash" value={instrument.policyId} readOnly />
          </div>
          <div>
            <label htmlFor="servicing-asset">Active Asset name</label>
            <input id="servicing-asset" value={instrument.assetName} readOnly />
          </div>
        </div>

        {(domain === "checkpoint" || needsCheckpointRef) && (
          <fieldset className="issuer-fieldset">
            <legend>Checkpoint authority &amp; reference</legend>
            <div className="issuer-form-grid">
              <div>
                <label htmlFor="cp-authority-seed">
                  Authority seed {action === "checkpoint_attach" ? "(optional, auto-picked)" : "(txHash#index)"}
                </label>
                <input
                  id="cp-authority-seed"
                  className="hash"
                  value={authoritySeed}
                  onChange={(e) => setAuthoritySeed(e.target.value)}
                  placeholder="txHash#0"
                  required={action !== "checkpoint_attach"}
                  autoComplete="off"
                />
              </div>
              <div>
                <label htmlFor="cp-admin">Administrator key or address (optional)</label>
                <input
                  id="cp-admin"
                  className="hash"
                  value={checkpointAdministrator}
                  onChange={(e) => setCheckpointAdministrator(e.target.value)}
                  placeholder="Defaults to connected wallet payment key"
                  autoComplete="off"
                />
              </div>
            </div>

            {needsCheckpointRef && (
              <div className="issuer-form-grid">
                <div>
                  <label htmlFor="cp-name">Checkpoint NFT name (64 hex chars)</label>
                  <input
                    id="cp-name"
                    className="hash"
                    value={checkpointName}
                    onChange={(e) => setCheckpointName(e.target.value)}
                    placeholder="Or supply checkpoint seed below"
                    autoComplete="off"
                  />
                </div>
                <div>
                  <label htmlFor="cp-seed">Or checkpoint seed (txHash#index)</label>
                  <input
                    id="cp-seed"
                    className="hash"
                    value={checkpointSeed}
                    onChange={(e) => setCheckpointSeed(e.target.value)}
                    placeholder="txHash#0"
                    autoComplete="off"
                  />
                </div>
              </div>
            )}
          </fieldset>
        )}

        {action === "checkpoint_attach" && (
          <fieldset className="issuer-fieldset">
            <legend>Attach checkpoint authority (spends Settings)</legend>
            <p className="issuer-setup-disclosure">
              On-chain attachment requires spending the instrument’s Settings UTxO via a proposal (with at least one
              change from current Settings) or applying an existing pending proposal.
            </p>
            <div className="issuer-form-grid">
              <div>
                <label htmlFor="cp-settings-action">Settings spend mode</label>
                <select
                  id="cp-settings-action"
                  value={settingsAction}
                  onChange={(e) => setSettingsAction(e.target.value as "auto" | "propose" | "apply")}
                >
                  <option value="auto">Auto (apply if pending, else propose)</option>
                  <option value="propose">Propose updated config</option>
                  <option value="apply">Apply pending proposal</option>
                </select>
              </div>
              <div>
                <label htmlFor="cp-apply-delay">Settings apply delay (ms)</label>
                <input
                  id="cp-apply-delay"
                  value={applyDelay}
                  onChange={(e) => setApplyDelay(e.target.value)}
                  inputMode="numeric"
                  autoComplete="off"
                />
              </div>
              <div>
                <label htmlFor="cp-new-terms-hash">Proposed terms hash (64 hex chars)</label>
                <input
                  id="cp-new-terms-hash"
                  className="hash"
                  value={newTermsHash}
                  onChange={(e) => setNewTermsHash(e.target.value)}
                  placeholder="Required for propose if config unchanged"
                  maxLength={64}
                  autoComplete="off"
                />
              </div>
              <div>
                <label htmlFor="cp-new-start">Proposed transfer start time (optional UTC)</label>
                <input
                  id="cp-new-start"
                  value={newTransferStartTime}
                  onChange={(e) => setNewTransferStartTime(e.target.value)}
                  placeholder="2026-12-31T00:00:00Z"
                  autoComplete="off"
                />
              </div>
            </div>
          </fieldset>
        )}

        {action === "checkpoint_publish" && (
          <fieldset className="issuer-fieldset">
            <legend>Issuer-attested snapshot</legend>
            <label htmlFor="cp-publish-seed">Publication seed UTxO (optional, auto-picked)</label>
            <input
              id="cp-publish-seed"
              className="hash"
              value={publishSeed}
              onChange={(e) => setPublishSeed(e.target.value)}
              placeholder="txHash#0"
              autoComplete="off"
            />

            <label htmlFor="cp-block-hash">Confirmed Preprod block hash (64 hex)</label>
            <input
              id="cp-block-hash"
              className="hash"
              value={blockHash}
              onChange={(e) => setBlockHash(e.target.value)}
              maxLength={64}
              required
              autoComplete="off"
            />
            <p className="issuer-setup-disclosure">
              Enter the holder balances attested for this block. The server verifies the block and uses its timestamp.
              The issuer is responsible for the completeness and accuracy of the balances.
            </p>
            {explicitHolders.map((row, idx) => (
              <div key={idx} className="issuer-row">
                <input
                  className="hash"
                  aria-label={`Checkpoint holder ${idx + 1}`}
                  value={row.holder}
                  onChange={(e) =>
                    setExplicitHolders((prev) =>
                      prev.map((item, i) => (i === idx ? { ...item, holder: e.target.value } : item)),
                    )
                  }
                  placeholder="addr_test1... or 56-hex stake hash"
                  required
                />
                <input
                  aria-label={`Checkpoint units ${idx + 1}`}
                  value={row.units}
                  onChange={(e) =>
                    setExplicitHolders((prev) =>
                      prev.map((item, i) => (i === idx ? { ...item, units: e.target.value } : item)),
                    )
                  }
                  pattern="[1-9][0-9]*"
                  inputMode="numeric"
                  placeholder="Units"
                  required
                />
                <button
                  type="button"
                  className="copy"
                  disabled={explicitHolders.length <= 1}
                  onClick={() => setExplicitHolders((prev) => prev.filter((_, i) => i !== idx))}
                >
                  Remove
                </button>
              </div>
            ))}
            <button
              type="button"
              className="copy"
              onClick={() => setExplicitHolders((prev) => [...prev, { holder: "", units: "" }])}
            >
              Add holder entry
            </button>
          </fieldset>
        )}

        {domain === "distribution" && (
          <fieldset className="issuer-fieldset">
            <legend>Distribution terms</legend>
            <div className="issuer-form-grid">
              <div>
                <label htmlFor="dist-seed">
                  Distribution seed {action === "distribution_fund" ? "(optional, auto-picked)" : "(txHash#index)"}
                </label>
                <input
                  id="dist-seed"
                  className="hash"
                  value={distributionSeed}
                  onChange={(e) => setDistributionSeed(e.target.value)}
                  placeholder="txHash#0"
                  required={action !== "distribution_fund"}
                  autoComplete="off"
                />
              </div>
              <div>
                <label htmlFor="dist-unit">Payment asset unit</label>
                <input
                  id="dist-unit"
                  className="hash"
                  value={paymentUnit}
                  onChange={(e) => setPaymentUnit(e.target.value)}
                  placeholder="lovelace or <policyId><assetNameHex>"
                  required
                  autoComplete="off"
                />
              </div>
              <div>
                <label htmlFor="dist-gross">Gross payout (base units / lovelace)</label>
                <input
                  id="dist-gross"
                  value={gross}
                  onChange={(e) => setGross(e.target.value)}
                  pattern="[1-9][0-9]*"
                  inputMode="numeric"
                  required
                  autoComplete="off"
                />
              </div>
              <div>
                <label htmlFor="dist-deadline">Claim deadline (ISO-8601 UTC or POSIX ms)</label>
                <input
                  id="dist-deadline"
                  value={distributionDeadline}
                  onChange={(e) => setDistributionDeadline(e.target.value)}
                  placeholder="2026-12-31T00:00:00Z"
                  required
                  autoComplete="off"
                />
              </div>
              <div>
                <label htmlFor="dist-reclaim">Reclaim destination (addr_test1...)</label>
                <input
                  id="dist-reclaim"
                  className="hash"
                  value={reclaimAddress}
                  onChange={(e) => setReclaimAddress(e.target.value)}
                  placeholder="addr_test1..."
                  required
                  autoComplete="off"
                />
              </div>
              <div>
                <label htmlFor="dist-withholding-addr">Withholding destination (addr_test1...)</label>
                <input
                  id="dist-withholding-addr"
                  className="hash"
                  value={withholdingAddress}
                  onChange={(e) => setWithholdingAddress(e.target.value)}
                  placeholder="addr_test1..."
                  required
                  autoComplete="off"
                />
              </div>
            </div>

            <label htmlFor="dist-exclusions">Excluded holders (optional, one per line)</label>
            <textarea
              id="dist-exclusions"
              className="hash"
              rows={2}
              value={distributionExclusions}
              onChange={(e) => setDistributionExclusions(e.target.value)}
              placeholder="addr_test1... or 56-hex stake hash"
            />

            <div>
              <label>Withholding rules (optional, basis points 0–10000)</label>
              {withholdingRules.map((rule, idx) => (
                <div key={idx} className="issuer-row">
                  <input
                    className="hash"
                    aria-label={`Withholding holder ${idx + 1}`}
                    value={rule.holder}
                    onChange={(e) =>
                      setWithholdingRules((prev) =>
                        prev.map((item, i) => (i === idx ? { ...item, holder: e.target.value } : item)),
                      )
                    }
                    placeholder="addr_test1... or stake hash"
                  />
                  <input
                    aria-label={`Withholding bps ${idx + 1}`}
                    value={rule.basisPoints}
                    onChange={(e) =>
                      setWithholdingRules((prev) =>
                        prev.map((item, i) => (i === idx ? { ...item, basisPoints: e.target.value } : item)),
                      )
                    }
                    inputMode="numeric"
                    placeholder="1000 = 10%"
                  />
                  <button
                    type="button"
                    className="copy"
                    onClick={() => setWithholdingRules((prev) => prev.filter((_, i) => i !== idx))}
                  >
                    Remove
                  </button>
                </div>
              ))}
              <button
                type="button"
                className="copy"
                onClick={() => setWithholdingRules((prev) => [...prev, { holder: "", basisPoints: "" }])}
              >
                Add withholding rule
              </button>
            </div>

            {action === "distribution_claim" && (
              <div className="issuer-form-grid">
                <div>
                  <label htmlFor="dist-claim-holder">Claiming holder (optional)</label>
                  <input
                    id="dist-claim-holder"
                    className="hash"
                    value={claimHolder}
                    onChange={(e) => setClaimHolder(e.target.value)}
                    placeholder="Defaults to connected wallet stake key"
                    autoComplete="off"
                  />
                </div>
                <div>
                  <label htmlFor="dist-claim-recipient">Payout recipient address (optional)</label>
                  <input
                    id="dist-claim-recipient"
                    className="hash"
                    value={claimRecipient}
                    onChange={(e) => setClaimRecipient(e.target.value)}
                    placeholder="Defaults to connected wallet"
                    autoComplete="off"
                  />
                </div>
              </div>
            )}
          </fieldset>
        )}

        {domain === "vote" && (
          <fieldset className="issuer-fieldset">
            <legend>Checkpoint poll configuration</legend>
            <div className="issuer-form-grid">
              <div>
                <label htmlFor="vote-seed">
                  Vote poll seed {action === "vote_open" ? "(optional, auto-picked)" : "(txHash#index)"}
                </label>
                <input
                  id="vote-seed"
                  className="hash"
                  value={voteSeed}
                  onChange={(e) => setVoteSeed(e.target.value)}
                  placeholder="txHash#0"
                  required={action !== "vote_open"}
                  autoComplete="off"
                />
              </div>
              <div>
                <label htmlFor="vote-proposal-hash">Proposal Blake2b-256 hash (64 hex)</label>
                <input
                  id="vote-proposal-hash"
                  className="hash"
                  value={proposalHash}
                  onChange={(e) => setProposalHash(e.target.value)}
                  maxLength={64}
                  required
                  autoComplete="off"
                />
              </div>
              <div>
                <label htmlFor="vote-choices">Number of choices (2–8)</label>
                <input
                  id="vote-choices"
                  value={choices}
                  onChange={(e) => setChoices(e.target.value)}
                  pattern="[2-8]"
                  inputMode="numeric"
                  required
                  autoComplete="off"
                />
              </div>
              <div>
                <label htmlFor="vote-opens">Opens at (ISO-8601 UTC or POSIX ms)</label>
                <input
                  id="vote-opens"
                  value={opensAt}
                  onChange={(e) => setOpensAt(e.target.value)}
                  placeholder="2026-12-13T12:00:00Z"
                  required
                  autoComplete="off"
                />
              </div>
              <div>
                <label htmlFor="vote-deadline">Voting deadline (ISO-8601 UTC or POSIX ms)</label>
                <input
                  id="vote-deadline"
                  value={voteDeadline}
                  onChange={(e) => setVoteDeadline(e.target.value)}
                  placeholder="2026-12-14T12:00:00Z"
                  required
                  autoComplete="off"
                />
              </div>
              <div>
                <label htmlFor="vote-reveal-deadline">Reveal deadline (optional; enables commit–reveal)</label>
                <input
                  id="vote-reveal-deadline"
                  value={revealDeadline}
                  onChange={(e) => setRevealDeadline(e.target.value)}
                  placeholder="Leave blank for transparent poll"
                  autoComplete="off"
                />
              </div>
            </div>

            {(action === "vote_cast" || action === "vote_commit" || action === "vote_reveal") && (
              <div className="issuer-form-grid">
                <div>
                  <label htmlFor="vote-holder">Voter holder (optional)</label>
                  <input
                    id="vote-holder"
                    className="hash"
                    value={voteHolder}
                    onChange={(e) => setVoteHolder(e.target.value)}
                    placeholder="Defaults to connected wallet stake key"
                    autoComplete="off"
                  />
                </div>
                <div>
                  <label htmlFor="vote-choice">Choice index (0-based)</label>
                  <input
                    id="vote-choice"
                    value={voteChoice}
                    onChange={(e) => setVoteChoice(e.target.value)}
                    inputMode="numeric"
                    required={action !== "vote_commit" || !voteDigest.trim()}
                    autoComplete="off"
                  />
                </div>
              </div>
            )}

            {(action === "vote_commit" || action === "vote_reveal") && (
              <>
                <div className="issuer-form-grid">
                  <div>
                    <label htmlFor="vote-salt">32-byte salt (64 hex chars — save for reveal!)</label>
                    <input
                      id="vote-salt"
                      className="hash"
                      value={voteSalt}
                      onChange={(e) => setVoteSalt(e.target.value)}
                      maxLength={64}
                      required={action === "vote_reveal" || !voteDigest.trim()}
                      autoComplete="off"
                    />
                  </div>
                  {action === "vote_commit" && (
                    <div>
                      <label htmlFor="vote-digest">Or precomputed digest (64 hex, optional)</label>
                      <input
                        id="vote-digest"
                        className="hash"
                        value={voteDigest}
                        onChange={(e) => setVoteDigest(e.target.value)}
                        maxLength={64}
                        autoComplete="off"
                      />
                    </div>
                  )}
                </div>
                {action === "vote_commit" && (
                  <button type="button" className="copy" onClick={() => setVoteSalt(generateRandomSaltHex())}>
                    Generate random 32-byte salt
                  </button>
                )}
              </>
            )}
          </fieldset>
        )}

        {domain === "vesting" && action !== "settings_apply" && (
          <fieldset className="issuer-fieldset">
            <legend>Vesting grant terms</legend>
            <div className="issuer-form-grid">
              <div>
                <label htmlFor="vest-seed">
                  Vesting seed {action === "vesting_attach" ? "(optional, auto-picked)" : "(txHash#index)"}
                </label>
                <input
                  id="vest-seed"
                  className="hash"
                  value={vestingSeed}
                  onChange={(e) => setVestingSeed(e.target.value)}
                  placeholder="txHash#0"
                  required={action !== "vesting_attach"}
                  autoComplete="off"
                />
              </div>
              <div>
                <label htmlFor="vest-admin">Administrator (optional)</label>
                <input
                  id="vest-admin"
                  className="hash"
                  value={vestingAdministrator}
                  onChange={(e) => setVestingAdministrator(e.target.value)}
                  placeholder="Defaults to connected wallet payment key"
                  autoComplete="off"
                />
              </div>
              <div>
                <label htmlFor="vest-beneficiary">Beneficiary (addr_test1... or stake hash)</label>
                <input
                  id="vest-beneficiary"
                  className="hash"
                  value={beneficiary}
                  onChange={(e) => setBeneficiary(e.target.value)}
                  required
                  autoComplete="off"
                />
              </div>
              <div>
                <label htmlFor="vest-reserve">Reserve (addr_test1... or stake hash)</label>
                <input
                  id="vest-reserve"
                  className="hash"
                  value={reserve}
                  onChange={(e) => setReserve(e.target.value)}
                  required
                  autoComplete="off"
                />
              </div>
              <div>
                <label htmlFor="vest-amount">Grant amount (instrument units)</label>
                <input
                  id="vest-amount"
                  value={vestingAmount}
                  onChange={(e) => setVestingAmount(e.target.value)}
                  pattern="[1-9][0-9]*"
                  inputMode="numeric"
                  required
                  autoComplete="off"
                />
              </div>
              <div>
                <label htmlFor="vest-start">Starts at (ISO-8601 UTC or POSIX ms)</label>
                <input
                  id="vest-start"
                  value={startsAt}
                  onChange={(e) => setStartsAt(e.target.value)}
                  required
                  autoComplete="off"
                />
              </div>
              <div>
                <label htmlFor="vest-cliff">Cliff at (ISO-8601 UTC or POSIX ms)</label>
                <input
                  id="vest-cliff"
                  value={cliff}
                  onChange={(e) => setCliff(e.target.value)}
                  required
                  autoComplete="off"
                />
              </div>
              <div>
                <label htmlFor="vest-end">Ends at (ISO-8601 UTC or POSIX ms)</label>
                <input
                  id="vest-end"
                  value={endsAt}
                  onChange={(e) => setEndsAt(e.target.value)}
                  required
                  autoComplete="off"
                />
              </div>
            </div>

            <label className="issuer-checkbox">
              <input
                type="checkbox"
                checked={revocable}
                onChange={(e) => setRevocable(e.target.checked)}
              />
              <span>Grant is revocable by administrator</span>
            </label>

            {action === "vesting_attach" && (
              <label className="issuer-checkbox">
                <input
                  type="checkbox"
                  checked={addRecipientsToEligibility}
                  onChange={(e) => setAddRecipientsToEligibility(e.target.checked)}
                />
                <span>Propose adding escrow, beneficiary, and reserve to Settings eligible holders</span>
              </label>
            )}

            {action === "vesting_fund" && (
              <div>
                <label htmlFor="vest-from">Funding sender address (optional)</label>
                <input
                  id="vest-from"
                  className="hash"
                  value={vestingFromAddress}
                  onChange={(e) => setVestingFromAddress(e.target.value)}
                  placeholder="Defaults to connected wallet stake credential"
                  autoComplete="off"
                />
              </div>
            )}

            {action === "vesting_release" && (
              <div>
                <label htmlFor="vest-release-qty">Release quantity</label>
                <input
                  id="vest-release-qty"
                  value={releaseQuantity}
                  onChange={(e) => setReleaseQuantity(e.target.value)}
                  pattern="[1-9][0-9]*"
                  inputMode="numeric"
                  required
                  autoComplete="off"
                />
              </div>
            )}
          </fieldset>
        )}

        {action === "settings_apply" && (
          <p className="issuer-setup-disclosure">
            Applies the pending Settings proposal (for example, promoting a newly attached vesting escrow into active
            eligible holders).
          </p>
        )}

        {domain === "redemption" && (
          <fieldset className="issuer-fieldset">
            <legend>Tracked redemption &amp; maturity repayment (0.3.0 profile)</legend>
            <p className="issuer-setup-disclosure">
              Uses the redemption terms, reserved vault seed, and issuance seed bound to the active 0.3.0 instrument
              policy.
            </p>
            {(action === "redemption_fund" || action === "redemption_cancel") && (
              <div>
                <label htmlFor="red-issuer">Issuer authority address or key hash (optional)</label>
                <input
                  id="red-issuer"
                  className="hash"
                  value={redemptionIssuerAddress}
                  onChange={(e) => setRedemptionIssuerAddress(e.target.value)}
                  placeholder="Defaults to connected wallet payment key"
                  autoComplete="off"
                />
              </div>
            )}
            {action === "redemption_redeem" && (
              <div className="issuer-form-grid">
                <div>
                  <label htmlFor="red-qty">Units to redeem / burn</label>
                  <input
                    id="red-qty"
                    value={redemptionQuantity}
                    onChange={(e) => setRedemptionQuantity(e.target.value)}
                    pattern="[1-9][0-9]*"
                    inputMode="numeric"
                    required
                    autoComplete="off"
                  />
                </div>
                <div>
                  <label htmlFor="red-holder">Holder address (optional)</label>
                  <input
                    id="red-holder"
                    className="hash"
                    value={redemptionHolderAddress}
                    onChange={(e) => setRedemptionHolderAddress(e.target.value)}
                    placeholder="Defaults to connected wallet"
                    autoComplete="off"
                  />
                </div>
              </div>
            )}
            {(action === "redemption_redeem" || action === "redemption_cancel") && (
              <div>
                <label htmlFor="red-recipient">Payout / recovery recipient address (optional)</label>
                <input
                  id="red-recipient"
                  className="hash"
                  value={redemptionRecipientAddress}
                  onChange={(e) => setRedemptionRecipientAddress(e.target.value)}
                  placeholder="Defaults to connected wallet"
                  autoComplete="off"
                />
              </div>
            )}
          </fieldset>
        )}

        <button type="submit" disabled={submitDisabled}>
          {busy ? "Building & signing…" : `Run ${ACTIONS_BY_DOMAIN[domain].find((a) => a.id === action)?.label ?? action}`}
        </button>
      </form>
    </div>
  );
}
