# ADR 0007: strict EIP-712 V4 review boundary

## Status

Rust analysis ABI, independently gated native review controllers, and durable WalletConnect intake
are implemented. The isolated Android qualification build advertises and admits V4 only under its
exact native capability; ordinary Android distribution and current iOS gates remain false.

## Decision

Mobile's first typed-data method is the explicit `eth_signTypedData_v4` form. Legacy V1 arrays and
V3 compatibility remain separate future work: desktop Wren identifies V1 as legacy rather than
EIP-712, and V3 has materially different array, recursion, and missing-value behavior.

The domain accepts one bounded JSON string in exact `[selectedAddress, typedDataJson]` order. A
strict parser rejects duplicate keys, malformed Unicode, unsafe JSON numbers, excessive depth or
size, and ambiguous object shapes before EIP-712 validation. The validator accepts only explicit
Solidity atomic types, declared nonrecursive structures, bounded arrays, exact field sets, exact
booleans, bounded integers and bytes, and the standard EIP-712 domain fields. Undeclared, missing,
unused, or type-coerced values fail closed.

This is intentionally stricter than desktop's current encoder path. Desktop can render undeclared
message or domain fields that do not affect its digest, and its pinned encoder coerces some values,
including string values used for `bool`. Mobile must derive the canonical signed tree, safe display
tree, domain separator, message hash, and final digest only after strict validation, so displayed
fields and signed semantics cannot diverge in those ways. Non-printing display characters are
escaped without changing the signed value. Requester metadata remains explicitly unverified, and
missing or mismatched chain and verifying-contract domain bindings remain visible risks.

The JavaScript digest is evidence for regression testing, not native signing authority. The
internal caller-owned Rust ABI now accepts the exact bounded UTF-8 JSON bytes and active public
chain, reparses and validates them, and emits a versioned display-safe review, domain separator,
message hash, final digest, and bounded risk bits. It accepts no JavaScript-supplied digest,
normalized tree, or trusted risk verdict. Platform flows bind public signer/request provenance
around that result and rerun the same Rust analysis immediately before signing. Android and iOS
render only that core-derived review, require complete structured disclosure, exact raw-byte
inspection, and risk acknowledgements, and keep typed-data gates separate from `personal_sign`.

WalletConnect intake reuses the durable request journal, exact signer tuple, expiry, lifecycle,
withdrawal, terminal-response, and recovered-signer checks. It accepts only exact
`[address, JSON string]` parameters and bounds UTF-8 bytes before fingerprinting. Its method
capability is independent from `personal_sign` and remains false, so current namespaces cannot
advertise or admit it.

## Remaining enablement gates

- Open the explicit EIP-712 WalletConnect and native capabilities only in a dedicated release
  change; never infer them from `personal_sign` availability.
- Port Permit, Permit2, ERC-3009, and other authority recognizers without treating recognition as
  safety.
- Compile and qualify both native implementations, then exercise approval, rejection, expiry,
  restart, withdrawal, and response replay over a live relay before advertising the method.
