//// Pluggable credential authorization adapted from IOG ContractsLibrary v0.2.0
//// (`input-output-hk/contracts-library-aiken`, Apache-2.0).

use aiken/collection/list
use aiken/collection/pairs
use aiken/crypto.{VerificationKeyHash}
use cardano/address.{Credential, Script, VerificationKey}
use cardano/assets.{Lovelace}

/// True iff `authorizer` is satisfied by the transaction:
/// - `VerificationKey(hash)` -> `hash` signed (`extra_signatories`)
/// - `Script(_)` -> a withdrawal for `authorizer` is present (withdraw-0)
pub fn is_authorized(
  authorizer: Credential,
  extra_signatories: List<VerificationKeyHash>,
  withdrawals: Pairs<Credential, Lovelace>,
) -> Bool {
  when authorizer is {
    VerificationKey(hash) -> list.has(extra_signatories, hash)
    Script(_) -> pairs.has_key(withdrawals, authorizer)
  }
}
