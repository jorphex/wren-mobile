# Product flows

High-level overview of Wren Mobile's user-facing flows. Exact validation rules and edge cases live in `src/domain/` and `src/application/` and are covered by `npm test`.

## Send

- Composes native ETH/gas-token and ERC-20 transfers on the active signing chain, resolving ENS recipients on configured Ethereum mainnet and warning on unverified or unrecognized addresses.
- **Native Max** reserves estimated fees (including OP Stack L1/operator fees where applicable) and quotes against the selected RPC endpoint.
- **Native review & outbox:** Review happens on a protected native screen bound to exact unsigned bytes; after signing, Wren persists the signed transaction to the durable outbox before broadcasting so interrupted submissions can be recovered explicitly from Activity.

## Assets and tokens

- Displays native and admitted ERC-20 balances across **All networks** or a single selected network, with an optional privacy mask.
- **Custom tokens & discovery:** Users can add ERC-20 contracts by address (verified on configured RPC) or search the bundled reviewed token catalog.
- **External services & prices:** Optional third-party USD quotes (DefiLlama / GeckoTerminal) and Yearn catalog reads can be toggled off in Settings → Privacy. Prices are labeled unverified and never affect balances, signing, or submission.

## Activity and notifications

- **Timeline:** Combines durable local outbox/submitted operations with bounded foreground catch-up and receipt reconciliation.
- **Transaction detail & Inspector:** Shows decoded transaction facts, fee limits, and configured-RPC simulation/gas estimates (including a standalone read-only Inspector).
- **Local notifications:** Opt-in, on-device-only notifications for transaction status changes — no push server or remote relay.
- **Recipient history:** Optional local list of recently confirmed recipients, separate from saved Contacts.

## Earn

- Displays curated Yearn vaults and read-only positions; on Android (`v0.1.0`), supports fixed-policy deposit/withdraw workflows with exact approval ordering, native review, and durable recovery.

## Fees and transaction replacement

- Supports EIP-1559 fee editing, speed-up, and cancellation on pending outbox transactions using identical-nonce replacement bound to exact signed bytes.
- **Sweep:** Empties an account's native balance to a chosen recipient on supported networks with explicit fee-reserve calculation and recovery.

## Allowances and revocation

- **Token approvals:** Tracks observed ERC-20 approvals from local activity and reads current on-chain allowances on demand.
- **Revocation & broad-access consent:** Supports native revocation for catalog-pinned tokens and requires explicit native consent for unlimited approvals/operators.
- **EIP-7702 awareness:** Detects delegated EOA code on configured RPCs and supports native self-revocation.

## QR and address input

- **Receive:** Shows full checksummed address with copy; **All networks** renders a chain-neutral QR, while a single enabled network renders a chain-bound EIP-681 QR with optional native amount.
- **Scan & Contacts:** Camera QR scanner parses EVM addresses, EIP-681 requests, and `wc:` URIs. Contacts store local labels and optional archive export/import.

## WalletConnect request path

- Pairs via QR scan, pasted `wc:` URI, or `wren://` deep link using `@reown/walletkit`.
- **Sessions & safe methods:** Every session is scoped to explicit approved accounts, chains, and methods; read-only/safe methods enforce strict guardrails while unapproved chains/methods fail closed.
- **Message & typed-data signing:** `personal_sign` (including SIWE) and EIP-712 v3/v4 disclose full payload details, permit deadlines, and domain bindings on native review screens.

## Contract calls and wallet-call bundles

- **Single contract calls:** Preflights via configured-RPC simulation (with anchored fallback), decodes known calldata, and requires full native review before signing.
- **EIP-5792 wallet calls:** Supports bounded non-atomic call bundles over WalletConnect with per-call native review, durable status tracking, and ordered settlement.
