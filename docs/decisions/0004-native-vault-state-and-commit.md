# ADR 0004: Native vault state and atomic commit

## Decision

Each secret wallet is one independently keyed native record. The native layer owns these states:

- `absent`: neither ciphertext nor key exists;
- `locked`: a structurally valid ciphertext and matching key exist, but no plaintext is retained;
- `authorizing`: one foreground operation is awaiting system authentication;
- `open-for-operation`: one transient direct/native buffer exists for a single derive, sign, or
  recovery operation;
- `unavailable`: ciphertext is malformed, its key is missing/invalidated, authentication failed,
  or storage I/O failed;
- `migration-pending`: old material remains authoritative until a replacement key and ciphertext
  have been fully committed.

Only `locked -> authorizing -> open-for-operation -> locked` may expose plaintext, and the buffer is
cleared on every exit. Backgrounding, cancellation, timeout, or an unexpected state returns to
`locked` without deleting or replacing anything. `unavailable` is descriptive and recoverable; it
never triggers automatic deletion, key generation, or overwrite.

The initial coordinators serialize one create or open operation per process. Authorization handles
are identity-checked and one-shot. A lifecycle lock marks in-flight operations cancelled and, on
iOS, invalidates their `LAContext`; decrypted callbacks cannot return a usable result after that
point. Once a new record crosses into the persistence state, lifecycle locking no longer deletes
it: the key and ciphertext are allowed to finish as a recoverable pair.

Ciphertext lives under the platform's backup-excluded application directory. Android uses owned
`AtomicFile` base, backup, and pending artifacts. iOS writes a protected, backup-excluded
`<vault-id>.vault.stage`, synchronizes and closes it, then moves it to the canonical `.vault` name
as the commit step. Writes are process-locally serialized, and neither platform relies on an
unattributable temporary filename during reconciliation.
For key-policy changes, create a new alias, let the platform cipher generate a fresh nonce, have
Rust construct the corresponding AAD, commit the new ciphertext, then retire the old alias. Any
failure before commit preserves the old pair.

Creation uses a fresh vault ID, so cleanup can target only the not-yet-admitted record. If an atomic
write reports failure, cleanup removes any new envelope first and deletes its key only after file
removal succeeds. This ordering may leave a recoverable orphan pair for later reconciliation, but
cannot leave ciphertext whose key was deliberately destroyed.

After native commit, SQLite atomically admits only public metadata: vault ID, secret kind, derived
address, and canonical derivation path where applicable. The v2 schema binds account `vault_id` and
kind to a matching registry row with a composite foreign key, and every read revalidates both the
domain identity and registry relationship. No secret or encrypted envelope enters SQLite.

Explicit admitted-vault deletion is a separate serialized coordinator operation. It removes every
atomic-file envelope artifact before deleting the wrapping key, is idempotent when both are absent,
and never deletes the key if record removal fails. Automated orphan deletion is permitted only when
the admitted registry is available to native inventory; complete unadmitted key/ciphertext pairs
are preserved rather than guessed disposable.

At startup, JavaScript passes only validated admitted vault ID/kind records to a non-secret
reconciliation method. Native inventory is serialized against create/open/delete work and must
succeed completely before mutation. Android removes only a wrapping key that is both unadmitted and
has no `.vault`, `.vault.bak`, or `.vault.new` artifact. iOS removes only a wrapping key that is both
unadmitted and has no canonical `.vault` or deterministic `.vault.stage` artifact. Canonical iOS
finals must be structurally valid and vault-ID-bound; partial stages are preserved but are not
advertised as recoverable. Complete unadmitted pairs, envelope-only records, interrupted-write
artifacts, and every admitted ID are preserved on both platforms.

Reconciliation also reports only sorted, public IDs for complete unadmitted pairs with a readable,
canonical envelope. Android continues to preserve a key beside a `.new`-only interrupted-write
artifact but does not advertise it as recoverable. An authenticated native interrupted-setup flow
opens a reported pair, identifies seed versus private-key material by deriving from wiped plaintext
copies, and returns only vault ID, kind, initial public address, and canonical path for a retry of the
same SQLite admission. It never exports recovery material or creates a replacement vault.
Successful reconciliation atomically installs the admitted ID/kind snapshot used to authorize
reveals. Every successful SQLite admission refreshes it before returning; future account removal
must do the same.

## Platform bridge

Swift and Kotlin use fixed-capacity native/direct buffers. Android JNI accepts only direct
`ByteBuffer` instances and never `byte[]`; Swift passes mutable raw buffer storage directly to the C
ABI. Platform AES-GCM generates the nonce, consumes the 44-byte Rust-constructed AAD, and returns
exactly 64 ciphertext bytes plus a 16-byte tag. Rust alone generates vault IDs, constructs AAD,
joins, and structurally parses the 124-byte envelope.

The Expo module does not expose these state transitions, buffers, aliases, ciphertext, or recovery
material. Its staged native-screen launcher is rejected by a compile-time false gate before request
parsing while secret capability is false. Secret and signing capabilities stay false until both
implementations, interrupted-admission recovery, and the real-device failure matrix are qualified.
