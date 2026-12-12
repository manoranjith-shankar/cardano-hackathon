use aiken/collection/list
use aiken/crypto.{VerificationKeyHash}
use aiken/interval.{Finite}
use cardano/address.{Address, Credential, Inline, Script, VerificationKey}
use cardano/assets.{
  PolicyId, from_asset, has_nft_strict, lovelace_of, quantity_of,
  without_lovelace,
}
use cardano/certificate.{Certificate, RegisterCredential}
use cardano/transaction.{
  InlineDatum, Input, Output, OutputReference, Transaction, find_input,
}
use cip113/types.{
  is_28_bytes, mint_has_policy, parse_authenticated_registry_node,
}
use toolkit/rules.{is_eligible_holder, resolve_instrument_config}
use toolkit/usdcx_sale.{
  Action, Activate, Active, Attach, Buy, Draft, Finalize, Finalized, Investor,
  Pause, Paused, Receipt, Resume, SetAccredited, State, Sweep, Terms, capacity,
  cost, initial, max_investors, settings_name, state_name,
}

fn holding(base: Credential, owner: Credential) -> Address {
  Address { payment_credential: base, stake_credential: Some(Inline(owner)) }
}

fn amount(output: Output, terms: Terms) -> Int {
  quantity_of(output.value, terms.instrument_policy, terms.instrument_name)
}

fn state_output(output: Output, policy: PolicyId, state: State) -> Bool {
  let expected: Data = state
  and {
    output.address == address.from_script(policy),
    has_nft_strict(output.value, policy, state_name),
    output.datum == InlineDatum(expected),
    output.reference_script == None,
  }
}

fn token_inputs(inputs: List<Input>, escrow: Address, terms: Terms) -> Int {
  list.foldl(
    inputs,
    0,
    fn(input, total) {
      let quantity = amount(input.output, terms)
      if input.output.address == escrow {
        total + quantity
      } else {
        expect quantity == 0
        total
      }
    },
  )
}

fn token_outputs(outputs: List<Output>, recipient: Address, terms: Terms) -> Int {
  list.foldl(
    outputs,
    0,
    fn(output, total) {
      if output.address == recipient {
        total + amount(output, terms)
      } else {
        total
      }
    },
  )
}

fn record_purchase(
  state: State,
  buyer: VerificationKeyHash,
  quantity: Int,
  due: Int,
  limit: Int,
  minimum: Int,
) -> State {
  let paid = when
    list.find(state.investors, fn(investor) { investor.holder == buyer })
  is {
    Some(investor) -> investor.paid
    None -> 0
  }
  expect paid + due >= minimum
  expect list.has(state.accredited, buyer) || paid + due <= limit
  let others = list.filter(
    state.investors,
    fn(investor) { investor.holder != buyer },
  )
  expect list.length(others) < max_investors
  State {
    ..state,
    sold: state.sold + quantity,
    raised: state.raised + due,
    investors: [Investor { holder: buyer, paid: paid + due }, ..others],
  }
}

