use aiken/interval
use cardano/address.{Address, Credential, Script}
use cardano/assets.{from_asset, from_lovelace, merge}
use cardano/certificate.{RegisterCredential, UnregisterCredential}
use cardano/script_context.{ScriptContext, Spending}
use cardano/transaction.{Input, NoDatum, OutputReference, Transaction}
use settings/types.{SettingsDatum} as settings_types
use toolkit/fixtures.{
  alice_cred, alice_pkh, asset_name, asset_policy_id, bob_cred, bob_pkh,
  charlie_cred, default_composition, default_config, empty_tx,
  issuance_rule_cred, make_input, make_output, make_registry_node,
  make_registry_output, make_settings_output, plb_address, plb_cred,
  registry_node_cs, settings_policy_id, settings_token_name, terms_hash_v2,
  transfer_rule_cred, wallet_address,
}
use toolkit/types.{InstrumentConfig, RuleComposition, TransferRuleRedeemer} as toolkit_types
use transfer_rule

const start_time: Int = 1_700_000_000_000

const holding_in_ref: OutputReference =
  OutputReference {
    transaction_id: #"6666666666666666666666666666666666666666666666666666666666666666",
    output_index: 0,
  }

const payment_in_ref: OutputReference =
  OutputReference {
    transaction_id: #"6666666666666666666666666666666666666666666666666666666666666666",
    output_index: 1,
  }

const settings_ref: OutputReference =
  OutputReference {
    transaction_id: #"7777777777777777777777777777777777777777777777777777777777777777",
    output_index: 0,
  }

const reg_ref: OutputReference =
  OutputReference {
    transaction_id: #"8888888888888888888888888888888888888888888888888888888888888888",
    output_index: 0,
  }

fn settings_ref_input(policy_id: ByteArray, cfg: InstrumentConfig) -> Input {
  let cfg_data: Data = cfg
  let sd = SettingsDatum { current: cfg_data, next: None, next_apply: None }
  Input {
    output_reference: settings_ref,
    output: make_settings_output(policy_id, sd, 2_000_000),
  }
}

fn registry_ref_input(
  policy_id: ByteArray,
  settings_pol: ByteArray,
  transfer_cred: Credential,
) -> Input {
  let node =
    make_registry_node(policy_id, settings_pol, issuance_rule_cred, transfer_cred)
  Input {
    output_reference: reg_ref,
    output: make_registry_output(node, registry_node_cs),
  }
}

fn valid_transfer_tx() -> Transaction {
  let holding_in =
    make_input(
      holding_in_ref,
      plb_address(alice_cred),
      merge(from_lovelace(2_000_000), from_asset(asset_policy_id, asset_name, 500)),
      NoDatum,
    )
  let buyer_payment_in =
    make_input(
      payment_in_ref,
      wallet_address(bob_pkh),
      from_lovelace(10_000_000),
      NoDatum,
    )
  let buyer_holding_out =
    make_output(
      plb_address(bob_cred),
      merge(from_lovelace(2_000_000), from_asset(asset_policy_id, asset_name, 500)),
      NoDatum,
    )
  let seller_payment_out =
    make_output(wallet_address(alice_pkh), from_lovelace(8_000_000), NoDatum)

  Transaction {
    ..empty_tx(),
    inputs: [holding_in, buyer_payment_in],
    reference_inputs: [
      settings_ref_input(settings_policy_id, default_config()),
      registry_ref_input(
        asset_policy_id,
        settings_policy_id,
        transfer_rule_cred,
      ),
    ],
    outputs: [buyer_holding_out, seller_payment_out],
    validity_range: interval.after(start_time),
    extra_signatories: [alice_pkh, bob_pkh],
  }
}

test transfer_eligible_with_time_gate_succeeds() {
  transfer_rule.transfer_rule.withdraw(
    settings_policy_id,
    settings_token_name,
    plb_cred,
    registry_node_cs,
    default_composition(),
    TransferRuleRedeemer { settings_ref_ix: 0, registry_ref_ix: 1 },
    transfer_rule_cred,
    valid_transfer_tx(),
  )
}

