import type { Eip155ChainId } from "../domain/chain";
import type {
  RpcEndpoint,
  RpcFetch,
  RpcReferenceBlock,
  RpcTransport,
} from "./rpc";

export interface ExactRawTransactionSubmissionInput {
  readonly rawTransaction: string;
  readonly expectedHash: string;
}

export interface ExactRawTransactionSubmissionResult {
  readonly transactionHash: `0x${string}`;
}

export interface RawTransactionSubmissionOptions {
  readonly chainId: string;
  readonly endpoints: readonly RpcEndpoint[];
  readonly referenceBlock?: RpcReferenceBlock;
  readonly transport?: RpcTransport | RpcFetch;
  /** Per-request timeout. Defaults to five seconds. */
  readonly timeoutMs?: number;
}

/** Privileged, exact-purpose boundary; deliberately separate from RpcPort. */
export interface ExactRawTransactionSubmissionPort {
  getChainId(): Eip155ChainId;
  getConfigFingerprint(): `0x${string}`;
  /** Abort in-flight verification or submission without exposing endpoint data. */
  cancelPending(): void;
  /** Submit exactly one canonical signed type-2 or admitted type-4 transaction. */
  submitExact(
    input: ExactRawTransactionSubmissionInput,
  ): Promise<ExactRawTransactionSubmissionResult>;
}
