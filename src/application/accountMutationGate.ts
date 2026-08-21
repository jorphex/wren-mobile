/**
 * Process-local serialization for account inventory mutations.
 *
 * The lease is deliberately opaque: only work which is already running under
 * this gate can reuse it. Independent UI actions always queue behind the
 * active mutation, while composed application operations can pass the lease
 * to avoid self-deadlocking.
 */
const accountMutationLeaseBrand: unique symbol = Symbol("accountMutationLease");

export interface AccountMutationLease {
  readonly [accountMutationLeaseBrand]: true;
}

let tail: Promise<void> = Promise.resolve();
const activeLeases = new WeakSet<AccountMutationLease>();

export async function withAccountMutationGate<Result>(
  operation: (lease: AccountMutationLease) => Promise<Result>,
  lease?: AccountMutationLease,
): Promise<Result> {
  if (lease !== undefined) {
    if (!activeLeases.has(lease)) {
      throw new Error("Account mutation gate lease is no longer active");
    }
    return operation(lease);
  }

  let release: (() => void) | undefined;
  const next = new Promise<void>((resolve) => {
    release = resolve;
  });
  const preceding = tail;
  tail = next;
  await preceding;

  const activeLease = Object.freeze({
    [accountMutationLeaseBrand]: true as const,
  });
  activeLeases.add(activeLease);
  try {
    return await operation(activeLease);
  } finally {
    activeLeases.delete(activeLease);
    release?.();
  }
}
