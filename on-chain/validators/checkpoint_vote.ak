use aiken/builtin
use aiken/collection/list
use aiken/crypto.{VerificationKeyHash, blake2b_256}
use aiken/primitive/bytearray
use cardano/assets.{PolicyId, lovelace_of}
use cardano/transaction.{InlineDatum, Output, OutputReference, Transaction}
use toolkit/servicing.{
  CheckpointId, after, before, checkpoint_at, marker_output, mints_marker,
  require_seed, state_input, weight_of,
}

const marker = #"62616c6c6f74"

pub type Terms {
  checkpoint: CheckpointId,
  administrator: VerificationKeyHash,
  proposal_hash: ByteArray,
  choices: Int,
  opens_at: Int,
  vote_deadline: Int,
  reveal_deadline: Option<Int>,
}

pub type Ballot {
  holder: VerificationKeyHash,
  commitment: Option<ByteArray>,
  choice: Option<Int>,
}

pub type State {
  closed: Bool,
  ballots: List<Ballot>,
  tallies: List<Int>,
}

pub type Commitment {
  poll: PolicyId,
  holder: VerificationKeyHash,
  choice: Int,
  salt: ByteArray,
}

pub type Open {
  Open { output_ix: Int, checkpoint_ix: Int }
}

pub type Action {
  Vote {
    output_ix: Int,
    checkpoint_ix: Int,
    holder: VerificationKeyHash,
    choice: Int,
  }
  Commit {
    output_ix: Int,
    checkpoint_ix: Int,
    holder: VerificationKeyHash,
    digest: ByteArray,
  }
  Reveal {
    output_ix: Int,
    checkpoint_ix: Int,
    holder: VerificationKeyHash,
    choice: Int,
    salt: ByteArray,
  }
  Close { output_ix: Int }
}

fn has_state(out: Output, policy: PolicyId, state: State) -> Bool {
  let expected: Data = state
  marker_output(out, policy, marker) && out.datum == InlineDatum(expected)
}

fn tally(state: State, records: List<Ballot>, choice: Int, units: Int) -> State {
  let (_, tallies) = list.foldr(
    state.tallies,
    (list.length(state.tallies) - 1, []),
    fn(count, acc) {
      let (index, rest) = acc
      (
        index - 1,
        [
          if index == choice {
            count + units
          } else {
            count
          },
          ..rest
        ],
      )
    },
  )
  State { ..state, ballots: records, tallies }
}

fn voting_weight(
  tx: Transaction,
  terms: Terms,
  ix: Int,
  holder: VerificationKeyHash,
) -> Int {
  expect list.has(tx.extra_signatories, holder)
  let weight = weight_of(checkpoint_at(tx, ix, terms.checkpoint), holder)
  expect weight > 0
  weight
}

validator checkpoint_vote(seed: OutputReference, terms: Terms) {
  mint(action: Open, policy: PolicyId, tx: Transaction) {
    let Open { output_ix, checkpoint_ix } = action
    let snapshot = checkpoint_at(tx, checkpoint_ix, terms.checkpoint)
    expect
      list.has(tx.extra_signatories, terms.administrator) && snapshot.administrator == terms.administrator
    expect require_seed(tx, seed) && mints_marker(tx, policy, marker)
    expect bytearray.length(terms.proposal_hash) == 32
    expect terms.choices >= 2 && terms.choices <= 8
    expect
      terms.opens_at >= snapshot.record_at && terms.vote_deadline > terms.opens_at && before(
        tx,
        terms.vote_deadline,
      )
    expect
      when terms.reveal_deadline is {
        Some(deadline) -> deadline > terms.vote_deadline
        None -> True
      }
    has_state(
      list.expect_at(tx.outputs, output_ix),
      policy,
      State {
        closed: False,
        ballots: [],
        tallies: list.repeat(0, terms.choices),
      },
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
    expect has_state(input, policy, state)
    let (output_ix, updated) = when action is {
      Vote { output_ix, checkpoint_ix, holder, choice } -> {
        expect
          terms.reveal_deadline == None && after(tx, terms.opens_at) && before(
            tx,
            terms.vote_deadline,
          )
        expect choice >= 0 && choice < terms.choices
        expect !list.any(state.ballots, fn(ballot) { ballot.holder == holder })
        let weight = voting_weight(tx, terms, checkpoint_ix, holder)
        let ballot = Ballot { holder, commitment: None, choice: Some(choice) }
        (output_ix, tally(state, [ballot, ..state.ballots], choice, weight))
      }
      Commit { output_ix, checkpoint_ix, holder, digest } -> {
        expect
          terms.reveal_deadline != None && after(tx, terms.opens_at) && before(
            tx,
            terms.vote_deadline,
          )
        expect bytearray.length(digest) == 32
        expect !list.any(state.ballots, fn(ballot) { ballot.holder == holder })
        expect voting_weight(tx, terms, checkpoint_ix, holder) > 0
        let ballot = Ballot { holder, commitment: Some(digest), choice: None }
        (output_ix, State { ..state, ballots: [ballot, ..state.ballots] })
      }
      Reveal { output_ix, checkpoint_ix, holder, choice, salt } -> {
        expect Some(deadline) = terms.reveal_deadline
        expect after(tx, terms.vote_deadline) && before(tx, deadline)
        expect
          choice >= 0 && choice < terms.choices && bytearray.length(salt) == 32
        expect Some(Ballot { commitment: Some(committed), choice: None, .. }) = list.find(
          state.ballots,
          fn(ballot) { ballot.holder == holder },
        )
        expect
          committed == blake2b_256(
            builtin.serialise_data(
              Commitment { poll: policy, holder, choice, salt },
            ),
          )
        let weight = voting_weight(tx, terms, checkpoint_ix, holder)
        let ballots = list.map(
          state.ballots,
          fn(ballot) {
            if ballot.holder == holder {
              Ballot { ..ballot, choice: Some(choice) }
            } else {
              ballot
            }
          },
        )
        (output_ix, tally(state, ballots, choice, weight))
      }
      Close { output_ix } -> {
        let deadline = when terms.reveal_deadline is {
          Some(deadline) -> deadline
          None -> terms.vote_deadline
        }
        expect after(tx, deadline)
        (output_ix, State { ..state, closed: True })
      }
    }
    let out = list.expect_at(tx.outputs, output_ix)
    lovelace_of(out.value) >= lovelace_of(input.value) && has_state(
      out,
      policy,
      updated,
    )
  }

  else(_) {
    fail
  }
}
