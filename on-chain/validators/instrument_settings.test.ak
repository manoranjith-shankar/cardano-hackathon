use aiken/interval
use cardano/assets.{from_asset, from_lovelace, merge}
use cardano/script_context.{ScriptContext, Spending}
use cardano/transaction.{Input, OutputReference, Transaction}
use instrument_settings
use settings/types.{Apply, Burn, Close, Mint, Propose, SettingsDatum} as settings_types
use toolkit/fixtures.{
  alice_cred, applier_cred, applier_pkh, bob_cred, charlie_cred, default_config,
  empty_tx, make_input, make_settings_output, other_utxo, proposer_cred,
  proposer_pkh, seed_utxo, settings_policy_id, settings_token_name,
  terms_hash_v2, wallet_address,
}
use toolkit/types.{InstrumentConfig} as toolkit_types

const apply_delay: Int = 60_000

const proposal_upper: Int = 1_700_000_000_000

const settings_own_ref: OutputReference =
  OutputReference {
    transaction_id: #"3333333333333333333333333333333333333333333333333333333333333333",
    output_index: 0,
  }

fn updated_config() -> InstrumentConfig {
  InstrumentConfig {
    eligible_holders: [alice_cred, bob_cred, charlie_cred],
    terms_hash: terms_hash_v2,
    transfer_start_time: Some(1_700_000_000_000),
  }
}

fn valid_launch_tx() -> Transaction {
  let config_data: Data = default_config()
  let launch_datum =
    SettingsDatum { current: config_data, next: None, next_apply: None }
  Transaction {
    ..empty_tx(),
    inputs: [
      make_input(
        seed_utxo,
        wallet_address(applier_pkh),
        from_lovelace(5_000_000),
        transaction.NoDatum,
      ),
    ],
    outputs: [make_settings_output(settings_policy_id, launch_datum, 2_000_000)],
    mint: from_asset(settings_policy_id, settings_token_name, 1),
    extra_signatories: [applier_pkh],
  }
}

fn valid_propose_tx() -> (SettingsDatum, Transaction) {
  let current_data: Data = default_config()
  let next_data: Data = updated_config()
  let input_datum =
    SettingsDatum { current: current_data, next: None, next_apply: None }
  let cont_datum =
    SettingsDatum {
      current: current_data,
      next: Some(next_data),
      next_apply: Some(proposal_upper + apply_delay),
    }
  let own_out = make_settings_output(settings_policy_id, input_datum, 2_000_000)
  let cont_out = make_settings_output(settings_policy_id, cont_datum, 2_000_000)
  let tx =
    Transaction {
      ..empty_tx(),
      inputs: [Input { output_reference: settings_own_ref, output: own_out }],
      outputs: [cont_out],
      validity_range: interval.before(proposal_upper),
      extra_signatories: [proposer_pkh],
    }
  (input_datum, tx)
}

fn valid_apply_tx() -> (SettingsDatum, Transaction) {
  let current_data: Data = default_config()
  let next_data: Data = updated_config()
  let apply_at = proposal_upper + apply_delay
  let input_datum =
    SettingsDatum {
      current: current_data,
      next: Some(next_data),
      next_apply: Some(apply_at),
    }
  let cont_datum =
    SettingsDatum { current: next_data, next: None, next_apply: None }
  let own_out = make_settings_output(settings_policy_id, input_datum, 2_000_000)
  let cont_out = make_settings_output(settings_policy_id, cont_datum, 2_000_000)
  let tx =
    Transaction {
      ..empty_tx(),
      inputs: [Input { output_reference: settings_own_ref, output: own_out }],
      outputs: [cont_out],
      validity_range: interval.after(apply_at),
      extra_signatories: [applier_pkh],
    }
  (input_datum, tx)
}

test mint_launch_succeeds() {
  instrument_settings.instrument_settings.mint(
    seed_utxo,
    proposer_cred,
    applier_cred,
    apply_delay,
    settings_token_name,
    Mint { out_ix: 0 },
    settings_policy_id,
    valid_launch_tx(),
  )
}

test mint_launch_wrong_auth_fails() fail {
  let tx = Transaction { ..valid_launch_tx(), extra_signatories: [proposer_pkh] }
  instrument_settings.instrument_settings.mint(
    seed_utxo,
    proposer_cred,
    applier_cred,
    apply_delay,
    settings_token_name,
    Mint { out_ix: 0 },
    settings_policy_id,
    tx,
  )
}

test mint_launch_missing_seed_utxo_fails() fail {
  let tx =
    Transaction {
      ..valid_launch_tx(),
      inputs: [
        make_input(
          other_utxo,
          wallet_address(applier_pkh),
          from_lovelace(5_000_000),
          transaction.NoDatum,
        ),
      ],
    }
  instrument_settings.instrument_settings.mint(
    seed_utxo,
    proposer_cred,
    applier_cred,
    apply_delay,
    settings_token_name,
    Mint { out_ix: 0 },
    settings_policy_id,
    tx,
  )
}

