use aiken/collection/list
use aiken/crypto.{VerificationKeyHash}
use aiken/interval.{Finite}
use aiken/math
use cardano/address.{Address, Credential, Inline, Script, VerificationKey}
use cardano/assets.{
  PolicyId, from_asset, lovelace_of, quantity_of, without_lovelace,
}
use cardano/certificate.{Certificate, RegisterCredential}
use cardano/transaction.{InlineDatum, Output, OutputReference, Transaction}
use cip113/types.{is_28_bytes, mint_has_policy}
use toolkit/servicing.{
  Instrument, attach, marker_output, mints_marker, require_seed, state_input,
}

const marker = #"76657374696e67"

pub type Terms {
  instrument: Instrument,
  base: Credential,
  administrator: VerificationKeyHash,
  beneficiary: VerificationKeyHash,
  reserve: VerificationKeyHash,
  amount: Int,
  start: Int,
  cliff: Int,
  end: Int,
  revocable: Bool,
}

pub type State {
  released: Int,
  closed: Bool,
}

pub type Open {
  Open { output_ix: Int, registry_ix: Int }
}

pub type Action {
  Release { output_ix: Int, quantity: Int }
  Revoke { output_ix: Int }
}

fn holding(terms: Terms, owner: Credential) -> Address {
  Address {
    payment_credential: terms.base,
    stake_credential: Some(Inline(owner)),
  }
}

fn amount(out: Output, terms: Terms) -> Int {
  quantity_of(out.value, terms.instrument.policy, terms.instrument.name)
}

fn amount_to(tx: Transaction, terms: Terms, destination: Address) -> Int {
  list.foldl(
    tx.outputs,
    0,
    fn(out, total) {
      if out.address == destination {
        total + amount(out, terms)
      } else {
        total
      }
    },
  )
}

fn has_state(out: Output, policy: PolicyId, state: State) -> Bool {
  let expected: Data = state
  marker_output(out, policy, marker) && out.datum == InlineDatum(expected)
}

fn vested_at(terms: Terms, now: Int) -> Int {
  if now < terms.cliff {
    0
  } else {
    terms.amount * ( math.min(now, terms.end) - terms.start ) / (
      terms.end - terms.start
    )
  }
}

validator instrument_vesting(seed: OutputReference, terms: Terms) {
  mint(action: Open, policy: PolicyId, tx: Transaction) {
    let Open { output_ix, registry_ix } = action
    expect list.has(tx.extra_signatories, terms.administrator)
    expect require_seed(tx, seed) && mints_marker(tx, policy, marker)
    expect attach(terms.instrument, registry_ix, tx)
    expect terms.amount > 0 && terms.start >= 0 && terms.end > terms.start
    expect terms.cliff >= terms.start && terms.cliff <= terms.end
    expect
      is_28_bytes(terms.beneficiary) && is_28_bytes(terms.reserve) && terms.beneficiary != terms.reserve
    has_state(
      list.expect_at(tx.outputs, output_ix),
      policy,
      State { released: 0, closed: False },
    )
  }

  spend(
    datum: Option<State>,
    action: Action,
    ref: OutputReference,
    tx: Transaction,
  ) {
    expect Some(state) = datum
    expect !state.closed && !mint_has_policy(tx.mint, terms.instrument.policy)
    let (input, policy) = state_input(tx, ref)
    expect has_state(input, policy, state)
    let escrow = holding(terms, Script(policy))
    let beneficiary = holding(terms, VerificationKey(terms.beneficiary))
    let reserve = holding(terms, VerificationKey(terms.reserve))
    let remaining = terms.amount - state.released
    let spent = list.foldl(
      tx.inputs,
      0,
      fn(item, total) {
        let quantity = amount(item.output, terms)
        expect quantity == 0 || item.output.address == escrow
        total + quantity
      },
    )
    expect spent == remaining && remaining > 0
    let (ix, next) = when action is {
      Release { output_ix, quantity } -> {
        expect Finite(lower) = tx.validity_range.lower_bound.bound_type
        let vested = vested_at(terms, lower)
        expect list.has(tx.extra_signatories, terms.beneficiary)
        expect quantity > 0 && quantity <= vested - state.released
        expect
          amount_to(tx, terms, beneficiary) == quantity && amount_to(
            tx,
            terms,
            escrow,
          ) == remaining - quantity
        (
          output_ix,
          State {
            released: state.released + quantity,
            closed: remaining == quantity,
          },
        )
      }
      Revoke { output_ix } -> {
        expect Finite(upper) = tx.validity_range.upper_bound.bound_type
        let vested = vested_at(terms, upper)
        expect
          terms.revocable && list.has(tx.extra_signatories, terms.administrator)
        expect amount_to(tx, terms, beneficiary) == vested - state.released
        expect amount_to(tx, terms, reserve) == terms.amount - vested
        (output_ix, State { released: vested, closed: True })
      }
    }
    let out = list.expect_at(tx.outputs, ix)
    lovelace_of(out.value) >= lovelace_of(input.value) && has_state(
      out,
      policy,
      next,
    )
  }

  withdraw(_action: Data, account: Credential, tx: Transaction) {
    expect Script(policy) = account
    expect
      list.any(
        tx.inputs,
        fn(input) { marker_output(input.output, policy, marker) },
      )
    list.all(
      tx.inputs,
      fn(input) {
        when input.output.address.stake_credential is {
          Some(Inline(owner)) ->
            if owner == account {
              let quantity = amount(input.output, terms)
              input.output.address == holding(terms, account) && quantity > 0 && without_lovelace(
                input.output.value,
              ) == from_asset(
                terms.instrument.policy,
                terms.instrument.name,
                quantity,
              )
            } else {
              True
            }
          _ -> True
        }
      },
    )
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