test transfer_partial_with_eligible_change_succeeds() {
  let base = valid_transfer_tx()
  let alice_change_out =
    make_output(
      plb_address(alice_cred),
      merge(from_lovelace(2_000_000), from_asset(asset_policy_id, asset_name, 200)),
      NoDatum,
    )
  let bob_out =
    make_output(
      plb_address(bob_cred),
      merge(from_lovelace(2_000_000), from_asset(asset_policy_id, asset_name, 300)),
      NoDatum,
    )
  let tx = Transaction { ..base, outputs: [bob_out, alice_change_out] }
  transfer_rule.transfer_rule.withdraw(
    settings_policy_id,
    settings_token_name,
    plb_cred,
    registry_node_cs,
    default_composition(),
    TransferRuleRedeemer { settings_ref_ix: 0, registry_ref_ix: 1 },
    transfer_rule_cred,
    tx,
  )
}

test transfer_without_time_gate_composition_succeeds_before_start() {
  let no_time_comp =
    RuleComposition {
      enforce_eligibility: True,
      enforce_transfer_start_time: False,
    }
  let tx =
    Transaction {
      ..valid_transfer_tx(),
      validity_range: interval.after(start_time - 1_000_000),
    }
  transfer_rule.transfer_rule.withdraw(
    settings_policy_id,
    settings_token_name,
    plb_cred,
    registry_node_cs,
    no_time_comp,
    TransferRuleRedeemer { settings_ref_ix: 0, registry_ref_ix: 1 },
    transfer_rule_cred,
    tx,
  )
}

