use aiken/collection/list
use aiken/crypto.{VerificationKeyHash}
use aiken/math
use cardano/address.{Address, Credential}
use cardano/assets.{AssetName, PolicyId}
use cardano/transaction.{OutputReference}

pub const state_name = #"75736463782d73746f"

pub const settings_name = #"73657474696e6773"

pub const max_investors = 64

pub type Tier {
  capacity: Int,
  price: Int,
}

pub type Terms {
  instrument_policy: PolicyId,
  instrument_name: AssetName,
  payment_policy: PolicyId,
  payment_name: AssetName,
  base: Credential,
  registry_policy: PolicyId,
  settings_policy: PolicyId,
  administrator: VerificationKeyHash,
  reserve: VerificationKeyHash,
  treasury: Address,
  starts_at: Int,
  ends_at: Int,
  tiers: List<Tier>,
  minimum: Int,
  investor_limit: Int,
}

pub type Status {
  Draft
  Active
  Paused
  Finalized
}

pub type Investor {
  holder: VerificationKeyHash,
  paid: Int,
}

pub type State {
  status: Status,
  sold: Int,
  raised: Int,
  accredited: List<VerificationKeyHash>,
  investors: List<Investor>,
}

pub type Attach {
  Attach { state_ix: Int, registry_ix: Int }
}

pub type Action {
  Activate { state_ix: Int }
  Pause { state_ix: Int }
  Resume { state_ix: Int }
  SetAccredited { state_ix: Int, accredited: List<VerificationKeyHash> }
  Buy {
    state_ix: Int,
    buyer: VerificationKeyHash,
    quantity: Int,
    max_cost: Int,
    settings_ref_ix: Int,
  }
  Finalize { state_ix: Int }
  Sweep { state_ix: Int }
}

pub type Receipt {
  Receipt { state_input: OutputReference }
}

pub const initial: State =
  State { status: Draft, sold: 0, raised: 0, accredited: [], investors: [] }

pub fn capacity(tiers: List<Tier>) -> Int {
  list.foldl(tiers, 0, fn(tier, total) { total + tier.capacity })
}

pub fn cost(tiers: List<Tier>, sold: Int, quantity: Int) -> Int {
  let (_, total) = list.foldl(
    tiers,
    (0, 0),
    fn(tier, totals) {
      let (start, amount) = totals
      let end = start + tier.capacity
      let consumed = math.max(
        0,
        math.min(end, sold + quantity) - math.max(start, sold),
      )
      (end, amount + consumed * tier.price)
    },
  )
  total
}
