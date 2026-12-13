# Customer use cases

Seven prospect hypotheses for the **Cardano RWA builders toolkit MVP v0.01**. Each case starts with a real product or deployment and proposes a first Cardano pilot. The companies are prospective customers or sponsors.

## Start with NMKR and one of its issuer clients

NMKR already runs a Cardano tokenization platform. NMKR could sponsor a restricted-asset launch option in its existing workflow, with one issuer client supplying the instrument terms and approval rules. [NMKR](https://www.nmkr.io/)

1. The issuer registers a fixed-supply instrument and mints its units into approved holdings.
2. An unapproved wallet attempts to receive units, and the transfer is blocked.
3. An independent app uses the MeshJS SDK to settle a trade between two approved holders. The same transaction delivers units to the buyer and ADA to the seller.
4. A second issuer launches through the same integration. That would be an early signal that the workflow can serve more than one client.

## Six more prospects

| Prospect | What they already do | Who could sponsor it | What a first pilot could prove |
| --- | --- | --- | --- |
| **zenGate / Palmyra ? Cardano** | Palmyra connects certified commodity producers and buyers and offers traceability and escrow. [Palmyra](https://www.zengate.global/products/palmyra-platform) | zenGate with one commodity operator. | Two approved trading firms can resell a contractual claim on one certified lot, with payment and delivery in one transaction. The commodity operator reconciles the on-chain claim with its lot records. |
| **Anvil ? Cardano** | Anvil offers a Cardano transaction-building API. [Cardano Developer Portal](https://developers.cardano.org/tools/anvil/) | Anvil with one existing API customer. | That customer can use the API to build an approved CIP-113 transfer and see an ineligible recipient rejected under the same instrument rules. |
| **Archax / MembersCap ? Cardano** | Archax tokenized an investment in MembersCap?s reinsurance fund on Cardano. [MembersCap](https://www.memberscap.com/press) | Archax as the tokenization partner and a fund manager such as MembersCap. | Two approved investors can transfer a test position in a new fund instrument, with the resulting holdings reconciled against a sample fund register. |
| **Tokeny ? Polygon / EVM** | Tokeny supported ABN AMRO?s tokenized green bond on Polygon. [Tokeny](https://tokeny.com/tokeny-fuels-abn-amro-bank-in-tokenizing-green-bonds-on-polygon/) | Tokeny with an issuer evaluating a Cardano adapter. | A fixed-term test note enforces holder eligibility, pays a coupon tied to a record-date checkpoint, and repays principal from a prefunded reserve at maturity. |
| **Superstate ? Solana** | Superstate worked with Galaxy on a tokenized-share workflow on Solana. [Galaxy](https://investor.galaxy.com/news-releases/news-release-details/galaxy-and-superstate-launch-glxy-tokenized-public-shares-solana) | Superstate with an issuer or transfer-agent team. | A private-share prototype transfers between approved holders and uses an issuer-attested record date to weight shareholder votes even if units trade after the record date. |
| **Etherfuse ? Solana and EVM** | Etherfuse issues sovereign-backed Stablebonds. [Etherfuse Stablebonds](https://etherfuse.com/products/stablebonds) | Etherfuse?s product or chain integration team. | A separate fixed-term USD instrument on Cardano accepts USDCx subscriptions and pays prefunded principal when holders redeem at maturity. |

## What the MVP can prove

The NMKR pilot uses the Preprod issuance and transfer flows and the [SDK settlement builder](../off-chain/ISSUER-SDK.md). The Preprod workspace and deployment lookup have been verified. A complete wallet-signed public Preprod run is a [funding milestone](roadmap.md).

The USDCx offering and servicing pilots start with the documented [local Yaci workflows](../devnet/README.md), using a mock payment asset. A production integration would need a custody and key-recovery model, a process for reconciling holdings with the underlying asset or share register, and a responsible operator for eligibility and checkpoints. See the [architecture and trust boundaries](https://cardano-toolkit.gitbook.io/cardano-hackathon/architecture).
