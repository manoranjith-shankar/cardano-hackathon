import { TOOLKIT_DOCS, TOOLKIT_NAME } from "./toolkit";

const roles = [
  ["Issuer", "Registers the asset, issues its initial supply, and manages approved holders."],
  ["Investor", "Signs with the wallet that controls the holding or pays for the purchase."],
  ["App or marketplace", "Uses the SDK to prepare a transaction with the correct script references, inputs and outputs."],
  ["Cardano ledger", "Runs the CIP-113 core and the instrument’s on-chain validators before accepting the transaction."],
];

export default function WorkspaceGuide() {
  return (
    <article className="workspace-guide">
      <header className="workspace-intro">
        <h1>Use the {TOOLKIT_NAME}</h1>
        <p>Follow a Preprod instrument from registration through issuance, trading, and servicing.</p>
        <div className="intro-actions">
          <a className="button secondary" href={`${TOOLKIT_DOCS}/quickstart`}>GitBook walkthrough</a>
          <a className="button secondary" href={`${TOOLKIT_DOCS}/architecture`}>Detailed architecture</a>
          <a className="button secondary" href={`${TOOLKIT_DOCS}/roadmap`}>Funding roadmap</a>
        </div>
      </header>

      <section className="guide-section" aria-labelledby="guide-flow">
        <h2 id="guide-flow">Who does what</h2>
        <ol className="guide-flow">
          {roles.map(([role, detail]) => <li key={role}><strong>{role}</strong><p>{detail}</p></li>)}
        </ol>
        <p>Asset quantities live in unspent transaction outputs, or UTxOs. A transaction consumes existing outputs and creates new ones. In a sale, the new outputs can deliver the asset to the buyer, payment to the seller and change back to either wallet.</p>
      </section>

      <section className="guide-section" aria-labelledby="guide-lifecycle">
        <h2 id="guide-lifecycle">Follow the asset</h2>
        <dl className="guide-steps">
          <div><dt>Register and issue</dt><dd>Register the policy and rule scripts in CIP-113, create Settings, then finish the registry registration. The mint creates the full fixed supply once. Allocate unsold units to an eligible issuer-controlled holding so they can fund an offering later.</dd></div>
          <div><dt>Update holder eligibility</dt><dd>Propose the change and apply it after the issuer’s configured delay. Transfers use the active Settings UTxO, so a pending proposal leaves the current list in force.</dd></div>
          <div><dt>Run an offering</dt><dd>Use <a href="#offerings">Offerings</a> to set the sale start, end, and price tiers. Attach the offering, apply its escrow eligibility proposal, fund the escrow, then activate it. Buyers can quote and buy with Preprod USDCx during the active sale window.</dd></div>
          <div><dt>Settle a resale</dt><dd>In <a href="#transfers">Transfer assets</a>, the buyer funds an ADA settlement and shares its draft ID with the seller. Both wallets sign the same transaction using the same workspace server. Payment and delivery settle together.</dd></div>
          <div><dt>Publish a record and service the instrument</dt><dd>In <a href="#servicing">Instrument servicing</a>, the issuer attests holder balances for a confirmed Preprod block. A checkpoint can set the weights for a distribution or a vote. Vesting has its own grant schedule and escrow.</dd></div>
          <div><dt>Repay at maturity</dt><dd>An instrument using the repayment profile funds its principal reserve before minting. From maturity onward, holders can burn units and receive the corresponding principal in the same transaction.</dd></div>
        </dl>
      </section>

      <section className="guide-section" aria-labelledby="guide-networks">
        <h2 id="guide-networks">Wallet and network</h2>
        <p>Select Cardano Preprod and connect a funded wallet in Eternl. Approve each registration step in Eternl and wait for confirmation before continuing. Find the instrument by its policy ID before issuing its initial supply.</p>
        <p>For a full chain run, the project’s Yaci suites deploy a local CIP-113 core and exercise the SDK with a mock USDCx asset.</p>
      </section>

    </article>
  );
}
