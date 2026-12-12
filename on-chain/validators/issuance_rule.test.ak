use cardano/address.{Address, Credential, Pointer}
use cardano/assets.{from_asset, from_lovelace, merge}
use cardano/certificate.{RegisterCredential, UnregisterCredential}
use cardano/script_context.{ScriptContext, Spending}
use cardano/transaction.{Input, NoDatum, Output, OutputReference, Transaction}
use cip113/types.{OutputIndex, RefInput} as cip113_types
use issuance_rule
use settings/types.{SettingsDatum} as settings_types
use toolkit/fixtures.{
  alice_cred, alice_pkh, applier_pkh, asset_name, asset_policy_id, bob_cred,
  charlie_cred, default_config, disabled_rule_cred, empty_tx, issuance_rule_cred, issuance_utxo,
  issuer_cred, issuer_pkh, make_input, make_output, make_registry_node,
  make_registry_output, make_settings_output, other_utxo, plb_address, plb_cred,
  registry_node_cs, settings_policy_id, settings_token_name, transfer_rule_cred,
  wallet_address,
}
use toolkit/types.{Issue, Register} as toolkit_types

const initial_supply: Int = 1_000_000

const reg_ref: OutputReference =
  OutputReference {
    transaction_id: #"4444444444444444444444444444444444444444444444444444444444444444",
    output_index: 0,
  }

const settings_ref: OutputReference =
  OutputReference {
    transaction_id: #"5555555555555555555555555555555555555555555555555555555555555555",
    output_index: 0,
  }

fn settings_ref_input(policy_id: ByteArray) -> Input {
  let cfg: Data = default_config()
  let sd = SettingsDatum { current: cfg, next: None, next_apply: None }
  Input {
    output_reference: settings_ref,
    output: make_settings_output(policy_id, sd, 2_000_000),
  }
}

fn registry_node_output(
  policy_id: ByteArray,
  settings_pol: ByteArray,
  mint_cred: Credential,
) -> Output {
  let node =
    make_registry_node(
      policy_id,
      settings_pol,
      mint_cred,
      transfer_rule_cred,
    )
  make_registry_output(node, registry_node_cs)
}

fn valid_register_tx() -> Transaction {
  Transaction {
    ..empty_tx(),
    outputs: [
      registry_node_output(
        asset_policy_id,
        settings_policy_id,
        issuance_rule_cred,
      ),
    ],
    mint: from_asset(registry_node_cs, asset_policy_id, 1),
    extra_signatories: [issuer_pkh],
  }
}

fn valid_issue_ref_tx() -> Transaction {
  let reg_out =
    registry_node_output(
      asset_policy_id,
      settings_policy_id,
      issuance_rule_cred,
    )
  let alice_out =
    make_output(
      plb_address(alice_cred),
      merge(from_lovelace(2_000_000), from_asset(asset_policy_id, asset_name, 600_000)),
      NoDatum,
    )
  let bob_out =
    make_output(
      plb_address(bob_cred),
      merge(from_lovelace(2_000_000), from_asset(asset_policy_id, asset_name, 400_000)),
      NoDatum,
    )
  Transaction {
    ..empty_tx(),
    inputs: [
      make_input(
        issuance_utxo,
        wallet_address(issuer_pkh),
        from_lovelace(5_000_000),
        NoDatum,
      ),
    ],
    reference_inputs: [
      settings_ref_input(settings_policy_id),
      Input { output_reference: reg_ref, output: reg_out },
    ],
    outputs: [alice_out, bob_out],
    mint: from_asset(asset_policy_id, asset_name, initial_supply),
    extra_signatories: [issuer_pkh],
  }
}

test register_succeeds() {
  issuance_rule.issuance_rule.withdraw(
    settings_policy_id,
    settings_token_name,
    plb_cred,
    registry_node_cs,
    issuance_utxo,
    issuer_cred,
    asset_name,
    initial_supply,
    transfer_rule_cred,
    disabled_rule_cred,
    Register { node_out_ix: 0 },
    issuance_rule_cred,
    valid_register_tx(),
  )
}

