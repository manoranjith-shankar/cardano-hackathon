use aiken/collection/dict
use aiken/collection/list
use aiken/crypto.{VerificationKeyHash}
use cardano/address.{Address, Credential, Inline, Script, VerificationKey}
use cardano/assets.{
  AssetName, PolicyId, from_asset, lovelace_of, merge, quantity_of,
  without_lovelace,
}
use cardano/certificate.{Certificate, RegisterCredential}
use cardano/transaction.{
  InlineDatum, Output, OutputReference, Transaction, Withdraw,
}
use cip113/types.{
  MintingRegistryProof, OutputIndex, RefInput, parse_authenticated_registry_node,
}
use settings/authorization.{is_authorized}
use toolkit/issuance.{validate_action}
use toolkit/servicing.{
  Asset, after, exact_payout, mints_marker, require_seed, state_input,
}
use toolkit/types as issuer_types

const marker = #"726564656d7074696f6e"

pub type Repayment {
  due_at: Int,
  payment: Asset,
  unit_principal: Int,
}

pub type Fee {
  recipient: Address,
  lovelace: Int,
}

pub type FeeReceipt {
  FeeReceipt { policy: PolicyId }
}

pub type State {
  retired: Int,
}

pub type Fund {
  Fund { output_ix: Int }
  Cancel
}

pub type VaultSpend {
  Settle
  Unwind { recipient: Address }
}

pub type Action {
  Register { node_out_ix: Int }
  Issue { settings_ref_ix: Int, registry_proof: MintingRegistryProof }
  Retire {
    registry_ix: Int,
    ref: OutputReference,
    output_ix: Int,
    holder: VerificationKeyHash,
    quantity: Int,
    recipient: Address,
  }
}

fn has_state(
  output: Output,
  own_policy: PolicyId,
  retired: Int,
  supply: Int,
  repayment: Option<Repayment>,
) -> Bool {
  let nft = from_asset(own_policy, marker, 1)
  let expected = when repayment is {
    Some(terms) ->
      merge(
        nft,
        from_asset(
          terms.payment.policy,
          terms.payment.name,
          ( supply - retired ) * terms.unit_principal,
        ),
      )
    None -> nft
  }
  let datum: Data = State { retired }
  output.address == address.from_script(own_policy) && output.datum == InlineDatum(
    datum,
  ) && output.reference_script == None && without_lovelace(output.value) == expected
}

