//// Shared deterministic fixtures for v1 toolkit Aiken unit tests.

use cardano/address.{Address, Credential, Inline, Script, VerificationKey}
use cardano/assets.{AssetName, PolicyId, from_asset, from_lovelace, merge}
use cardano/transaction.{
  Datum, InlineDatum, Input, Output, OutputReference, Transaction, placeholder,
}
use cip113/types.{RegistryNode, sentinel_next_key} as cip113_types
use settings/types.{SettingsDatum} as settings_types
use toolkit/types.{InstrumentConfig, RuleComposition} as toolkit_types

pub const seed_tx_id =
  #"1111111111111111111111111111111111111111111111111111111111111111"

pub const issuance_tx_id =
  #"2222222222222222222222222222222222222222222222222222222222222222"

pub const settings_policy_id: PolicyId =
  #"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"

pub const settings_token_name: AssetName = "INSTRUMENT_SETTINGS"

pub const plb_script_hash =
  #"bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb"

pub const plb_cred: Credential = Script(plb_script_hash)

pub const registry_node_cs: PolicyId =
  #"cccccccccccccccccccccccccccccccccccccccccccccccccccccccc"

pub const asset_policy_id: PolicyId =
  #"dddddddddddddddddddddddddddddddddddddddddddddddddddddddd"

pub const asset_name: AssetName = "RWA_SHARE_V1"

pub const issuance_rule_hash =
  #"eeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee"

pub const issuance_rule_cred: Credential = Script(issuance_rule_hash)

pub const transfer_rule_hash =
  #"ffffffffffffffffffffffffffffffffffffffffffffffffffffffff"

pub const transfer_rule_cred: Credential = Script(transfer_rule_hash)

pub const disabled_rule_hash =
  #"12121212121212121212121212121212121212121212121212121212"

pub const disabled_rule_cred: Credential = Script(disabled_rule_hash)

pub const issuer_pkh =
  #"01010101010101010101010101010101010101010101010101010101"

pub const proposer_pkh =
  #"02020202020202020202020202020202020202020202020202020202"

pub const applier_pkh =
  #"03030303030303030303030303030303030303030303030303030303"

pub const alice_pkh =
  #"04040404040404040404040404040404040404040404040404040404"

pub const bob_pkh =
  #"05050505050505050505050505050505050505050505050505050505"

pub const charlie_pkh =
  #"06060606060606060606060606060606060606060606060606060606"

pub const issuer_cred: Credential = VerificationKey(issuer_pkh)

pub const proposer_cred: Credential = VerificationKey(proposer_pkh)

pub const applier_cred: Credential = VerificationKey(applier_pkh)

pub const alice_cred: Credential = VerificationKey(alice_pkh)

pub const bob_cred: Credential = VerificationKey(bob_pkh)

pub const charlie_cred: Credential = VerificationKey(charlie_pkh)

pub const terms_hash_v1 =
  #"abcdef0123456789abcdef0123456789abcdef0123456789abcdef0123456789"

pub const terms_hash_v2 =
  #"9999999999999999999999999999999999999999999999999999999999999999"

pub const seed_utxo = OutputReference { transaction_id: seed_tx_id, output_index: 0 }

pub const issuance_utxo =
  OutputReference { transaction_id: issuance_tx_id, output_index: 0 }

pub const other_utxo =
  OutputReference { transaction_id: issuance_tx_id, output_index: 9 }

pub fn plb_address(stake_cred: Credential) -> Address {
  Address {
    payment_credential: plb_cred,
    stake_credential: Some(Inline(stake_cred)),
  }
}

pub fn wallet_address(pkh: ByteArray) -> Address {
  Address {
    payment_credential: VerificationKey(pkh),
    stake_credential: None,
  }
}

pub fn make_input(
  oref: OutputReference,
  address: Address,
  value: assets.Assets,
  datum: Datum,
) -> Input {
  Input {
    output_reference: oref,
    output: Output { address, value, datum, reference_script: None },
  }
}

pub fn make_output(
  address: Address,
  value: assets.Assets,
  datum: Datum,
) -> Output {
  Output { address, value, datum, reference_script: None }
}

pub fn make_settings_output(
  policy_id: PolicyId,
  datum: SettingsDatum,
  lovelace: Int,
) -> Output {
  Output {
    address: Address {
      payment_credential: Script(policy_id),
      stake_credential: None,
    },
    value: merge(
      from_lovelace(lovelace),
      from_asset(policy_id, settings_token_name, 1),
    ),
    datum: InlineDatum(datum),
    reference_script: None,
  }
}

pub fn make_registry_node(
  policy_id: PolicyId,
  settings_policy: PolicyId,
  mint_cred: Credential,
  transfer_cred: Credential,
) -> RegistryNode {
  RegistryNode {
    key: policy_id,
    next: sentinel_next_key,
    minting_logic_script: mint_cred,
    transfer_logic_script: transfer_cred,
    third_party_logic_script: disabled_rule_cred,
    unfracking_logic_script: cip113_types.empty_vkey,
    global_state_cs: settings_policy,
  }
}

pub fn make_registry_output(
  node: RegistryNode,
  reg_cs: PolicyId,
) -> Output {
  Output {
    address: Address {
      payment_credential: Script(reg_cs),
      stake_credential: None,
    },
    value: merge(
      from_lovelace(2_000_000),
      from_asset(reg_cs, node.key, 1),
    ),
    datum: InlineDatum(node),
    reference_script: None,
  }
}

pub fn default_config() -> InstrumentConfig {
  InstrumentConfig {
    eligible_holders: [alice_cred, bob_cred],
    terms_hash: terms_hash_v1,
    transfer_start_time: Some(1_700_000_000_000),
  }
}

pub fn default_composition() -> RuleComposition {
  RuleComposition {
    enforce_eligibility: True,
    enforce_transfer_start_time: True,
  }
}

pub fn empty_tx() -> Transaction {
  placeholder
}