test mint_launch_wrong_quantity_fails() fail {
  let tx =
    Transaction {
      ..valid_launch_tx(),
      mint: from_asset(settings_policy_id, settings_token_name, 2),
    }
  instrument_settings.instrument_settings.mint(
    seed_utxo,
    proposer_cred,
    applier_cred,
    apply_delay,
    settings_token_name,
    Mint { out_ix: 0 },
    settings_policy_id,
    tx,
  )
}

test mint_launch_invalid_empty_terms_fails() fail {
  let bad_cfg: Data =
    InstrumentConfig {
      eligible_holders: [alice_cred],
      terms_hash: #"",
      transfer_start_time: None,
    }
  let bad_datum =
    SettingsDatum { current: bad_cfg, next: None, next_apply: None }
  let tx =
    Transaction {
      ..valid_launch_tx(),
      outputs: [make_settings_output(settings_policy_id, bad_datum, 2_000_000)],
    }
  instrument_settings.instrument_settings.mint(
    seed_utxo,
    proposer_cred,
    applier_cred,
    apply_delay,
    settings_token_name,
    Mint { out_ix: 0 },
    settings_policy_id,
    tx,
  )
}

test mint_launch_negative_apply_delay_fails() fail {
  instrument_settings.instrument_settings.mint(
    seed_utxo,
    proposer_cred,
    applier_cred,
    -1,
    settings_token_name,
    Mint { out_ix: 0 },
    settings_policy_id,
    valid_launch_tx(),
  )
}

test mint_burn_disabled_fails() fail {
  let tx =
    Transaction {
      ..empty_tx(),
      mint: from_asset(settings_policy_id, settings_token_name, -1),
      extra_signatories: [applier_pkh],
    }
  instrument_settings.instrument_settings.mint(
    seed_utxo,
    proposer_cred,
    applier_cred,
    apply_delay,
    settings_token_name,
    Burn,
    settings_policy_id,
    tx,
  )
}

test propose_succeeds() {
  let (input_datum, tx) = valid_propose_tx()
  instrument_settings.instrument_settings.spend(
    seed_utxo,
    proposer_cred,
    applier_cred,
    apply_delay,
    settings_token_name,
    Some(input_datum),
    Propose { out_ix: 0 },
    settings_own_ref,
    tx,
  )
}

test propose_wrong_auth_fails() fail {
  let (input_datum, base_tx) = valid_propose_tx()
  let tx = Transaction { ..base_tx, extra_signatories: [applier_pkh] }
  instrument_settings.instrument_settings.spend(
    seed_utxo,
    proposer_cred,
    applier_cred,
    apply_delay,
    settings_token_name,
    Some(input_datum),
    Propose { out_ix: 0 },
    settings_own_ref,
    tx,
  )
}

test propose_insufficient_delay_fails() fail {
  let (input_datum, base_tx) = valid_propose_tx()
  let current_data: Data = default_config()
  let next_data: Data = updated_config()
  let early_cont_datum =
    SettingsDatum {
      current: current_data,
      next: Some(next_data),
      next_apply: Some(proposal_upper + apply_delay - 1),
    }
  let tx =
    Transaction {
      ..base_tx,
      outputs: [
        make_settings_output(settings_policy_id, early_cont_datum, 2_000_000),
      ],
    }
  instrument_settings.instrument_settings.spend(
    seed_utxo,
    proposer_cred,
    applier_cred,
    apply_delay,
    settings_token_name,
    Some(input_datum),
    Propose { out_ix: 0 },
    settings_own_ref,
    tx,
  )
}

test propose_unbounded_upper_fails() fail {
  let (input_datum, base_tx) = valid_propose_tx()
  let tx = Transaction { ..base_tx, validity_range: interval.everything }
  instrument_settings.instrument_settings.spend(
    seed_utxo,
    proposer_cred,
    applier_cred,
    apply_delay,
    settings_token_name,
    Some(input_datum),
    Propose { out_ix: 0 },
    settings_own_ref,
    tx,
  )
}

test propose_noop_same_config_fails() fail {
  let (input_datum, base_tx) = valid_propose_tx()
  let current_data: Data = default_config()
  let noop_datum =
    SettingsDatum {
      current: current_data,
      next: Some(current_data),
      next_apply: Some(proposal_upper + apply_delay),
    }
  let tx =
    Transaction {
      ..base_tx,
      outputs: [make_settings_output(settings_policy_id, noop_datum, 2_000_000)],
    }
  instrument_settings.instrument_settings.spend(
    seed_utxo,
    proposer_cred,
    applier_cred,
    apply_delay,
    settings_token_name,
    Some(input_datum),
    Propose { out_ix: 0 },
    settings_own_ref,
    tx,
  )
}