validator redeemable_issuance(
  settings_policy: PolicyId,
  settings_name: AssetName,
  base: Credential,
  registry_policy: PolicyId,
  issuance_seed: OutputReference,
  issuer: Credential,
  asset_name: AssetName,
  supply: Int,
  transfer: Credential,
  disabled: Credential,
  vault_seed: OutputReference,
  repayment: Option<Repayment>,
  fee: Option<Fee>,
) {
  mint(action: Fund, policy: PolicyId, tx: Transaction) {
    expect is_authorized(issuer, tx.extra_signatories, tx.withdrawals)
    when action is {
      Fund { output_ix } -> {
        expect require_seed(tx, vault_seed) && mints_marker(tx, policy, marker)
        expect supply > 0
        expect
          when repayment is {
            Some(terms) ->
              terms.due_at >= 0 && terms.payment.policy != #"" && terms.payment.policy != policy && terms.unit_principal > 0
            None -> True
          }
        has_state(
          list.expect_at(tx.outputs, output_ix),
          policy,
          0,
          supply,
          repayment,
        )
      }
      Cancel -> {
        expect require_seed(tx, issuance_seed)
        expect [Pair(name, amount)] = dict.to_pairs(
          assets.tokens(tx.mint, policy),
        )
        name == marker && amount == -1 && list.any(
          tx.inputs,
          fn(input) { has_state(input.output, policy, 0, supply, repayment) },
        )
      }
    }
  }

  withdraw(action: Action, account: Credential, tx: Transaction) {
    when action is {
      Register { node_out_ix } ->
        validate_action(
          settings_policy,
          settings_name,
          base,
          registry_policy,
          issuance_seed,
          issuer,
          asset_name,
          supply,
          transfer,
          disabled,
          issuer_types.Register { node_out_ix },
          account,
          tx,
        )
      Issue { settings_ref_ix, registry_proof } -> {
        expect Script(own_policy) = account
        expect
          list.any(
            tx.reference_inputs,
            fn(input) {
              has_state(input.output, own_policy, 0, supply, repayment)
            },
          )
        expect
          validate_action(
            settings_policy,
            settings_name,
            base,
            registry_policy,
            issuance_seed,
            issuer,
            asset_name,
            supply,
            transfer,
            disabled,
            issuer_types.Issue { settings_ref_ix, registry_proof },
            account,
            tx,
          )
        when fee is {
          None -> True
          Some(terms) -> {
            expect terms.lovelace > 0
            let registry_out = when registry_proof is {
              RefInput { index } ->
                list.expect_at(tx.reference_inputs, index).output
              OutputIndex { index } -> list.expect_at(tx.outputs, index)
            }
            let node = parse_authenticated_registry_node(
              registry_out,
              registry_policy,
            )
            let receipt: Data = FeeReceipt { policy: node.key }
            list.any(
              tx.outputs,
              fn(out) {
                out.address == terms.recipient && out.datum == InlineDatum(
                  receipt,
                ) && lovelace_of(out.value) >= terms.lovelace
              },
            )
          }
        }
      }
      Retire { registry_ix, ref, output_ix, holder, quantity, recipient } -> {
        expect Script(own_policy) = account
        expect list.has(tx.extra_signatories, holder) && quantity > 0
        let node = parse_authenticated_registry_node(
          list.expect_at(tx.reference_inputs, registry_ix).output,
          registry_policy,
        )
        expect
          node.minting_logic_script == account && node.global_state_cs == settings_policy
        expect [Pair(name, burned)] = dict.to_pairs(
          assets.tokens(tx.mint, node.key),
        )
        expect name == asset_name && burned == -quantity
        let owner = Address {
          payment_credential: base,
          stake_credential: Some(Inline(VerificationKey(holder))),
        }
        let spent = list.foldl(
          tx.inputs,
          0,
          fn(input, total) {
            let n = quantity_of(input.output.value, node.key, asset_name)
            expect n == 0 || input.output.address == owner
            total + n
          },
        )
        expect spent >= quantity
        expect
          list.foldl(
            tx.outputs,
            0,
            fn(out, total) {
              let n = quantity_of(out.value, node.key, asset_name)
              expect n == 0 || out.address == owner
              total + n
            },
          ) == spent - quantity
        let (input, state_policy) = state_input(tx, ref)
        expect state_policy == own_policy
        expect InlineDatum(data) = input.datum
        expect State { retired }: State = data
        expect
          retired >= 0 && retired + quantity <= supply && has_state(
            input,
            own_policy,
            retired,
            supply,
            repayment,
          )
        let out = list.expect_at(tx.outputs, output_ix)
        expect lovelace_of(out.value) >= lovelace_of(input.value)
        expect has_state(out, own_policy, retired + quantity, supply, repayment)
        when repayment is {
          None -> True
          Some(terms) ->
            after(tx, terms.due_at) && exact_payout(
              tx,
              terms.payment,
              recipient,
              quantity * terms.unit_principal,
              ref,
              0,
            )
        }
      }
    }
  }

  spend(
    _datum: Option<State>,
    action: VaultSpend,
    own: OutputReference,
    tx: Transaction,
  ) {
    let (input, policy) = state_input(tx, own)
    when action is {
      Settle -> {
        expect Some(Pair(_, data)) = list.find(
          tx.redeemers,
          fn(pair) { pair.1st == Withdraw(Script(policy)) },
        )
        expect Retire { ref, .. }: Action = data
        ref == own
      }
      Unwind { recipient } -> {
        expect has_state(input, policy, 0, supply, repayment)
        expect
          require_seed(tx, issuance_seed) && is_authorized(
            issuer,
            tx.extra_signatories,
            tx.withdrawals,
          )
        expect quantity_of(tx.mint, policy, marker) == -1
        expect
          exact_payout(
            tx,
            Asset { policy: #"", name: #"" },
            recipient,
            lovelace_of(input.value),
            own,
            2,
          )
        when repayment is {
          Some(terms) ->
            exact_payout(
              tx,
              terms.payment,
              recipient,
              supply * terms.unit_principal,
              own,
              1,
            )
          None -> True
        }
      }
    }
  }

  publish(_action: Data, certificate: Certificate, _tx: Transaction) {
    when certificate is {
      RegisterCredential { .. } -> True
      _ -> False
    }
  }

  else(_) {
    fail
  }
}
