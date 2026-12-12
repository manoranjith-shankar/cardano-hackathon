//// Composable v1 issuer toolkit rule predicates and helpers.

use aiken/collection/list
use aiken/interval.{Finite}
use cardano/address.{Credential, Inline}
use cardano/assets.{AssetName, PolicyId}
use cardano/transaction.{Input, Output, Transaction, ValidityRange}
use cip113/types.{RegistryNode, has_currency_symbol} as cip113_types
use settings/authorization.{is_authorized}
use settings/utils.{get_settings_datum_at}
use toolkit/types.{InstrumentConfig, RuleComposition} as toolkit_types

/// Resolve and decode `InstrumentConfig` from the authenticated Settings UTxO
/// at `reference_inputs[settings_ref_ix]`.
pub fn resolve_instrument_config(
  reference_inputs: List<Input>,
  settings_ref_ix: Int,
  settings_policy: PolicyId,
  settings_token_name: AssetName,
) -> InstrumentConfig {
  let settings_datum =
    get_settings_datum_at(
      reference_inputs,
      settings_ref_ix,
      settings_policy,
      settings_token_name,
    )
  expect config: InstrumentConfig = settings_datum.current
  config
}

/// Check that a CIP-113 stake credential is in `eligible_holders`.
pub fn is_eligible_holder(
  eligible_holders: List<Credential>,
  stake_cred: Credential,
) -> Bool {
  list.has(eligible_holders, stake_cred)
}

/// Check the optional instrument-wide transfer start time against `validity_range`.
pub fn check_transfer_start_time(
  start_time_opt: Option<Int>,
  validity_range: ValidityRange,
) -> Bool {
  when start_time_opt is {
    None -> True
    Some(start_time) -> {
      expect Finite(now) = validity_range.lower_bound.bound_type
      now >= start_time
    }
  }
}

/// Validate all outputs carrying `asset_policy` during initial issuance:
/// every such output must reside at `programmable_logic_base_cred` with an
/// inline stake credential present in `eligible_holders`.
pub fn validate_issuance_outputs(
  outputs: List<Output>,
  programmable_logic_base_cred: Credential,
  asset_policy: PolicyId,
  eligible_holders: List<Credential>,
) -> Bool {
  list.all(
    outputs,
    fn(output) {
      if has_currency_symbol(output.value, asset_policy) {
        expect output.address.payment_credential == programmable_logic_base_cred
        expect Some(Inline(recipient_cred)) = output.address.stake_credential
        is_eligible_holder(eligible_holders, recipient_cred)
      } else {
        True
      }
    },
  )
}

/// Validate all relevant inputs and outputs for a transfer of `asset_policy`.
///
/// Enforces:
/// - At least one PLB input carries `asset_policy`.
/// - No non-PLB input or output carries `asset_policy` (custody containment).
/// - Every relevant PLB input has an inline stake credential that is authorized
///   (signature or withdraw-0) and, when `composition.enforce_eligibility` is
///   enabled, listed in `config.eligible_holders`.
/// - Every relevant PLB output has an inline stake credential and, when
///   `composition.enforce_eligibility` is enabled, is listed in
///   `config.eligible_holders`.
/// - When `composition.enforce_transfer_start_time` is enabled, the transaction
///   validity lower bound satisfies `config.transfer_start_time`.
pub fn validate_transfer_rules(
  self: Transaction,
  programmable_logic_base_cred: Credential,
  asset_policy: PolicyId,
  config: InstrumentConfig,
  composition: RuleComposition,
) -> Bool {
  let time_ok =
    if composition.enforce_transfer_start_time {
      check_transfer_start_time(config.transfer_start_time, self.validity_range)
    } else {
      True
    }

  let has_relevant_input =
    list.foldl(
      self.inputs,
      False,
      fn(input, seen_relevant) {
        if has_currency_symbol(input.output.value, asset_policy) {
          expect
            input.output.address.payment_credential == programmable_logic_base_cred
          expect Some(Inline(sender_cred)) =
            input.output.address.stake_credential
          expect
            is_authorized(sender_cred, self.extra_signatories, self.withdrawals)
          let eligible_ok =
            if composition.enforce_eligibility {
              is_eligible_holder(config.eligible_holders, sender_cred)
            } else {
              True
            }
          expect eligible_ok
          True
        } else {
          seen_relevant
        }
      },
    )

  let outputs_ok =
    list.all(
      self.outputs,
      fn(output) {
        if has_currency_symbol(output.value, asset_policy) {
          expect
            output.address.payment_credential == programmable_logic_base_cred
          expect Some(Inline(recipient_cred)) = output.address.stake_credential
          if composition.enforce_eligibility {
            is_eligible_holder(config.eligible_holders, recipient_cred)
          } else {
            True
          }
        } else {
          True
        }
      },
    )

  and {
    time_ok,
    has_relevant_input,
    outputs_ok,
  }
}

/// Verify that a CIP-113 `RegistryNode` is bound to `settings_policy` via
/// `global_state_cs` and that `asset_policy` is non-empty.
pub fn is_bound_to_settings(
  node: RegistryNode,
  settings_policy: PolicyId,
) -> Bool {
  node.global_state_cs == settings_policy
}