test propose_mutates_current_fails() fail {
  let (input_datum, base_tx) = valid_propose_tx()
  let next_data: Data = updated_config()
  let bad_datum =
    SettingsDatum {
      current: next_data,
      next: Some(next_data),
      next_apply: Some(proposal_upper + apply_delay),
    }
  let tx =
    Transaction {
      ..base_tx,
      outputs: [make_settings_output(settings_policy_id, bad_datum, 2_000_000)],
    }
  instrument_settings.instrument_settings.spend(
    seed_utxo,
    proposer_cred,
    applier_cred,
    apply_delay,
    settings_token_name,
    Some(input_datum),
    Propose { out_ix: 0 },
    settings_own_ref,
    tx,
  )
}

test propose_drops_lovelace_fails() fail {
  let (input_datum, base_tx) = valid_propose_tx()
  let current_data: Data = default_config()
  let next_data: Data = updated_config()
  let cont_datum =
    SettingsDatum {
      current: current_data,
      next: Some(next_data),
      next_apply: Some(proposal_upper + apply_delay),
    }
  let tx =
    Transaction {
      ..base_tx,
      outputs: [make_settings_output(settings_policy_id, cont_datum, 1_500_000)],
    }
  instrument_settings.instrument_settings.spend(
    seed_utxo,
    proposer_cred,
    applier_cred,
    apply_delay,
    settings_token_name,
    Some(input_datum),
    Propose { out_ix: 0 },
    settings_own_ref,
    tx,
  )
}

test propose_smuggles_extra_token_fails() fail {
  let (input_datum, base_tx) = valid_propose_tx()
  let current_data: Data = default_config()
  let next_data: Data = updated_config()
  let cont_datum =
    SettingsDatum {
      current: current_data,
      next: Some(next_data),
      next_apply: Some(proposal_upper + apply_delay),
    }
  let base_out = make_settings_output(settings_policy_id, cont_datum, 2_000_000)
  let smuggled_out =
    transaction.Output {
      ..base_out,
      value: merge(base_out.value, from_asset(settings_policy_id, "SMUGGLE", 1)),
    }
  let tx = Transaction { ..base_tx, outputs: [smuggled_out] }
  instrument_settings.instrument_settings.spend(
    seed_utxo,
    proposer_cred,
    applier_cred,
    apply_delay,
    settings_token_name,
    Some(input_datum),
    Propose { out_ix: 0 },
    settings_own_ref,
    tx,
  )
}

test apply_succeeds() {
  let (input_datum, tx) = valid_apply_tx()
  instrument_settings.instrument_settings.spend(
    seed_utxo,
    proposer_cred,
    applier_cred,
    apply_delay,
    settings_token_name,
    Some(input_datum),
    Apply { out_ix: 0 },
    settings_own_ref,
    tx,
  )
}

test apply_wrong_auth_fails() fail {
  let (input_datum, base_tx) = valid_apply_tx()
  let tx = Transaction { ..base_tx, extra_signatories: [proposer_pkh] }
  instrument_settings.instrument_settings.spend(
    seed_utxo,
    proposer_cred,
    applier_cred,
    apply_delay,
    settings_token_name,
    Some(input_datum),
    Apply { out_ix: 0 },
    settings_own_ref,
    tx,
  )
}

test apply_early_before_next_apply_fails() fail {
  let (input_datum, base_tx) = valid_apply_tx()
  let tx =
    Transaction {
      ..base_tx,
      validity_range: interval.after(proposal_upper + apply_delay - 1),
    }
  instrument_settings.instrument_settings.spend(
    seed_utxo,
    proposer_cred,
    applier_cred,
    apply_delay,
    settings_token_name,
    Some(input_datum),
    Apply { out_ix: 0 },
    settings_own_ref,
    tx,
  )
}

test apply_unbounded_lower_fails() fail {
  let (input_datum, base_tx) = valid_apply_tx()
  let tx = Transaction { ..base_tx, validity_range: interval.everything }
  instrument_settings.instrument_settings.spend(
    seed_utxo,
    proposer_cred,
    applier_cred,
    apply_delay,
    settings_token_name,
    Some(input_datum),
    Apply { out_ix: 0 },
    settings_own_ref,
    tx,
  )
}

test spend_close_disabled_fails() fail {
  let (input_datum, base_tx) = valid_apply_tx()
  let tx =
    Transaction {
      ..base_tx,
      outputs: [],
      mint: from_asset(settings_policy_id, settings_token_name, -1),
      extra_signatories: [applier_pkh],
    }
  instrument_settings.instrument_settings.spend(
    seed_utxo,
    proposer_cred,
    applier_cred,
    apply_delay,
    settings_token_name,
    Some(input_datum),
    Close,
    settings_own_ref,
    tx,
  )
}

test unsupported_purpose_else_fails() fail {
  let ctx =
    ScriptContext {
      transaction: empty_tx(),
      redeemer: "",
      info: Spending { output: settings_own_ref, datum: None },
    }
  instrument_settings.instrument_settings.else(
    seed_utxo,
    proposer_cred,
    applier_cred,
    apply_delay,
    settings_token_name,
    ctx,
  )
}