test register_wrong_transfer_rule_fails() fail {
  issuance_rule.issuance_rule.withdraw(
    settings_policy_id,
    settings_token_name,
    plb_cred,
    registry_node_cs,
    issuance_utxo,
    issuer_cred,
    asset_name,
    initial_supply,
    disabled_rule_cred,
    disabled_rule_cred,
    Register { node_out_ix: 0 },
    issuance_rule_cred,
    valid_register_tx(),
  )
}

test register_wrong_issuer_fails() fail {
  let tx = Transaction { ..valid_register_tx(), extra_signatories: [applier_pkh] }
  issuance_rule.issuance_rule.withdraw(
    settings_policy_id,
    settings_token_name,
    plb_cred,
    registry_node_cs,
    issuance_utxo,
    issuer_cred,
    asset_name,
    initial_supply,
    transfer_rule_cred,
    disabled_rule_cred,
    Register { node_out_ix: 0 },
    issuance_rule_cred,
    tx,
  )
}

test register_wrong_settings_binding_fails() fail {
  let wrong_settings =
    #"99999999999999999999999999999999999999999999999999999999"
  let tx =
    Transaction {
      ..valid_register_tx(),
      outputs: [
        registry_node_output(asset_policy_id, wrong_settings, issuance_rule_cred),
      ],
    }
  issuance_rule.issuance_rule.withdraw(
    settings_policy_id,
    settings_token_name,
    plb_cred,
    registry_node_cs,
    issuance_utxo,
    issuer_cred,
    asset_name,
    initial_supply,
    transfer_rule_cred,
    disabled_rule_cred,
    Register { node_out_ix: 0 },
    issuance_rule_cred,
    tx,
  )
}

test register_with_token_mint_fails() fail {
  let base = valid_register_tx()
  let tx =
    Transaction {
      ..base,
      mint: merge(
        base.mint,
        from_asset(asset_policy_id, asset_name, initial_supply),
      ),
    }
  issuance_rule.issuance_rule.withdraw(
    settings_policy_id,
    settings_token_name,
    plb_cred,
    registry_node_cs,
    issuance_utxo,
    issuer_cred,
    asset_name,
    initial_supply,
    transfer_rule_cred,
    disabled_rule_cred,
    Register { node_out_ix: 0 },
    issuance_rule_cred,
    tx,
  )
}

test issue_via_ref_input_succeeds() {
  issuance_rule.issuance_rule.withdraw(
    settings_policy_id,
    settings_token_name,
    plb_cred,
    registry_node_cs,
    issuance_utxo,
    issuer_cred,
    asset_name,
    initial_supply,
    transfer_rule_cred,
    disabled_rule_cred,
    Issue { settings_ref_ix: 0, registry_proof: RefInput { index: 1 } },
    issuance_rule_cred,
    valid_issue_ref_tx(),
  )
}

test issue_via_output_index_succeeds() {
  let reg_out =
    registry_node_output(
      asset_policy_id,
      settings_policy_id,
      issuance_rule_cred,
    )
  let base = valid_issue_ref_tx()
  let tx =
    Transaction {
      ..base,
      reference_inputs: [settings_ref_input(settings_policy_id)],
      outputs: [reg_out, ..base.outputs],
      mint: merge(base.mint, from_asset(registry_node_cs, asset_policy_id, 1)),
    }
  issuance_rule.issuance_rule.withdraw(
    settings_policy_id,
    settings_token_name,
    plb_cred,
    registry_node_cs,
    issuance_utxo,
    issuer_cred,
    asset_name,
    initial_supply,
    transfer_rule_cred,
    disabled_rule_cred,
    Issue { settings_ref_ix: 0, registry_proof: OutputIndex { index: 0 } },
    issuance_rule_cred,
    tx,
  )
}

test issue_wrong_issuer_fails() fail {
  let tx =
    Transaction { ..valid_issue_ref_tx(), extra_signatories: [applier_pkh] }
  issuance_rule.issuance_rule.withdraw(
    settings_policy_id,
    settings_token_name,
    plb_cred,
    registry_node_cs,
    issuance_utxo,
    issuer_cred,
    asset_name,
    initial_supply,
    transfer_rule_cred,
    disabled_rule_cred,
    Issue { settings_ref_ix: 0, registry_proof: RefInput { index: 1 } },
    issuance_rule_cred,
    tx,
  )
}

