//// V1 Cardano Issuer Toolkit types and configuration validation.

use aiken/collection/list
use aiken/primitive/bytearray
use cardano/address.{Credential}
use cip113/types.{MintingRegistryProof, is_28_byte_credential}

/// Bounded maximum number of eligible holder credentials in v1 `InstrumentConfig`.
pub const max_eligible_holders: Int = 64

/// Typed instrument configuration stored inside `SettingsDatum.current`.
pub type InstrumentConfig {
  /// Bounded list of approved holder CIP-113 stake credentials.
  eligible_holders: List<Credential>,
  /// Issuer-authorized hash of the instrument's disclosure / terms document.
  terms_hash: ByteArray,
  /// Optional instrument-wide transfer start time (POSIX ms).
  transfer_start_time: Option<Int>,
}

/// Compile-time module composition selected when deploying an instrument's
/// `transfer_rule` validator. Every enabled predicate must pass on transfer.
pub type RuleComposition {
  /// Enforce sender and recipient membership in `InstrumentConfig.eligible_holders`.
  enforce_eligibility: Bool,
  /// Enforce `InstrumentConfig.transfer_start_time` (when `Some(t)`, `now >= t`).
  enforce_transfer_start_time: Bool,
}

/// Redeemer for the instrument `issuance_rule` withdraw-0 validator.
pub type IssuanceRedeemer {
  /// Authorize inserting this instrument's CIP-113 `RegistryNode` without
  /// minting tokens in the same transaction.
  Register { node_out_ix: Int }
  /// Authorize the one-shot initial issuance of `initial_supply` tokens.
  /// Supports both post-registration issuance (`RefInput`) and combined
  /// register-and-issue (`OutputIndex`).
  Issue { settings_ref_ix: Int, registry_proof: MintingRegistryProof }
}

/// Redeemer for the instrument `transfer_rule` withdraw-0 validator.
pub type TransferRuleRedeemer {
  /// Index of the authenticated Settings UTxO in `tx.reference_inputs`.
  settings_ref_ix: Int,
  /// Index of this asset's CIP-113 `RegistryNode` in `tx.reference_inputs`.
  registry_ref_ix: Int,
}

/// Validate an `InstrumentConfig` carried in `SettingsDatum.current` or `next`.
pub fn validate_instrument_config(data: Data) -> Bool {
  expect config: InstrumentConfig = data
  let valid_terms = bytearray.length(config.terms_hash) > 0
  let valid_start_time =
    when config.transfer_start_time is {
      Some(t) -> t >= 0
      None -> True
    }
  let valid_holders =
    list.length(config.eligible_holders) <= max_eligible_holders && list.all(
      config.eligible_holders,
      is_28_byte_credential,
    )
  and {
    valid_terms,
    valid_start_time,
    valid_holders,
  }
}
