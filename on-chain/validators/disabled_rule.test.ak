use cardano/certificate.{RegisterCredential, UnregisterCredential}
use cardano/script_context.{ScriptContext, Spending}
use disabled_rule
use toolkit/fixtures.{disabled_rule_cred, empty_tx, issuance_utxo}

const third_party_tag: ByteArray = "third_party"

test withdraw_unsupported_action_fails() fail {
  disabled_rule.disabled_rule.withdraw(
    third_party_tag,
    "",
    disabled_rule_cred,
    empty_tx(),
  )
}

test publish_register_cred_succeeds() {
  disabled_rule.disabled_rule.publish(
    third_party_tag,
    "",
    RegisterCredential { credential: disabled_rule_cred, deposit: Never },
    empty_tx(),
  )
}

test publish_unregister_cred_fails() fail {
  disabled_rule.disabled_rule.publish(
    third_party_tag,
    "",
    UnregisterCredential { credential: disabled_rule_cred, refund: Never },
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
  disabled_rule.disabled_rule.else(third_party_tag, ctx)
}
