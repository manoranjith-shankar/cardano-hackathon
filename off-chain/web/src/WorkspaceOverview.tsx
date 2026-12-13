import { TOOLKIT_DOCS, TOOLKIT_NAME } from "./toolkit";

interface OverviewProps {
  canCreate: boolean;
  canFind: boolean;
  canIssue: boolean;
}

export default function WorkspaceOverview({ canCreate, canFind, canIssue }: OverviewProps) {
  return (
    <>
      <header className="workspace-intro">
        <h1>{TOOLKIT_NAME}</h1>
        <p>Build an asset that can be issued, sold, transferred, and serviced under rules enforced on Cardano.</p>
        <div className="intro-actions">
          <a className={canCreate ? "button" : "button secondary"} href="#create">
            {canCreate ? "Create instrument" : "View instrument form"}
          </a>
          <a className="button secondary" href="#find">Find an instrument</a>
          <a className="button secondary" href={TOOLKIT_DOCS}>Read the GitBook</a>
        </div>
      </header>

      <section className="guide-section" aria-labelledby="workspace-why">
        <h2 id="workspace-why">Why this exists</h2>
        <p>CIP-113 gives assets programmable rules. An issuer still needs to run a sale, settle resales, and meet obligations to holders. This workspace connects those steps, from a tiered USDCx offering to distributions, voting, vesting, and funded repayment. The shared SDK lets another app build transactions under the same rules.</p>
        <p><a href={`${TOOLKIT_DOCS}/why`}>Read the project story</a> · <a href={`${TOOLKIT_DOCS}/demos`}>Explore customer use cases</a></p>
      </section>

      <section className="guide-section" aria-labelledby="workspace-capabilities">
        <h2 id="workspace-capabilities">Instrument setup</h2>
        <dl className="guide-steps">
          <div>
            <dt><a href="#create">Register the instrument</a></dt>
            <dd>{canCreate ? "Choose a fixed supply and transfer rules. Review rules, settings, and final registration transactions in Eternl." : "Transaction setup is unavailable on the selected network."}</dd>
          </div>
          <div>
            <dt><a href="#find">Verify the registration</a></dt>
            <dd>{canFind ? "Find the confirmed registry entry by policy ID." : "Registry lookup is unavailable on the selected network."}</dd>
          </div>
          <div>
            <dt><a href="#issue">Issue the initial supply</a></dt>
            <dd>{canIssue ? "Allocate all units to approved holders and sign the mint in Eternl." : "Issuance is unavailable on the selected network."}</dd>
          </div>
        </dl>
      </section>

      <section className="guide-section" aria-labelledby="workspace-after-issuance">
        <h2 id="workspace-after-issuance">After issuance</h2>
        <dl className="guide-steps">
          <div>
            <dt><a href="#holders">Manage eligible holders</a></dt>
            <dd>Propose an eligibility change and apply it once the Settings delay has passed.</dd>
          </div>
          <div>
            <dt><a href="#offerings">Create a USDCx offering</a></dt>
            <dd>Set sale dates and price tiers, then escrow the units buyers can purchase.</dd>
          </div>
          <div>
            <dt><a href="#transfers">Transfer or settle a resale</a></dt>
            <dd>Send units to another wallet or collect ADA as part of the same transaction.</dd>
          </div>
          <div>
            <dt><a href="#servicing">Service the instrument</a></dt>
            <dd>Record holdings, make distributions, run votes, vest units, or repay principal at maturity.</dd>
          </div>
        </dl>
      </section>
    </>
  );
}
