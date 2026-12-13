# Cardano RWA builders toolkit MVP v0.01 roadmap

A **hackathon prize** would fund one complete, independently reproducible Preprod walkthrough and an SDK handoff. **Approved grant funding** would extend that work into an independent security review, marketplace and eligibility integrations, and a bounded issuer pilot. The phases below depend on the award and its scope.

## 1. Prize sprint

Keep this sprint deliberately narrow. The public result should be one fixed-supply instrument, one issuer, and one or more approved buyers using supported test credentials.

### Deliver

1. **Public Preprod journey**
   - Create or reuse a verified CIP-113 deployment.
   - Register one instrument and fixed supply.
   - Mint initial units to an approved issuer-defined holder.
   - Apply an eligibility change through the delayed Settings flow.
   - Demonstrate that an eligible buyer can receive units and an ineligible wallet cannot.
   - Publish the confirmed transaction IDs and enough network/contract details for an independent reproduction.

2. **Issuer + buyer settlement**
   - Build, sign, and submit one asset-and-payment settlement in a single transaction.
   - Use an independent app or SDK call rather than only the reference UI.
   - Show payment to the seller, units to the buyer, and the resulting holdings.
   - Rebuild stale transactions before witness collection and document the refresh requirement.

3. **Developer handoff**
   - Publish a runnable SDK example, not just a UI screenshot.
   - Explain wallet signing, provider configuration, descriptor verification, and `.env` fallback behavior.
   - List supported and unsupported behaviors explicitly, including the 64-holder allowlist bound and test assets.

### Prize-sprint acceptance gates

- `just build` and the applicable component tests pass from a clean checkout.
- One issuer and at least one buyer complete the same public Preprod workflow.
- The public evidence includes confirmed transaction hashes for registration, initial issuance or mint, eligibility activation, and settlement.
- The evidence shows both a successful approved transfer and a rejected ineligible transfer.
- A separate MeshJS consumer assembles and executes or deterministically reconstructs the trade without relying on the reference server for final ledger validation.
- The instrument descriptor is reproducible from the live registry entry and pinned blueprint/deployment versions.
- The result is labeled Preprod, test-asset, or mock-asset evidence wherever applicable.
- No identity documents or PII are written into the repository, transaction datums, checkpoint data, or public evidence package.

## 2. Grant scope

The grant should fund the next layer: security, interoperability, pilot operations, and measurable adoption. Work remains modular and should unlock independent issuers and apps rather than extend one hosted workflow.

### 2.1 Security and independent review

Fund a repeatable review of the implementation, not a single self-asserted checklist.

- Independent reviewers receive the pinned source, generated blueprint, deployment manifest, test vectors, and review scope.
- Findings are categorized, reproduced, and fixed or explicitly accepted with rationale.
- The release records each known limitation, supported network, script version, and migration constraint.
- Security review covers issuance authorization, Settings updates, eligibility, transfer settlement, offering state, checkpoint trust, distributions, vesting, and redemption.
- Re-run the relevant local and public test cases after fixes; do not replace a failed test with a warning.

**Acceptance gate:** an independent audit or qualified security review is published or shared with the funder, and every blocker identified by the review has a written resolution. Independent review does not remove custody, issuer, or legal duties.

### 2.2 Eligibility integrations without PII

The chain should hold eligibility decisions or commitments, while private identity data stays in the issuer or integrating application.

- Integrators provide an eligibility source, update operator, and revocation or expiry policy.
- The app may use a wallet credential, approved stake credential, signed off-chain attestation, or later authenticated integration.
- Public data should contain no identity documents, names, addresses, or unnecessary personal attributes.
- A public or auditable integration test proves that adding, removing, and expiring a credential changes only active eligibility and does not migrate balances or issuer authority.
- Larger or delegated eligibility sets require documented bounds and rejection behavior before use.

**Acceptance gate:** at least one sponsor-selected eligibility integration performs proposal, delay, application or revocation, while PII remains outside the ledger and public evidence.

### 2.3 Discoverability

Issuers and marketplaces need a way to find and verify an instrument before constructing a transaction.

- Publish a versioned deployment manifest and compatible core details.
- Publish or generate a portable instrument descriptor with network, policy ID, asset name, factory/module versions, script parameters, Settings identity, and terms pointers.
- Provide registry lookup and descriptor verification in the SDK.
- Add a minimal public directory or integration index that identifies instruments as Preprod demonstration, pilot, or other supported status.
- Directory entries must be machine-readable and independently verifiable from the ledger; ticker or display metadata alone is not identity.

**Acceptance gate:** a new marketplace client can discover an instrument, verify the registered scripts and current Settings, and reject a stale or mismatched descriptor before building a trade.

### 2.4 Distribution and repayment

Extend proven servicing workflows only to the boundaries explicitly supported by the implementation.

- Test issuer-attested record dates and weighted distributions.
- Support ADA and native-asset distributions with withholding, claims, expiry, and reclaim behavior.
- Define who supplies and verifies historical holder snapshots; the publisher remains responsible for completeness.
- Keep maturity repayment opt-in and reserve-funded.
- For repayment, prove that full principal is available before issuance and that only burned units receive principal.
- Document tracked redemption, vesting, checkpoint, and coupon limitations before inviting an external pilot.

**Acceptance gate:** a public or sponsor-controlled Preprod rehearsal records a checkpoint, executes a distribution or redemption, and publishes the confirmed state and payout transactions. Reclaim, expiry, and partial/invalid claims must be tested.

### 2.5 Marketplace interoperability

The reference UI must not be the only supported way to discover or settle an instrument.

- At least two independent transaction-building clients use the public SDK or compatible public interfaces.
- Both clients can resolve the live registry, eligibility state, and terms.
- One reference marketplace client can settle an approved issuer/buyer pair atomically.
- A second client can reject an ineligible recipient or stale state and reproduce the same settlement result.
- Marketplace terms, quotes, discovery, custody, and fees remain explicit integrating-app responsibilities.

**Acceptance gate:** an independent app completes the supported trade without using the reference server for witness or submission logic, and the two clients agree on the policy, terms, outputs, and validity window.

## 3. Pilot-readiness gate

Grant scope can become a pilot only after the following package exists.

- A named sponsor or issuer and buyer accept the instrument, legal, custody, and operating model outside this codebase.
- A wallet and key-rotation/runbook covers issuer roles, eligibility operations, settlements, servicing, and incident recovery.
- A public Preprod rehearsal has issuer and buyer evidence, including failed and successful paths.
- Deployment, script, registry, and SDK versions are pinned; stale-state rebuild behavior is documented.
- Historical checkpoint inputs and any off-chain eligibility sources have a responsible operator and reconciliation method.
- An independent reviewer has completed the audit gate above.
- Monitoring and support owners are named for chain indexing, transaction submission, and customer issues.
- The pilot has an explicit end state and no assumption that successful testnet activity transfers authority or legal enforceability.

**Pilot gate:** one sponsor-approved issuer and buyer use the toolkit for a bounded Preprod pilot, and the project publishes a results and limitations report. Production, mainnet launch, or custody migration requires a separate technical and legal decision.