test cross_issuer_same_buyer_accepted_in_a_rejected_in_b() {
  // Issuer A allows Bob; Issuer B allows only Alice and Charlie.
  let issuer_b_settings: ByteArray =
    #"99999999999999999999999999999999999999999999999999999999"
  let issuer_b_policy: ByteArray =
    #"77777777777777777777777777777777777777777777777777777777"
  let issuer_b_rule_cred =
    Script(#"88888888888888888888888888888888888888888888888888888888")
  let cfg_b =
    InstrumentConfig {
      eligible_holders: [alice_cred, charlie_cred],
      terms_hash: terms_hash_v2,
      transfer_start_time: None,
    }
  let tx_a_ok =
    transfer_rule.transfer_rule.withdraw(
      settings_policy_id,
      settings_token_name,
      plb_cred,
      registry_node_cs,
      default_composition(),
      TransferRuleRedeemer { settings_ref_ix: 0, registry_ref_ix: 1 },
      transfer_rule_cred,
      valid_transfer_tx(),
    )

  let tx_b =
    Transaction {
      ..empty_tx(),
      inputs: [
        make_input(
          holding_in_ref,
          plb_address(alice_cred),
          merge(
            from_lovelace(2_000_000),
            from_asset(issuer_b_policy, asset_name, 500),
          ),
          NoDatum,
        ),
      ],
      reference_inputs: [
        settings_ref_input(issuer_b_settings, cfg_b),
        registry_ref_input(
          issuer_b_policy,
          issuer_b_settings,
          issuer_b_rule_cred,
        ),
      ],
      outputs: [
        make_output(
          plb_address(bob_cred),
          merge(
            from_lovelace(2_000_000),
            from_asset(issuer_b_policy, asset_name, 500),
          ),
          NoDatum,
        ),
      ],
      extra_signatories: [alice_pkh],
    }

  tx_a_ok && !transfer_rule.transfer_rule.withdraw(
    issuer_b_settings,
    settings_token_name,
    plb_cred,
    registry_node_cs,
    RuleComposition {
      enforce_eligibility: True,
      enforce_transfer_start_time: False,
    },
    TransferRuleRedeemer { settings_ref_ix: 0, registry_ref_ix: 1 },
    issuer_b_rule_cred,
    tx_b,
  )
}

test transfer_ineligible_recipient_fails() fail {
  let base = valid_transfer_tx()
  let tx =
    Transaction {
      ..base,
      outputs: [
        make_output(
          plb_address(charlie_cred),
          merge(
            from_lovelace(2_000_000),
            from_asset(asset_policy_id, asset_name, 500),
          ),
          NoDatum,
        ),
      ],
    }
  transfer_rule.transfer_rule.withdraw(
    settings_policy_id,
    settings_token_name,
    plb_cred,
    registry_node_cs,
    default_composition(),
    TransferRuleRedeemer { settings_ref_ix: 0, registry_ref_ix: 1 },
    transfer_rule_cred,
    tx,
  )
}

test transfer_ineligible_sender_fails() fail {
  let base = valid_transfer_tx()
  let tx =
    Transaction {
      ..base,
      inputs: [
        make_input(
          holding_in_ref,
          plb_address(charlie_cred),
          merge(
            from_lovelace(2_000_000),
            from_asset(asset_policy_id, asset_name, 500),
          ),
          NoDatum,
        ),
      ],
      extra_signatories: [
        #"06060606060606060606060606060606060606060606060606060606",
      ],
    }
  transfer_rule.transfer_rule.withdraw(
    settings_policy_id,
    settings_token_name,
    plb_cred,
    registry_node_cs,
    default_composition(),
    TransferRuleRedeemer { settings_ref_ix: 0, registry_ref_ix: 1 },
    transfer_rule_cred,
    tx,
  )
}

test transfer_missing_owner_authorization_fails() fail {
  let tx = Transaction { ..valid_transfer_tx(), extra_signatories: [bob_pkh] }
  transfer_rule.transfer_rule.withdraw(
    settings_policy_id,
    settings_token_name,
    plb_cred,
    registry_node_cs,
    default_composition(),
    TransferRuleRedeemer { settings_ref_ix: 0, registry_ref_ix: 1 },
    transfer_rule_cred,
    tx,
  )
}

test transfer_early_before_start_time_fails() fail {
  let tx =
    Transaction {
      ..valid_transfer_tx(),
      validity_range: interval.after(start_time - 1),
    }
  transfer_rule.transfer_rule.withdraw(
    settings_policy_id,
    settings_token_name,
    plb_cred,
    registry_node_cs,
    default_composition(),
    TransferRuleRedeemer { settings_ref_ix: 0, registry_ref_ix: 1 },
    transfer_rule_cred,
    tx,
  )
}

test transfer_unbounded_lower_time_gate_fails() fail {
  let tx =
    Transaction {
      ..valid_transfer_tx(),
      validity_range: interval.everything,
    }
  transfer_rule.transfer_rule.withdraw(
    settings_policy_id,
    settings_token_name,
    plb_cred,
    registry_node_cs,
    default_composition(),
    TransferRuleRedeemer { settings_ref_ix: 0, registry_ref_ix: 1 },
    transfer_rule_cred,
    tx,
  )
}

test transfer_wrong_settings_nft_fails() fail {
  let wrong_settings: ByteArray =
    #"99999999999999999999999999999999999999999999999999999999"
  let base = valid_transfer_tx()
  let tx =
    Transaction {
      ..base,
      reference_inputs: [
        settings_ref_input(wrong_settings, default_config()),
        registry_ref_input(
          asset_policy_id,
          settings_policy_id,
          transfer_rule_cred,
        ),
      ],
    }
  transfer_rule.transfer_rule.withdraw(
    settings_policy_id,
    settings_token_name,
    plb_cred,
    registry_node_cs,
    default_composition(),
    TransferRuleRedeemer { settings_ref_ix: 0, registry_ref_ix: 1 },
    transfer_rule_cred,
    tx,
  )
}

test transfer_wrong_module_settings_binding_fails() fail {
  let wrong_settings: ByteArray =
    #"99999999999999999999999999999999999999999999999999999999"
  let base = valid_transfer_tx()
  let tx =
    Transaction {
      ..base,
      reference_inputs: [
        settings_ref_input(settings_policy_id, default_config()),
        registry_ref_input(asset_policy_id, wrong_settings, transfer_rule_cred),
      ],
    }
  transfer_rule.transfer_rule.withdraw(
    settings_policy_id,
    settings_token_name,
    plb_cred,
    registry_node_cs,
    default_composition(),
    TransferRuleRedeemer { settings_ref_ix: 0, registry_ref_ix: 1 },
    transfer_rule_cred,
    tx,
  )
}

test transfer_wrong_transfer_logic_binding_fails() fail {
  let other_rule =
    Script(#"13131313131313131313131313131313131313131313131313131313")
  let base = valid_transfer_tx()
  let tx =
    Transaction {
      ..base,
      reference_inputs: [
        settings_ref_input(settings_policy_id, default_config()),
        registry_ref_input(asset_policy_id, settings_policy_id, other_rule),
      ],
    }
  transfer_rule.transfer_rule.withdraw(
    settings_policy_id,
    settings_token_name,
    plb_cred,
    registry_node_cs,
    default_composition(),
    TransferRuleRedeemer { settings_ref_ix: 0, registry_ref_ix: 1 },
    transfer_rule_cred,
    tx,
  )
}

test transfer_non_plb_escape_fails() fail {
  let base = valid_transfer_tx()
  let tx =
    Transaction {
      ..base,
      outputs: [
        make_output(
          wallet_address(bob_pkh),
          merge(
            from_lovelace(2_000_000),
            from_asset(asset_policy_id, asset_name, 500),
          ),
          NoDatum,
        ),
      ],
    }
  transfer_rule.transfer_rule.withdraw(
    settings_policy_id,
    settings_token_name,
    plb_cred,
    registry_node_cs,
    default_composition(),
    TransferRuleRedeemer { settings_ref_ix: 0, registry_ref_ix: 1 },
    transfer_rule_cred,
    tx,
  )
}

test transfer_missing_inline_stake_cred_fails() fail {
  let base = valid_transfer_tx()
  let tx =
    Transaction {
      ..base,
      outputs: [
        make_output(
          Address { payment_credential: plb_cred, stake_credential: None },
          merge(
            from_lovelace(2_000_000),
            from_asset(asset_policy_id, asset_name, 500),
          ),
          NoDatum,
        ),
      ],
    }
  transfer_rule.transfer_rule.withdraw(
    settings_policy_id,
    settings_token_name,
    plb_cred,
    registry_node_cs,
    default_composition(),
    TransferRuleRedeemer { settings_ref_ix: 0, registry_ref_ix: 1 },
    transfer_rule_cred,
    tx,
  )
}

test transfer_no_relevant_input_fails() fail {
  let base = valid_transfer_tx()
  let tx =
    Transaction {
      ..base,
      inputs: [
        make_input(
          payment_in_ref,
          wallet_address(bob_pkh),
          from_lovelace(10_000_000),
          NoDatum,
        ),
      ],
    }
  transfer_rule.transfer_rule.withdraw(
    settings_policy_id,
    settings_token_name,
    plb_cred,
    registry_node_cs,
    default_composition(),
    TransferRuleRedeemer { settings_ref_ix: 0, registry_ref_ix: 1 },
    transfer_rule_cred,
    tx,
  )
}

test publish_register_cred_succeeds() {
  transfer_rule.transfer_rule.publish(
    settings_policy_id,
    settings_token_name,
    plb_cred,
    registry_node_cs,
    default_composition(),
    "",
    RegisterCredential { credential: transfer_rule_cred, deposit: Never },
    empty_tx(),
  )
}

test publish_unregister_cred_fails() fail {
  transfer_rule.transfer_rule.publish(
    settings_policy_id,
    settings_token_name,
    plb_cred,
    registry_node_cs,
    default_composition(),
    "",
    UnregisterCredential { credential: transfer_rule_cred, refund: Never },
    empty_tx(),
  )
}

test unsupported_purpose_else_fails() fail {
  let ctx =
    ScriptContext {
      transaction: empty_tx(),
      redeemer: "",
      info: Spending { output: holding_in_ref, datum: None },
    }
  transfer_rule.transfer_rule.else(
    settings_policy_id,
    settings_token_name,
    plb_cred,
    registry_node_cs,
    default_composition(),
    ctx,
  )
}
