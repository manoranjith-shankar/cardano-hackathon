//// Settings read and continuation helpers adapted from IOG ContractsLibrary v0.2.0
//// (`input-output-hk/contracts-library-aiken`, Apache-2.0).

use aiken/collection/list
use cardano/assets.{AssetName, PolicyId, has_nft_strict, match}
use cardano/transaction.{
  InlineDatum, Input, Output, OutputReference, Transaction, find_input,
}
use settings/types.{SettingsDatum}

/// Resolve the active `SettingsDatum` by scanning `reference_inputs` for the
/// unique UTxO carrying strictly `(settings_policy, settings_token_name)` + ADA.
pub fn get_settings_datum(
  self: Transaction,
  settings_policy: PolicyId,
  settings_token_name: AssetName,
) -> SettingsDatum {
  let settings_input =
    list.expect_find(
      self.reference_inputs,
      fn(input) {
        has_nft_strict(input.output.value, settings_policy, settings_token_name)
      },
    )
  expect InlineDatum(datum) = settings_input.output.datum
  expect settings_datum: SettingsDatum = datum
  settings_datum
}

/// Resolve the active `SettingsDatum` at an explicit `reference_inputs` index,
/// authenticated strictly by `(settings_policy, settings_token_name)`.
pub fn get_settings_datum_at(
  reference_inputs: List<Input>,
  settings_ref_ix: Int,
  settings_policy: PolicyId,
  settings_token_name: AssetName,
) -> SettingsDatum {
  let settings_input = list.expect_at(reference_inputs, settings_ref_ix)
  expect
    has_nft_strict(
      settings_input.output.value,
      settings_policy,
      settings_token_name,
    )
  expect InlineDatum(datum) = settings_input.output.datum
  expect settings_datum: SettingsDatum = datum
  settings_datum
}

/// Validate a Propose or Apply continuation output at `out_ix`:
/// - full address equality with the spent input
/// - exact non-ADA asset preservation with lovelace >= input lovelace
/// - inline datum, no reference script
pub fn expect_continuation(
  inputs: List<Input>,
  outputs: List<Output>,
  own_ref: OutputReference,
  out_ix: Int,
) -> Data {
  expect Some(cont_output) = list.at(outputs, out_ix)
  expect Some(own_input) = find_input(inputs, own_ref)

  expect Output {
    address: cont_addr,
    value,
    datum: InlineDatum(cont_datum),
    reference_script: None,
  } = cont_output

  expect cont_addr == own_input.output.address
  expect match(value, own_input.output.value, >=)

  cont_datum
}
