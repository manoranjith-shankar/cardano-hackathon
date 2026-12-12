//// Settings datum and redeemer types adapted from IOG ContractsLibrary v0.2.0
//// (`input-output-hk/contracts-library-aiken`, Apache-2.0).

/// On-chain configuration container with propose / delayed-apply governance.
///
/// `current` holds the active typed configuration (`InstrumentConfig` for the
/// v1 toolkit). `next` and `next_apply` hold a pending update and the earliest
/// POSIX timestamp (ms) at which `Apply` may commit it.
pub type SettingsDatum {
  current: Data,
  next: Option<Data>,
  next_apply: Option<Int>,
}

/// Spend redeemer for the settings validator.
///
/// `Close` is retained in the ABI enum for compatibility with ContractsLibrary
/// v0.2.0 and is unconditionally rejected for active instruments.
pub type SpendRedeemer {
  Propose { out_ix: Int }
  Apply { out_ix: Int }
  Close
}

/// Mint redeemer for the settings NFT policy.
///
/// `Burn` is retained in the ABI enum for compatibility with ContractsLibrary
/// v0.2.0 and is unconditionally rejected for active instruments.
pub type MintRedeemer {
  Mint { out_ix: Int }
  Burn
}
