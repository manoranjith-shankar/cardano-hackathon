//// Fixed-fee profile for one-shot CIP-113 issuance.

use aiken/collection/list
use cardano/address.{Address, Credential}
use cardano/assets.{AssetName, PolicyId, lovelace_of}
use cardano/certificate.{Certificate, RegisterCredential}
use cardano/transaction.{InlineDatum, OutputReference, Transaction}
use cip113/types.{OutputIndex, RefInput, parse_authenticated_registry_node}
use toolkit/issuance.{validate_action}
use toolkit/types.{IssuanceRedeemer, Issue, Register} as toolkit_types

pub type IssuanceFeeReceipt {
  policy_id: PolicyId,
}

validator issuance_fee_rule(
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
  fee_address: Address,
  fee_lovelace: Int,
) {
  withdraw(redeemer: IssuanceRedeemer, account: Credential, self: Transaction) {
    expect
      validate_action(
        settings_policy,
        settings_token_name,
        programmable_logic_base_cred,
        registry_node_cs,
        issuance_utxo,
        issuer_cred,
        asset_name,
        initial_supply,
        transfer_credential,
        disabled_credential,
        redeemer,
        account,
        self,
      )
    expect fee_lovelace > 0
    when redeemer is {
      Register { .. } -> True
      Issue { registry_proof, .. } -> {
        let node_output = when registry_proof is {
          RefInput { index } ->
            list.expect_at(self.reference_inputs, index).output
          OutputIndex { index } -> list.expect_at(self.outputs, index)
        }
        let node = parse_authenticated_registry_node(
          node_output,
          registry_node_cs,
        )
        let receipt: Data = IssuanceFeeReceipt { policy_id: node.key }
        list.any(
          self.outputs,
          fn(output) {
            output.address == fee_address && output.datum == InlineDatum(
              receipt,
            ) && lovelace_of(output.value) >= fee_lovelace
          },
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
