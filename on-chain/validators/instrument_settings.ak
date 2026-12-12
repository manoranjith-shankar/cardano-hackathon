//// Instrument Settings validator adapted from IOG ContractsLibrary v0.2.0
//// (`input-output-hk/contracts-library`, Apache-2.0).
////
//// Holds the active `InstrumentConfig` inside `SettingsDatum.current`,
//// enforces the propose / delayed-apply lifecycle, and disables `Close` and
//// `Burn` so active instruments cannot lose their configuration UTxO.

use cardano/address.{Credential}
use cardano/assets.{AssetName, PolicyId}
use cardano/transaction.{OutputReference, Transaction}
use settings/reference.{reference_mint, reference_spend}
use settings/types.{MintRedeemer, SettingsDatum, SpendRedeemer} as settings_types
use toolkit/types.{validate_instrument_config} as toolkit_types

validator instrument_settings(
  seed_utxo: OutputReference,
  propose_auth: Credential,
  apply_auth: Credential,
  apply_delay: Int,
  settings_token_name: AssetName,
) {
  spend(
    datum: Option<SettingsDatum>,
    redeemer: SpendRedeemer,
    own_ref: OutputReference,
    self: Transaction,
  ) {
    reference_spend(
      propose_auth,
      apply_auth,
      apply_delay,
      datum,
      redeemer,
      own_ref,
      self,
      validate_instrument_config,
    )
  }

  mint(redeemer: MintRedeemer, own_policy: PolicyId, self: Transaction) {
    reference_mint(
      seed_utxo,
      apply_auth,
      apply_delay,
      settings_token_name,
      redeemer,
      own_policy,
      self,
      validate_instrument_config,
    )
  }

  else(_) {
    fail
  }
}
