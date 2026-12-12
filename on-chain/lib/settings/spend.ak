//// Settings spend rules adapted from IOG ContractsLibrary v0.2.0
//// (`input-output-hk/contracts-library-aiken`, Apache-2.0), with `Close`
//// disabled for active instruments per `spec/issuer-toolkit.md`.

use aiken/interval.{Finite}
use cardano/address.{Credential}
use cardano/transaction.{OutputReference, Transaction}
use settings/authorization.{is_authorized}
use settings/types.{SettingsDatum}
use settings/utils.{expect_continuation}

/// Validate proposing a settings update.
///
/// Anchors the minimum `apply_delay` to the transaction's finite validity
/// upper bound so a proposal cannot be backdated before on-chain inclusion.
pub fn validate_propose(
  auth: Credential,
  apply_delay: Int,
  datum: Option<SettingsDatum>,
  out_ix: Int,
  own_ref: OutputReference,
  self: Transaction,
  validate_datum: fn(Data) -> Bool,
) -> Bool {
  let Transaction { inputs, outputs, validity_range, .. } = self

  expect apply_delay >= 0
  expect Finite(upper) = validity_range.upper_bound.bound_type

  expect Some(input_datum) = datum
  let SettingsDatum { current, .. } = input_datum

  let cont_datum = expect_continuation(inputs, outputs, own_ref, out_ix)

  let correct_datum = {
    expect cont_datum: SettingsDatum = cont_datum
    expect Some(next_data) = cont_datum.next
    expect Some(next_apply_time) = cont_datum.next_apply
    and {
      cont_datum.current == current,
      next_apply_time >= upper + apply_delay,
      validate_datum(next_data),
      next_data != current,
    }
  }

  and {
    is_authorized(auth, self.extra_signatories, self.withdrawals),
    correct_datum,
  }
}

/// Validate applying a pending proposal once `now >= next_apply`.
pub fn validate_apply(
  auth: Credential,
  datum: Option<SettingsDatum>,
  out_ix: Int,
  own_ref: OutputReference,
  self: Transaction,
  validate_datum: fn(Data) -> Bool,
) -> Bool {
  let Transaction { inputs, outputs, validity_range, .. } = self

  expect Finite(now) = validity_range.lower_bound.bound_type

  expect Some(input_datum) = datum
  let SettingsDatum { next, next_apply, .. } = input_datum

  expect Some(next_data) = next
  expect Some(next_apply_time) = next_apply
  let correct_apply_time = now >= next_apply_time

  let cont_datum = expect_continuation(inputs, outputs, own_ref, out_ix)

  let correct_datum = {
    let expected_datum: Data =
      SettingsDatum { current: next_data, next: None, next_apply: None }
    cont_datum == expected_datum && validate_datum(next_data)
  }

  and {
    is_authorized(auth, self.extra_signatories, self.withdrawals),
    correct_datum,
    correct_apply_time,
  }
}

/// Closing the Settings UTxO is permanently disabled for active instruments so
/// an operator cannot erase configuration state required by future transfers.
pub fn validate_close_disabled() -> Bool {
  False
}
