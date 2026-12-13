# Integrate the Cardano RWA builders toolkit MVP v0.01


The `cardano-hackathon-off-chain` package exports transaction parts for MeshJS. The chain supplies state and wallet signatures. The consumer supplies a compatible `CoreDeployment`, fresh UTxOs, and a `TxBuilder` configured for the matching network.

1. `prepareIssuerInstrument` loads validator code from the bundled CIP-57 blueprint and derives the instrument's issuance, transfer, disabled-action and Settings scripts. Its two seed references must be distinct.
2. Register the CIP-113 core and module withdrawal credentials as required by the deployment. Use the IOG Settings builders with the instrument's adapted Settings script. Encode the typed settings using `instrumentConfigData`. Set `minUtxoLovelace` at launch to cover the largest planned pending datum. The two-holder devnet example uses 3 ADA. A custom proposal builder can add ADA to the continuation when an update grows beyond the original deposit.
3. Build `registerIssuerParts` with the live covering registry node. Wait for confirmation and resolve the new node. `verifyIssuerRegistration` checks the registry token and module credentials for the policy.
   `describeIssuerInstrument` produces a JSON-safe descriptor once that verification succeeds. Resolve its registry node again by asset policy before each transfer because registry insertions can replace its output reference.
4. Use `issueInitialParts` with the unspent issuance seed, eligible allocations, and `issuerIssueAction` for authenticated Settings and registry references. The on-chain rule checks the configured quantity.
5. Use `issuerTransferParts` with the exact holding output, a recipient stake key and `issuerTransferAction`. `issuerSettlementParts` adds the seller payment to the same body. Build with the buyer as payer and collect both witnesses before submission.

## Issuance fee

Pass `issuanceFee: { address: treasuryAddress, lovelace: 5_000_000n }` in `InstrumentTerms` to derive the fee-enabled `0.2.0` profile. The example uses test ADA. The address must be a payment-key address on the deployment network and the output must meet the ledger's minimum ADA for an inline datum. `issueInitialParts` adds the treasury output and its policy-specific receipt. The validator requires the payment even when an integrator assembles a transaction from scratch. The generated descriptor records the treasury and fee as JSON-safe values.

```ts
const parts = issuerSettlementParts({
  deployment,
  policy,
  node: registryNodeUtxo,
  holding: sellerHoldingUtxo,
  recipient: buyerStakeKeyHash,
  transferAction: issuerTransferAction(settingsUtxo, registryNodeUtxo),
  validFrom,
  expiresAt,
  sellerAddress,
  priceLovelace: 10_000_000n,
});
const sale = await builder.build(parts, { payer: buyerWallet });
await sale.addWitnesses(await buyer.signTx(sale.tx, true));
await sale.addWitnesses(await seller.signTx(sale.tx, true));
await sale.submit();
```

The wallet methods in this example use CIP-30 and return CBOR witness sets. The buyer supplies payment and fee inputs. The seller signs with the stake credential that owns the holding. A wallet with programmatic test keys can use Mesh `signTxWitnesses(tx, [stakeKeyHash])` for that witness. Resolve wallet funding from current unspent outputs and refresh it after submission.

The reference builder accepts a single datum-free holding containing one governed asset. Omit `quantity` to transfer the full holding or pass a smaller positive quantity to return token change to the seller's programmable address. For a partial sale, the buyer also funds the minimum ADA for the new holding. A custom marketplace can supply its own transaction structure subject to the same validator checks. Validate the price, policy, outputs and validity window in both signing applications. If a quote input is spent, refresh and rebuild the transaction before collecting new witnesses.

## Authoring a module

Add an Aiken predicate alongside the eligibility and time rules in `on-chain/lib/toolkit/rules.ak`. Add its selector or parameters to a new version of the rule template, and expose the new validator in the CIP-57 blueprint. Update the SDK to parameterize the new version and verify its credential when building a transaction. Existing instruments retain their registered credential. Use the Yaci suite to prove the new rule against the deployed core, including a rejected transaction and a valid one with the same wallets.

The USD-tiered offering exposes attachment, administration, quoting, purchase and finalization in `usdcx-sto.ts`. It uses the instrument's existing Settings authorization and CIP-113 transfers to control escrow. [Offering workflow](../spec/usdcx-sto.md)

Checkpoint publishing, native-asset distributions, both voting modes, vesting, tracked burns and maturity repayment are available from the package entry point. Start with `prepareCheckpointAuthority` for record-date workflows. Use `prepareInstrumentVesting` for a grant, or set `redemption` in the issuer terms to enable holder burns and optional funded repayment. [Servicing workflow](../spec/instrument-servicing.md)

Read the [protocol specification](../spec/issuer-toolkit.md) for trust boundaries and current integration gates.
