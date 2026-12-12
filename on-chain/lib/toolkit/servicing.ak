use aiken/builtin
use aiken/collection/list
use aiken/crypto.{VerificationKeyHash, blake2b_256}
use aiken/interval.{Finite}
use cardano/address.{Address, Script}
use cardano/assets.{
  AssetName, PolicyId, from_asset, has_nft_strict, quantity_of,
}
use cardano/transaction.{
  InlineDatum, Output, OutputReference, Transaction, find_input,
}
use cip113/types.{parse_authenticated_registry_node}

pub const authority_name = #"636865636b706f696e74"

pub const settings_name = #"73657474696e6773"

pub const max_holders = 64

pub type Instrument {
  policy: PolicyId,
  name: AssetName,
  registry: PolicyId,
  settings: PolicyId,
}

pub type Asset {
  policy: PolicyId,
  name: AssetName,
}

pub type Weight {
  holder: VerificationKeyHash,
  units: Int,
}

pub type Checkpoint {
  instrument: Instrument,
  administrator: VerificationKeyHash,
  record_at: Int,
  block_hash: ByteArray,
  holders: List<Weight>,
}

pub type CheckpointId {
  policy: PolicyId,
  name: AssetName,
}

pub type PayoutReceipt {
  PayoutReceipt { state_input: OutputReference, kind: Int }
}

pub fn attach(instrument: Instrument, registry_ix: Int, tx: Transaction) -> Bool {
  let registry = list.expect_at(tx.reference_inputs, registry_ix)
  let node = parse_authenticated_registry_node(
    registry.output,
    instrument.registry,
  )
  expect
    node.key == instrument.policy && node.global_state_cs == instrument.settings
  quantity_of(tx.mint, instrument.settings, settings_name) == 1 || list.any(
    tx.inputs,
    fn(input) {
      input.output.address == address.from_script(instrument.settings) && has_nft_strict(
        input.output.value,
        instrument.settings,
        settings_name,
      )
    },
  )
}

pub fn require_seed(tx: Transaction, seed: OutputReference) -> Bool {
  when find_input(tx.inputs, seed) is {
    Some(_) -> True
    None -> False
  }
}

pub fn name_from_seed(seed: OutputReference) -> AssetName {
  blake2b_256(builtin.serialise_data(seed))
}

pub fn mints_marker(tx: Transaction, policy: PolicyId, name: AssetName) -> Bool {
  assets.tokens(tx.mint, policy) == assets.tokens(
    from_asset(policy, name, 1),
    policy,
  )
}

pub fn marker_output(out: Output, policy: PolicyId, name: AssetName) -> Bool {
  out.address == address.from_script(policy) && has_nft_strict(
    out.value,
    policy,
    name,
  ) && out.reference_script == None
}

pub fn checkpoint_at(tx: Transaction, ix: Int, id: CheckpointId) -> Checkpoint {
  let reference = list.expect_at(tx.reference_inputs, ix)
  expect marker_output(reference.output, id.policy, id.name)
  expect InlineDatum(data) = reference.output.datum
  expect snapshot: Checkpoint = data
  snapshot
}

pub fn weight_of(snapshot: Checkpoint, holder: VerificationKeyHash) -> Int {
  when list.find(snapshot.holders, fn(weight) { weight.holder == holder }) is {
    Some(weight) -> weight.units
    None -> 0
  }
}

pub fn after(tx: Transaction, date: Int) -> Bool {
  expect Finite(start) = tx.validity_range.lower_bound.bound_type
  start >= date
}

pub fn before(tx: Transaction, date: Int) -> Bool {
  expect Finite(end) = tx.validity_range.upper_bound.bound_type
  end <= date
}

pub fn exact_payout(
  tx: Transaction,
  asset: Asset,
  destination: Address,
  amount: Int,
  ref: OutputReference,
  kind: Int,
) -> Bool {
  if amount == 0 {
    True
  } else {
    let tag: Data = PayoutReceipt { state_input: ref, kind }
    list.any(
      tx.outputs,
      fn(out) {
        out.address == destination && out.datum == InlineDatum(tag) && quantity_of(
          out.value,
          asset.policy,
          asset.name,
        ) == amount
      },
    )
  }
}

pub fn state_input(
  tx: Transaction,
  own_ref: OutputReference,
) -> (Output, PolicyId) {
  expect Some(input) = find_input(tx.inputs, own_ref)
  expect Script(policy) = input.output.address.payment_credential
  expect input.output.address == address.from_script(policy)
  (input.output, policy)
}
