//// CIP-113 `minting_logic_script` template for v1 toolkit instruments.
////
//// Enforces:
//// - Configured `issuer_cred` authorization (`VerificationKey` or `Script`)
//// - One-shot initial issuance consuming `issuance_utxo`
//// - Exact `asset_name` and `initial_supply`
//// - Authenticated CIP-113 `RegistryNode` <-> `settings_policy` binding
//// - Initial recipient custody at `programmable_logic_base_cred` and
////   eligibility against `InstrumentConfig.eligible_holders` in Settings

use aiken/collection/dict
use aiken/collection/list
use cardano/address.{Credential}
use cardano/assets.{AssetName, PolicyId, quantity_of}
use cardano/certificate.{Certificate, RegisterCredential}
use cardano/transaction.{OutputReference, Transaction, find_input}
use cip113/types.{
  OutputIndex, RefInput, mint_has_policy, parse_authenticated_registry_node,
} as cip113_types
use settings/authorization.{is_authorized}
use toolkit/rules.{
  is_bound_to_settings, resolve_instrument_config, validate_issuance_outputs,
}
use toolkit/types.{IssuanceRedeemer, Issue, Register} as toolkit_types

validator issuance_rule(
  settings_policy: PolicyId,
  settings_token_name: AssetName,
  programmable_logic_base_cred: Credential,
  registry_node_cs: PolicyId,
  issuance_utxo: OutputReference,
  issuer_cred: Credential,
  asset_name: AssetName,
  initial_supply: Int,
  transfer_credential: Credential,
  disabled_credential: Credential,
) {
  withdraw(redeemer: IssuanceRedeemer, account: Credential, self: Transaction) {
    expect is_authorized(issuer_cred, self.extra_signatories, self.withdrawals)

    when redeemer is {
      Register { node_out_ix } -> {
        let node_output = list.expect_at(self.outputs, node_out_ix)
        let node =
          parse_authenticated_registry_node(node_output, registry_node_cs)
        and {
          node.minting_logic_script == account,
          is_bound_to_settings(node, settings_policy),
          node.transfer_logic_script == transfer_credential,
          node.third_party_logic_script == disabled_credential,
          node.unfracking_logic_script == cip113_types.empty_vkey,
          quantity_of(self.mint, registry_node_cs, node.key) == 1,
          !mint_has_policy(self.mint, node.key),
        }
      }

      Issue { settings_ref_ix, registry_proof } -> {
        expect initial_supply > 0
        expect Some(_) = find_input(self.inputs, issuance_utxo)

        let node_output =
          when registry_proof is {
            RefInput { index } ->
              list.expect_at(self.reference_inputs, index).output
            OutputIndex { index } -> list.expect_at(self.outputs, index)
          }

        let node =
          parse_authenticated_registry_node(node_output, registry_node_cs)
        expect node.minting_logic_script == account
        expect is_bound_to_settings(node, settings_policy)
        expect node.transfer_logic_script == transfer_credential
        expect node.third_party_logic_script == disabled_credential
        expect node.unfracking_logic_script == cip113_types.empty_vkey

        expect [Pair(minted_name, minted_qty)] =
          self.mint
            |> assets.tokens(node.key)
            |> dict.to_pairs()
        expect minted_name == asset_name && minted_qty == initial_supply

        let config =
          resolve_instrument_config(
            self.reference_inputs,
            settings_ref_ix,
            settings_policy,
            settings_token_name,
          )

        validate_issuance_outputs(
          self.outputs,
          programmable_logic_base_cred,
          node.key,
          config.eligible_holders,
        )
      }
    }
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
