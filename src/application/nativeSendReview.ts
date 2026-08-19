import type { SQLiteDatabase } from "expo-sqlite";

import { readEvmChainRegistry } from "../adapters/sqlite/chains";
import { listContacts } from "../adapters/sqlite/contacts";
import { readAccountRegistry } from "../adapters/sqlite/accountRegistry";
import type { SecretAccount } from "../domain/account";
import type { EvmChainConfig } from "../domain/chain";
import {
  assembleNativeSendReview,
  type NativeSendReview,
} from "../domain/send";
import type { RpcPort } from "../ports/rpc";
import { readNativeBalance } from "./nativeBalance";
import {
  revalidateSendRecipient,
  type ResolvedSendRecipient,
} from "./sendRecipient";

const INPUT_KEYS = new Set(["signerId", "recipient", "amountDecimal"]);

export interface NativeSendReviewRequest {
  readonly signerId: string;
  readonly recipient: ResolvedSendRecipient;
  readonly amountDecimal: string;
}

export type NativeSendAuthorityErrorCode =
  "invalid-request" | "network-changed" | "signer-unavailable";

export class NativeSendAuthorityError extends Error {
  constructor(readonly code: NativeSendAuthorityErrorCode) {
    super(`Native send review failed: ${code}`);
    this.name = "NativeSendAuthorityError";
  }
}

function exactRequest(input: unknown): Record<string, unknown> {
  if (!input || typeof input !== "object" || Array.isArray(input)) {
    throw new NativeSendAuthorityError("invalid-request");
  }
  try {
    const prototype = Object.getPrototypeOf(input);
    const keys = Reflect.ownKeys(input);
    if (
      (prototype !== Object.prototype && prototype !== null) ||
      keys.length !== INPUT_KEYS.size ||
      keys.some((key) => typeof key !== "string" || !INPUT_KEYS.has(key))
    ) {
      throw new NativeSendAuthorityError("invalid-request");
    }
    const record: Record<string, unknown> = Object.create(null) as Record<
      string,
      unknown
    >;
    for (const key of keys) {
      const descriptor = Object.getOwnPropertyDescriptor(input, key);
      if (!descriptor?.enumerable || !("value" in descriptor)) {
        throw new NativeSendAuthorityError("invalid-request");
      }
      record[key as string] = descriptor.value;
    }
    if (
      typeof record.signerId !== "string" ||
      record.signerId.length === 0 ||
      record.signerId.length > 256 ||
      typeof record.amountDecimal !== "string"
    ) {
      throw new NativeSendAuthorityError("invalid-request");
    }
    return record;
  } catch (error) {
    if (error instanceof NativeSendAuthorityError) throw error;
    throw new NativeSendAuthorityError("invalid-request");
  }
}

function sameSigner(left: SecretAccount, right: SecretAccount): boolean {
  return (
    left.id === right.id &&
    left.type === right.type &&
    left.address === right.address &&
    left.vaultId === right.vaultId &&
    left.derivationPath === right.derivationPath
  );
}

function sameChain(left: EvmChainConfig, right: EvmChainConfig): boolean {
  return JSON.stringify(left) === JSON.stringify(right);
}

async function readSigner(
  database: SQLiteDatabase,
  signerId: string,
): Promise<SecretAccount> {
  const selected = (await readAccountRegistry(database)).selected;
  const signer = selected?.type === "watch" ? undefined : selected;
  if (!signer || signer.id !== signerId) {
    throw new NativeSendAuthorityError("signer-unavailable");
  }
  return signer;
}

/**
 * Build a display-only draft from current persisted authority and a fresh RPC
 * balance. A later preflight must reread all authority before enabling review.
 */
export async function buildNativeSendReview(
  database: SQLiteDatabase,
  rpc: RpcPort,
  input: NativeSendReviewRequest,
  nowMs: () => number = Date.now,
): Promise<NativeSendReview> {
  const request = exactRequest(input);
  const signerId = request.signerId as string;
  const initialSigner = await readSigner(database, signerId);
  const initialChain = (await readEvmChainRegistry(database)).selected;
  if (rpc.getChainId() !== initialChain.id) {
    throw new NativeSendAuthorityError("network-changed");
  }
  const initialRecipient = revalidateSendRecipient(
    request.recipient,
    await listContacts(database),
  );

  const balance = await readNativeBalance(
    rpc,
    initialSigner,
    initialChain,
    nowMs,
  );

  const signer = await readSigner(database, signerId);
  const chain = (await readEvmChainRegistry(database)).selected;
  const recipient = revalidateSendRecipient(
    initialRecipient,
    await listContacts(database),
  );
  if (!sameSigner(initialSigner, signer)) {
    throw new NativeSendAuthorityError("signer-unavailable");
  }
  if (!sameChain(initialChain, chain)) {
    throw new NativeSendAuthorityError("network-changed");
  }
  if (rpc.getChainId() !== chain.id) {
    throw new NativeSendAuthorityError("network-changed");
  }

  return assembleNativeSendReview({
    signerId: signer.id,
    signerType: signer.type,
    signerAddress: signer.address,
    signerVaultId: signer.vaultId,
    signerDerivationPath: signer.derivationPath,
    chainId: chain.id,
    chainName: chain.name,
    currencySymbol: chain.nativeCurrency.symbol,
    currencyDecimals: chain.nativeCurrency.decimals,
    testnet: chain.testnet,
    networkAvailable: true,
    balance,
    recipientAddress: recipient.address,
    amountDecimal: request.amountDecimal as string,
    ...(recipient.kind === "contact" ? { recipientContact: recipient } : {}),
  });
}
