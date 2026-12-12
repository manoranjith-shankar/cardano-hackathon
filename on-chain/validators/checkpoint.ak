use aiken/collection/list
use aiken/crypto.{VerificationKeyHash}
use aiken/primitive/bytearray
use cardano/assets.{PolicyId}
use cardano/transaction.{InlineDatum, OutputReference, Transaction}
use cip113/types.{is_28_bytes}
use toolkit/servicing.{
  Checkpoint, Instrument, after, attach, authority_name, marker_output,
  max_holders, mints_marker, name_from_seed, require_seed,
}

pub type Mint {
  Register { output_ix: Int, registry_ix: Int }
  Publish { output_ix: Int, authority_ix: Int, seed: OutputReference }
}

validator checkpoint(
  authorization_seed: OutputReference,
  instrument: Instrument,
  administrator: VerificationKeyHash,
) {
  mint(action: Mint, policy: PolicyId, tx: Transaction) {
    expect list.has(tx.extra_signatories, administrator)
    when action is {
      Register { output_ix, registry_ix } -> {
        expect
          require_seed(tx, authorization_seed) && attach(
            instrument,
            registry_ix,
            tx,
          )
        let out = list.expect_at(tx.outputs, output_ix)
        let authority: Data = administrator
        mints_marker(tx, policy, authority_name) && marker_output(
          out,
          policy,
          authority_name,
        ) && out.datum == InlineDatum(authority)
      }
      Publish { output_ix, authority_ix, seed } -> {
        expect require_seed(tx, seed)
        let authority = list.expect_at(tx.reference_inputs, authority_ix).output
        expect marker_output(authority, policy, authority_name)
        let name = name_from_seed(seed)
        let out = list.expect_at(tx.outputs, output_ix)
        expect
          mints_marker(tx, policy, name) && marker_output(out, policy, name)
        expect InlineDatum(data) = out.datum
        expect snapshot: Checkpoint = data
        expect
          snapshot.instrument == instrument && snapshot.administrator == administrator
        expect snapshot.record_at >= 0 && after(tx, snapshot.record_at)
        expect bytearray.length(snapshot.block_hash) == 32
        expect
          list.length(snapshot.holders) > 0 && list.length(snapshot.holders) <= max_holders
        list.foldl(
          snapshot.holders,
          #"",
          fn(weight, previous) {
            expect is_28_bytes(weight.holder) && weight.units > 0
            expect bytearray.compare(weight.holder, previous) == Greater
            weight.holder
          },
        ) != #""
      }
    }
  }

  else(_) {
    fail
  }
}
