//// Official CIP-113 programmable token types and registry-node helpers.
////
//// Field layouts match the Cardano Foundation CIP-113 reference
//// (`cardano-foundation/cip113-programmable-tokens`) so off-chain builders and
//// CIP-113 core validators share the exact CBOR / Plutus Data representation.

use aiken/collection/dict
use aiken/primitive/bytearray
use cardano/address.{Credential, Script, VerificationKey}
use cardano/assets.{Assets, PolicyId, quantity_of}
use cardano/transaction.{InlineDatum, Output}

/// Token name for the CIP-113 registry origin node NFT.
pub const origin_node_tn = #""

/// Origin node datum key.
pub const origin_node_key = #""

/// 30-byte sentinel `next` key for the final node in the sorted linked list.
pub const sentinel_next_key =
  #"ffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff"

/// Least-permission sentinel credential (used for `unfracking_logic_script`
/// when unfracking is forbidden for an asset).
pub const empty_vkey: Credential = VerificationKey(#"")

/// CIP-113 registry entry datum.
///
/// Field order is load-bearing and matches `lib/registry_node.ak` in the
/// official CIP-113 reference.
pub type RegistryNode {
  /// Currency symbol (policy ID) of the programmable token.
  key: ByteArray,
  /// Next policy ID in lexicographical order (`sentinel_next_key` for tail).
  next: ByteArray,
  /// Withdraw-0 credential invoked on registration and issuance.
  minting_logic_script: Credential,
  /// Withdraw-0 credential invoked on ordinary transfers (`TransferAct`).
  transfer_logic_script: Credential,
  /// Withdraw-0 credential invoked on third-party actions (`ThirdPartyAct`).
  third_party_logic_script: Credential,
  /// Withdraw-0 credential invoked on unfracking (`UnfrackingAct`), or `empty_vkey`.
  unfracking_logic_script: Credential,
  /// Optional 28-byte global-state NFT policy ID (bound to `settings_policy`).
  global_state_cs: ByteArray,
}

/// Per-policy registry proof carried in `IssuanceLogicRedeemer` and our
/// `IssuanceRedeemer`.
pub type MintingRegistryProof {
  RefInput { index: Int }
  OutputIndex { index: Int }
}

/// Extract the inline datum from an output or abort.
pub fn expect_inline_datum(output: Output) -> Data {
  expect InlineDatum(d) = output.datum
  d
}

/// True iff `haystack` contains any entry under `needle`.
pub fn has_currency_symbol(haystack: Assets, needle: PolicyId) -> Bool {
  assets.to_dict(haystack) |> dict.has_key(needle)
}

/// True iff `mint_value` contains any entry under `policy`, regardless of sign.
pub fn mint_has_policy(mint_value: Assets, policy: PolicyId) -> Bool {
  assets.to_dict(mint_value) |> dict.has_key(policy)
}

/// True iff `hash` is 28 bytes (standard Blake2b-224 credential/policy hash).
pub fn is_28_bytes(hash: ByteArray) -> Bool {
  bytearray.length(hash) == 28
}

/// True iff `cred` carries a 28-byte hash.
pub fn is_28_byte_credential(cred: Credential) -> Bool {
  when cred is {
    VerificationKey(hash) -> is_28_bytes(hash)
    Script(hash) -> is_28_bytes(hash)
  }
}

/// Parse and authenticate a CIP-113 `RegistryNode` output by verifying it
/// carries exactly one NFT under `(registry_node_cs, node.key)` where
/// `node.key` is a 28-byte policy ID.
pub fn parse_authenticated_registry_node(
  output: Output,
  registry_node_cs: PolicyId,
) -> RegistryNode {
  expect node: RegistryNode = expect_inline_datum(output)
  expect is_28_bytes(node.key)
  expect quantity_of(output.value, registry_node_cs, node.key) == 1
  node
}
