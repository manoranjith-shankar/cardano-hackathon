//// Explicit CIP-113 deny-all rule script for unsupported action slots
//// (e.g. `third_party_logic_script` in v1 instruments where forced moves,
//// clawbacks, and unconstrained third-party custody actions are disallowed).
////
//// Satisfies CIP-113's 28-byte credential requirement on `RegistryInsert`
//// while rejecting every `withdraw` execution.

use cardano/address.{Credential}
use cardano/certificate.{Certificate, RegisterCredential}
use cardano/transaction.{Transaction}

validator disabled_rule(_purpose_tag: ByteArray) {
  withdraw(_redeemer: Data, _account: Credential, _self: Transaction) {
    False
  }

  publish(_redeemer: Data, cert: Certificate, _self: Transaction) {
    when cert is {
      RegisterCredential { .. } -> True
      _ -> False
    }
  }

  else(_) {
    fail
  }
}
