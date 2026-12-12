//// Settings NFT mint rules adapted from IOG ContractsLibrary v0.2.0
//// (`input-output-hk/contracts-library-aiken`, Apache-2.0), with `Burn`
//// disabled for active instruments per `spec/issuer-toolkit.md`.

use aiken/collection/dict
use aiken/collection/list
use cardano/address.{Credential, Script}
use cardano/assets.{AssetName, PolicyId, has_nft_strict, tokens}
use cardano/transaction.{
  InlineDatum, Output, OutputReference, Transaction, find_input,
}
use settings/authorization.{is_authorized}
use settings/types.{SettingsDatum}

/// Validate launching a new Settings UTxO by minting its one-shot NFT.
pub fn validate_mint(
  seed_utxo: OutputReference,
  auth: Credential,
  apply_delay: Int,
  out_ix: Int,
  own_policy: PolicyId,
  self: Transaction,
  settings_token_name: AssetName,
  validate_datum: fn(Data) -> Bool,
) -> Bool {
  let Transaction { inputs, outputs, mint, .. } = self

  let valid_delay = apply_delay >= 0

  let correct_mint = {
    expect [Pair(minted_token_name, quantity)] =
      mint
        |> tokens(own_policy)
        |> dict.to_pairs()
    quantity == 1 && minted_token_name == settings_token_name
  }

  // One-shot seed UTxO must be spent.
  expect Some(_) = find_input(inputs, seed_utxo)

  expect Some(settings_output) = list.at(outputs, out_ix)

  expect Output {
    address: addr,
    value,
    datum: InlineDatum(datum),
    reference_script: None,
  } = settings_output

  let correct_addr = addr.payment_credential == Script(own_policy)
  let correct_value = has_nft_strict(value, own_policy, settings_token_name)

  let correct_datum = {
    expect SettingsDatum { current, next, next_apply } = datum
    and {
      validate_datum(current),
      next == None,
      next_apply == None,
    }
  }

  and {
    valid_delay,
    is_authorized(auth, self.extra_signatories, self.withdrawals),
    correct_mint,
    correct_addr,
    correct_value,
    correct_datum,
  }
}

/// Burning the Settings NFT is permanently disabled for active instruments so
/// an operator cannot erase configuration state required by future transfers.
pub fn validate_burn_disabled() -> Bool {
  False
}
