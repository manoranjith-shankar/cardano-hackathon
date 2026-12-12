//// Shared settings dispatchers adapted from IOG ContractsLibrary v0.2.0
//// (`input-output-hk/contracts-library-aiken`, Apache-2.0), with `Close`
//// and `Burn` disabled for active instruments.

use cardano/address.{Credential}
use cardano/assets.{AssetName, PolicyId}
use cardano/transaction.{OutputReference, Transaction}
use settings/mint.{validate_burn_disabled, validate_mint}
use settings/spend.{validate_apply, validate_close_disabled, validate_propose}
use settings/types.{
  Apply, Burn, Close, Mint, MintRedeemer, Propose, SettingsDatum, SpendRedeemer,
}

/// Dispatch a `SpendRedeemer` for an active instrument's Settings UTxO.
pub fn reference_spend(
  propose_auth: Credential,
  apply_auth: Credential,
  apply_delay: Int,
  datum: Option<SettingsDatum>,
  redeemer: SpendRedeemer,
  own_ref: OutputReference,
  self: Transaction,
  validate_datum: fn(Data) -> Bool,
) -> Bool {
  when redeemer is {
    Propose { out_ix } ->
      validate_propose(
        propose_auth,
        apply_delay,
        datum,
        out_ix,
        own_ref,
        self,
        validate_datum,
      )
    Apply { out_ix } ->
      validate_apply(apply_auth, datum, out_ix, own_ref, self, validate_datum)
    Close -> validate_close_disabled()
  }
}

/// Dispatch a `MintRedeemer` for an active instrument's Settings NFT policy.
pub fn reference_mint(
  seed_utxo: OutputReference,
  apply_auth: Credential,
  apply_delay: Int,
  settings_token_name: AssetName,
  redeemer: MintRedeemer,
  own_policy: PolicyId,
  self: Transaction,
  validate_datum: fn(Data) -> Bool,
) -> Bool {
  when redeemer is {
    Mint { out_ix } ->
      validate_mint(
        seed_utxo,
        apply_auth,
        apply_delay,
        out_ix,
        own_policy,
        self,
        settings_token_name,
        validate_datum,
      )
    Burn -> validate_burn_disabled()
  }
}
