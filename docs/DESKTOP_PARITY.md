# Desktop parity map

Maps Wren Desktop features to Wren Mobile (`v0.1.0`, Android `arm64-v8a` live; iOS dormant). See [product flows](FLOWS.md) and [device qualification](QUALIFICATION.md).

| Desktop feature                                 | Status   | Mobile behavior                                                                                                                                             |
| ----------------------------------------------- | -------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Seed, private-key, and V3 keystore signers      | Replaced | Hardware-backed [native vault](ARCHITECTURE.md#vault-boundary) with per-flow capability gates                                                               |
| Watch-only accounts                             | Ported   | Watch accounts with ENS resolution on configured Ethereum mainnet ([QR & address input](FLOWS.md#qr-and-address-input))                                     |
| Accounts, chains, RPC, balances, and tokens     | Ported   | Shared domain rules with local SQLite storage and [RPC routing](ARCHITECTURE.md#networks-and-rpc)                                                           |
| Token discovery and USD prices                  | Ported   | Bundled catalog search and optional unverified quotes ([Assets & tokens](FLOWS.md#assets-and-tokens))                                                       |
| Transaction, message, and EIP-712 review        | Ported   | Native review of exact payloads, decoded calldata, and simulation ([WalletConnect](FLOWS.md#walletconnect-request-path))                                    |
| Token approvals and revocation                  | Ported   | Observed allowances, broad-access consent, and native revocation ([Allowances](FLOWS.md#allowances-and-revocation))                                         |
| Contacts and address safety                     | Ported   | Local contacts, safety warnings, and archive export/import ([QR & address input](FLOWS.md#qr-and-address-input))                                            |
| Send, Sweep, and fee replacement                | Replaced | Mobile composer, native review, EIP-1559 replacement, and Activity recovery ([Send](FLOWS.md#send), [Fees](FLOWS.md#fees-and-transaction-replacement))      |
| Yearn Earn                                      | Ported   | Curated catalog, read-only positions, and Android native actions ([Earn](FLOWS.md#earn))                                                                    |
| EIP-5792 wallet calls & EIP-7702 revocation     | Ported   | Non-atomic WalletConnect bundles and native self-revocation ([Contract calls](FLOWS.md#contract-calls-and-wallet-call-bundles))                             |
| Local EIP-1193 provider & origin permissions    | Replaced | WalletConnect v2 (`@reown/walletkit`) with session-scoped grants ([WalletConnect](FLOWS.md#walletconnect-request-path))                                     |
| Receive, Activity, Inspector, and notifications | Replaced | Chain-bound EIP-681 QR, foreground Activity catch-up, read-only Inspector, and opt-in local notifications ([Activity](FLOWS.md#activity-and-notifications)) |
| App lock & external service privacy controls    | Ported   | Device-authenticated [App lock](SAFETY.md#app-lock) and Settings privacy toggles                                                                            |
| Settings export                                 | Replaced | Plaintext export of preferences only ([Settings export](ARCHITECTURE.md#settings-export-and-diagnostics))                                                   |
| Browser Companion, tray/windows, profile import | Excluded | Desktop-only shell behavior; Mobile and Desktop stay independent                                                                                            |
| Ledger and GridPlus                             | Excluded | Outside mobile runtime                                                                                                                                      |
| Trezor                                          | Deferred | [External signer design](TREZOR_SIGNER_DESIGN.md)                                                                                                           |
| Privacy Pools                                   | Deferred | Requires native Groth16 proving in `wren-core` (Desktop's `snarkjs`/WASM is incompatible with Hermes)                                                       |