validator usdcx_sto(seed: OutputReference, terms: Terms) {
  mint(redeemer: Attach, policy: PolicyId, self: Transaction) {
    let Attach { state_ix, registry_ix } = redeemer
    expect Some(_) = find_input(self.inputs, seed)
    expect list.has(self.extra_signatories, terms.administrator)
    let registry = list.expect_at(self.reference_inputs, registry_ix)
    let instrument = parse_authenticated_registry_node(
      registry.output,
      terms.registry_policy,
    )
    expect instrument.key == terms.instrument_policy
    expect instrument.global_state_cs == terms.settings_policy
    expect
      quantity_of(self.mint, terms.settings_policy, settings_name) == 1 || list.any(
        self.inputs,
        fn(input) {
          input.output.address.payment_credential == Script(
            terms.settings_policy,
          ) && has_nft_strict(
            input.output.value,
            terms.settings_policy,
            settings_name,
          )
        },
      )
    expect
      assets.tokens(self.mint, policy) == assets.tokens(
        from_asset(policy, state_name, 1),
        policy,
      )
    expect
      is_28_bytes(terms.payment_policy) && terms.payment_name == #"5553444378" && terms.instrument_policy != terms.payment_policy
    expect is_28_bytes(terms.reserve)
    expect terms.starts_at >= 0 && terms.ends_at > terms.starts_at
    expect terms.minimum > 0 && terms.investor_limit >= 0
    expect list.length(terms.tiers) > 0 && list.length(terms.tiers) <= 16
    expect
      list.all(terms.tiers, fn(tier) { tier.capacity > 0 && tier.price > 0 })
    state_output(list.expect_at(self.outputs, state_ix), policy, initial)
  }

  spend(
    datum: Option<State>,
    action: Action,
    own_ref: OutputReference,
    self: Transaction,
  ) {
    expect Some(state) = datum
    expect Some(input) = find_input(self.inputs, own_ref)
    expect Script(policy) = input.output.address.payment_credential
    expect state_output(input.output, policy, state)
    expect !mint_has_policy(self.mint, terms.instrument_policy)
    let escrow = holding(terms.base, Script(policy))
    let inventory = token_inputs(self.inputs, escrow, terms)
    let manager = list.has(self.extra_signatories, terms.administrator)
    let remaining = capacity(terms.tiers) - state.sold
    let (out_ix, updated) = when action is {
      Activate { state_ix } -> {
        expect manager && state.status == Draft && inventory == 0
        expect
          list.any(
            self.reference_inputs,
            fn(reference) {
              reference.output.address == escrow && amount(
                reference.output,
                terms,
              ) == remaining
            },
          )
        (state_ix, State { ..state, status: Active })
      }
      Pause { state_ix } -> {
        expect manager && state.status == Active && inventory == 0
        (state_ix, State { ..state, status: Paused })
      }
      Resume { state_ix } -> {
        expect manager && state.status == Paused && inventory == 0
        (state_ix, State { ..state, status: Active })
      }
      SetAccredited { state_ix, accredited } -> {
        expect manager && state.status != Finalized && inventory == 0
        expect
          list.length(accredited) <= max_investors && list.all(
            accredited,
            is_28_bytes,
          )
        (state_ix, State { ..state, accredited })
      }
      Buy { state_ix, buyer, quantity, max_cost, settings_ref_ix } -> {
        expect state.status == Active && list.has(self.extra_signatories, buyer)
        let config = resolve_instrument_config(
          self.reference_inputs,
          settings_ref_ix,
          terms.settings_policy,
          settings_name,
        )
        expect
          is_eligible_holder(config.eligible_holders, VerificationKey(buyer))
        expect Finite(lower) = self.validity_range.lower_bound.bound_type
        expect Finite(upper) = self.validity_range.upper_bound.bound_type
        expect lower >= terms.starts_at && upper <= terms.ends_at
        expect inventory == remaining && quantity > 0 && quantity <= remaining
        let due = cost(terms.tiers, state.sold, quantity)
        expect due <= max_cost
        let receipt: Data = Receipt { state_input: own_ref }
        expect
          list.any(
            self.outputs,
            fn(out) {
              out.address == terms.treasury && out.datum == InlineDatum(receipt) && quantity_of(
                out.value,
                terms.payment_policy,
                terms.payment_name,
              ) == due
            },
          )
        expect
          token_outputs(self.outputs, escrow, terms) == inventory - quantity
        expect
          token_outputs(
            self.outputs,
            holding(terms.base, VerificationKey(buyer)),
            terms,
          ) == quantity
        (
          state_ix,
          record_purchase(
            state,
            buyer,
            quantity,
            due,
            terms.investor_limit,
            terms.minimum,
          ),
        )
      }
      Finalize { state_ix } -> {
        expect manager && state.status != Finalized
        if remaining != 0 {
          expect Finite(lower) = self.validity_range.lower_bound.bound_type
          expect lower >= terms.ends_at
        } else {
          Void
        }
        expect inventory == remaining || state.status == Draft
        expect
          token_outputs(
            self.outputs,
            holding(terms.base, VerificationKey(terms.reserve)),
            terms,
          ) == inventory
        (state_ix, State { ..state, status: Finalized })
      }
      Sweep { state_ix } -> {
        expect manager && state.status == Finalized && inventory > 0
        expect
          token_outputs(
            self.outputs,
            holding(terms.base, VerificationKey(terms.reserve)),
            terms,
          ) == inventory
        (state_ix, state)
      }
    }
    let output = list.expect_at(self.outputs, out_ix)
    expect lovelace_of(output.value) >= lovelace_of(input.output.value)
    state_output(output, policy, updated)
  }

  withdraw(_redeemer: Data, account: Credential, self: Transaction) {
    expect Script(policy) = account
    expect
      list.any(
        self.inputs,
        fn(input) {
          input.output.address == address.from_script(policy) && has_nft_strict(
            input.output.value,
            policy,
            state_name,
          )
        },
      )
    list.all(
      self.inputs,
      fn(input) {
        if input.output.address.stake_credential == Some(Inline(account)) {
          let quantity = amount(input.output, terms)
          input.output.address == holding(terms.base, account) && quantity > 0 && without_lovelace(
            input.output.value,
          ) == from_asset(
            terms.instrument_policy,
            terms.instrument_name,
            quantity,
          )
        } else {
          True
        }
      },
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
