//// CIP-113 `transfer_logic_script` template for v1 toolkit instruments.
////
//// Resolves the instrument's policy ID and Settings binding from the
//// authenticated CIP-113 `RegistryNode`, loads `InstrumentConfig` from the
//// authenticated Settings UTxO, and enforces the composed mandatory rule
//// predicates in `RuleComposition`:
//// - Holder eligibility on relevant inputs and outputs
//// - Owner authorization on relevant inputs
//// - Custody containment at `programmable_logic_base_cred`
//// - Optional instrument-wide `transfer_start_time` gate

use aiken/collection/list
use cardano/address.{Credential}
use cardano/assets.{AssetName, PolicyId}
use cardano/certificate.{Certificate, RegisterCredential}
use cardano/transaction.{Transaction}
use cip113/types.{parse_authenticated_registry_node} as cip113_types
use toolkit/rules.{
  is_bound_to_settings, resolve_instrument_config, validate_transfer_rules,
}
use toolkit/types.{RuleComposition, TransferRuleRedeemer} as toolkit_types

validator transfer_rule(
  settings_policy: PolicyId,
  settings_token_name: AssetName,
  programmable_logic_base_cred: Credential,
  registry_node_cs: PolicyId,
  composition: RuleComposition,
) {
  withdraw(
    redeemer: TransferRuleRedeemer,
    account: Credential,
    self: Transaction,
  ) {
    let TransferRuleRedeemer { settings_ref_ix, registry_ref_ix } = redeemer

    let reg_ref = list.expect_at(self.reference_inputs, registry_ref_ix)
    let node = parse_authenticated_registry_node(reg_ref.output, registry_node_cs)

    expect node.transfer_logic_script == account
    expect is_bound_to_settings(node, settings_policy)

    let config =
      resolve_instrument_config(
        self.reference_inputs,
        settings_ref_ix,
        settings_policy,
        settings_token_name,
      )

    validate_transfer_rules(
      self,
      programmable_logic_base_cred,
      node.key,
      config,
      composition,
    )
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