test issue_repeat_mint_missing_utxo_fails() fail {
  let tx =
    Transaction {
      ..valid_issue_ref_tx(),
      inputs: [
        make_input(
          other_utxo,
          wallet_address(issuer_pkh),
          from_lovelace(5_000_000),
          NoDatum,
        ),
      ],
    }
  issuance_rule.issuance_rule.withdraw(
    settings_policy_id,
    settings_token_name,
    plb_cred,
    registry_node_cs,
    issuance_utxo,
    issuer_cred,
    asset_name,
    initial_supply,
    transfer_rule_cred,
    disabled_rule_cred,
    Issue { settings_ref_ix: 0, registry_proof: RefInput { index: 1 } },
    issuance_rule_cred,
    tx,
  )
}

test issue_wrong_supply_amount_fails() fail {
  let tx =
    Transaction {
      ..valid_issue_ref_tx(),
      mint: from_asset(asset_policy_id, asset_name, initial_supply + 1),
    }
  issuance_rule.issuance_rule.withdraw(
    settings_policy_id,
    settings_token_name,
    plb_cred,
    registry_node_cs,
    issuance_utxo,
    issuer_cred,
    asset_name,
    initial_supply,
    transfer_rule_cred,
    disabled_rule_cred,
    Issue { settings_ref_ix: 0, registry_proof: RefInput { index: 1 } },
    issuance_rule_cred,
    tx,
  )
}

test issue_wrong_asset_name_fails() fail {
  let tx =
    Transaction {
      ..valid_issue_ref_tx(),
      mint: from_asset(asset_policy_id, "WRONG_NAME", initial_supply),
    }
  issuance_rule.issuance_rule.withdraw(
    settings_policy_id,
    settings_token_name,
    plb_cred,
    registry_node_cs,
    issuance_utxo,
    issuer_cred,
    asset_name,
    initial_supply,
    transfer_rule_cred,
    disabled_rule_cred,
    Issue { settings_ref_ix: 0, registry_proof: RefInput { index: 1 } },
    issuance_rule_cred,
    tx,
  )
}

test issue_ineligible_recipient_fails() fail {
  let charlie_out =
    make_output(
      plb_address(charlie_cred),
      merge(
        from_lovelace(2_000_000),
        from_asset(asset_policy_id, asset_name, initial_supply),
      ),
      NoDatum,
    )
  let tx = Transaction { ..valid_issue_ref_tx(), outputs: [charlie_out] }
  issuance_rule.issuance_rule.withdraw(
    settings_policy_id,
    settings_token_name,
    plb_cred,
    registry_node_cs,
    issuance_utxo,
    issuer_cred,
    asset_name,
    initial_supply,
    transfer_rule_cred,
    disabled_rule_cred,
    Issue { settings_ref_ix: 0, registry_proof: RefInput { index: 1 } },
    issuance_rule_cred,
    tx,
  )
}

test issue_non_plb_custody_escape_fails() fail {
  let escaped_out =
    make_output(
      wallet_address(alice_pkh),
      merge(
        from_lovelace(2_000_000),
        from_asset(asset_policy_id, asset_name, initial_supply),
      ),
      NoDatum,
    )
  let tx = Transaction { ..valid_issue_ref_tx(), outputs: [escaped_out] }
  issuance_rule.issuance_rule.withdraw(
    settings_policy_id,
    settings_token_name,
    plb_cred,
    registry_node_cs,
    issuance_utxo,
    issuer_cred,
    asset_name,
    initial_supply,
    transfer_rule_cred,
    disabled_rule_cred,
    Issue { settings_ref_ix: 0, registry_proof: RefInput { index: 1 } },
    issuance_rule_cred,
    tx,
  )
}

test issue_missing_inline_stake_cred_fails() fail {
  let pointer_out =
    make_output(
      Address {
        payment_credential: plb_cred,
        stake_credential: Some(Pointer { slot_number: 1, transaction_index: 0, certificate_index: 0 }),
      },
      merge(
        from_lovelace(2_000_000),
        from_asset(asset_policy_id, asset_name, initial_supply),
      ),
      NoDatum,
    )
  let tx = Transaction { ..valid_issue_ref_tx(), outputs: [pointer_out] }
  issuance_rule.issuance_rule.withdraw(
    settings_policy_id,
    settings_token_name,
    plb_cred,
    registry_node_cs,
    issuance_utxo,
    issuer_cred,
    asset_name,
    initial_supply,
    transfer_rule_cred,
    disabled_rule_cred,
    Issue { settings_ref_ix: 0, registry_proof: RefInput { index: 1 } },
    issuance_rule_cred,
    tx,
  )
}

