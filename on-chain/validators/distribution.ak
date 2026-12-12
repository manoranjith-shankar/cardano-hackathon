use aiken/collection/list
use aiken/crypto.{VerificationKeyHash}
use cardano/address.{Address}
use cardano/assets.{PolicyId, from_asset, lovelace_of, merge, without_lovelace}
use cardano/transaction.{InlineDatum, Output, OutputReference, Transaction}
use toolkit/servicing.{
  Asset, Checkpoint, CheckpointId, after, before, checkpoint_at, exact_payout,
  max_holders, mints_marker, require_seed, state_input, weight_of,
}

const marker = #"646973747269627574696f6e"

pub type Withholding {
  holder: VerificationKeyHash,
  basis_points: Int,
}

pub type Terms {
  checkpoint: CheckpointId,
  administrator: VerificationKeyHash,
  payment: Asset,
  gross: Int,
  deadline: Int,
  reclaim: Address,
  withholding_address: Address,
  exclusions: List<VerificationKeyHash>,
  withholding: List<Withholding>,
}

pub type State {
  remaining: Int,
  claimed: List<VerificationKeyHash>,
  closed: Bool,
}

pub type Open {
  Open { output_ix: Int, checkpoint_ix: Int }
}

pub type Action {
  Claim {
    output_ix: Int,
    checkpoint_ix: Int,
    holder: VerificationKeyHash,
    recipient: Address,
  }
  Reclaim { output_ix: Int }
}

fn eligible_units(
  snapshot: Checkpoint,
  exclusions: List<VerificationKeyHash>,
) -> Int {
  list.foldl(
    snapshot.holders,
    0,
    fn(entry, total) {
      if list.has(exclusions, entry.holder) {
        total
      } else {
        total + entry.units
      }
    },
  )
}

fn has_state(out: Output, policy: PolicyId, terms: Terms, state: State) -> Bool {
  let expected: Data = state
  let nft = from_asset(policy, marker, 1)
  let tokens = if terms.payment.policy == #"" {
    expect lovelace_of(out.value) >= state.remaining
    nft
  } else {
    merge(
      nft,
      from_asset(terms.payment.policy, terms.payment.name, state.remaining),
    )
  }
  and {
    out.address == address.from_script(policy),
    without_lovelace(out.value) == tokens,
    out.datum == InlineDatum(expected),
    out.reference_script == None,
  }
}

validator distribution(seed: OutputReference, terms: Terms) {
  mint(action: Open, policy: PolicyId, tx: Transaction) {
    let Open { output_ix, checkpoint_ix } = action
    let snapshot = checkpoint_at(tx, checkpoint_ix, terms.checkpoint)
    expect
      list.has(tx.extra_signatories, terms.administrator) && snapshot.administrator == terms.administrator
    expect require_seed(tx, seed) && mints_marker(tx, policy, marker)
    expect terms.payment.policy != policy && terms.gross > 0
    expect terms.payment.policy != #"" || terms.payment.name == #""
    expect terms.deadline > snapshot.record_at && before(tx, terms.deadline)
    expect
      list.length(terms.exclusions) <= max_holders && list.length(
        terms.withholding,
      ) <= max_holders
    expect
      list.all(
        terms.withholding,
        fn(rule) {
          rule.basis_points >= 0 && rule.basis_points <= 10_000 && weight_of(
            snapshot,
            rule.holder,
          ) > 0
        },
      )
    expect eligible_units(snapshot, terms.exclusions) > 0
    has_state(
      list.expect_at(tx.outputs, output_ix),
      policy,
      terms,
      State { remaining: terms.gross, claimed: [], closed: False },
    )
  }

  spend(
    datum: Option<State>,
    action: Action,
    ref: OutputReference,
    tx: Transaction,
  ) {
    expect Some(state) = datum
    expect !state.closed
    let (input, policy) = state_input(tx, ref)
    expect has_state(input, policy, terms, state)
    let (output_ix, updated) = when action is {
      Claim { output_ix, checkpoint_ix, holder, recipient } -> {
        expect
          before(tx, terms.deadline) && list.has(tx.extra_signatories, holder)
        expect
          !list.has(terms.exclusions, holder) && !list.has(
            state.claimed,
            holder,
          )
        let snapshot = checkpoint_at(tx, checkpoint_ix, terms.checkpoint)
        let gross = terms.gross * weight_of(snapshot, holder) / eligible_units(
          snapshot,
          terms.exclusions,
        )
        expect gross > 0 && gross <= state.remaining
        let rate = when
          list.find(terms.withholding, fn(rule) { rule.holder == holder })
        is {
          Some(rule) -> rule.basis_points
          None -> 0
        }
        let withheld = gross * rate / 10_000
        expect
          exact_payout(tx, terms.payment, recipient, gross - withheld, ref, 0)
        expect
          exact_payout(
            tx,
            terms.payment,
            terms.withholding_address,
            withheld,
            ref,
            1,
          )
        (
          output_ix,
          State {
            ..state,
            remaining: state.remaining - gross,
            claimed: [holder, ..state.claimed],
          },
        )
      }
      Reclaim { output_ix } -> {
        expect
          list.has(tx.extra_signatories, terms.administrator) && after(
            tx,
            terms.deadline,
          )
        expect
          exact_payout(
            tx,
            terms.payment,
            terms.reclaim,
            state.remaining,
            ref,
            2,
          )
        (output_ix, State { ..state, remaining: 0, closed: True })
      }
    }
    let out = list.expect_at(tx.outputs, output_ix)
    let released_ada = if terms.payment.policy == #"" {
      state.remaining - updated.remaining
    } else {
      0
    }
    lovelace_of(out.value) + released_ada >= lovelace_of(input.value) && has_state(
      out,
      policy,
      terms,
      updated,
    )
  }

  else(_) {
    fail
  }
}