test issue_wrong_settings_nft_fails() fail {
  let wrong_settings =
    #"99999999999999999999999999999999999999999999999999999999"
  let reg_out =
    registry_node_output(
      asset_policy_id,
      settings_policy_id,
      issuance_rule_cred,
    )
  let tx =
    Transaction {
      ..valid_issue_ref_tx(),
      reference_inputs: [
        settings_ref_input(wrong_settings),
        Input { output_reference: reg_ref, output: reg_out },
      ],
    }
  issuance_rule.issuance_rule.withdraw(
    settings_policy_id,
    settings_token_name,
    plb_cred,
    registry_node_cs,
    issuance_utxo,
    issuer_cred,
    asset_name,
    initial_supply,
    transfer_rule_cred,
    disabled_rule_cred,
    Issue { settings_ref_ix: 0, registry_proof: RefInput { index: 1 } },
    issuance_rule_cred,
    tx,
  )
}

test issue_wrong_registry_node_settings_binding_fails() fail {
  let wrong_settings =
    #"99999999999999999999999999999999999999999999999999999999"
  let bad_reg_out =
    registry_node_output(asset_policy_id, wrong_settings, issuance_rule_cred)
  let tx =
    Transaction {
      ..valid_issue_ref_tx(),
      reference_inputs: [
        settings_ref_input(settings_policy_id),
        Input { output_reference: reg_ref, output: bad_reg_out },
      ],
    }
  issuance_rule.issuance_rule.withdraw(
    settings_policy_id,
    settings_token_name,
    plb_cred,
    registry_node_cs,
    issuance_utxo,
    issuer_cred,
    asset_name,
    initial_supply,
    transfer_rule_cred,
    disabled_rule_cred,
    Issue { settings_ref_ix: 0, registry_proof: RefInput { index: 1 } },
    issuance_rule_cred,
    tx,
  )
}

test publish_register_cred_succeeds() {
  issuance_rule.issuance_rule.publish(
    settings_policy_id,
    settings_token_name,
    plb_cred,
    registry_node_cs,
    issuance_utxo,
    issuer_cred,
    asset_name,
    initial_supply,
    transfer_rule_cred,
    disabled_rule_cred,
    "",
    RegisterCredential { credential: issuance_rule_cred, deposit: Never },
    empty_tx(),
  )
}

test publish_unregister_cred_fails() fail {
  issuance_rule.issuance_rule.publish(
    settings_policy_id,
    settings_token_name,
    plb_cred,
    registry_node_cs,
    issuance_utxo,
    issuer_cred,
    asset_name,
    initial_supply,
    transfer_rule_cred,
    disabled_rule_cred,
    "",
    UnregisterCredential { credential: issuance_rule_cred, refund: Never },
    empty_tx(),
  )
}

test publish_delegate_stake_pool_fails() fail {
  issuance_rule.issuance_rule.publish(
    settings_policy_id,
    settings_token_name,
    plb_cred,
    registry_node_cs,
    issuance_utxo,
    issuer_cred,
    asset_name,
    initial_supply,
    transfer_rule_cred,
    disabled_rule_cred,
    "",
    certificate.DelegateCredential {
      credential: issuance_rule_cred,
      delegate: certificate.DelegateBlockProduction {
        stake_pool: #"00000000000000000000000000000000000000000000000000000000",
      },
    },
    empty_tx(),
  )
}

test unsupported_purpose_else_fails() fail {
  let ctx =
    ScriptContext {
      transaction: empty_tx(),
      redeemer: "",
      info: Spending { output: issuance_utxo, datum: None },
    }
  issuance_rule.issuance_rule.else(
    settings_policy_id,
    settings_token_name,
    plb_cred,
    registry_node_cs,
    issuance_utxo,
    issuer_cred,
    asset_name,
    initial_supply,
    transfer_rule_cred,
    disabled_rule_cred,
    ctx,
  )
}
