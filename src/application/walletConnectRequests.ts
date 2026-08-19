import type { Account, SecretAccount } from "../domain/account";
import { createEip712Review, type Eip712Review } from "../domain/eip712";
import {
  createPersonalSignReview,
  type PersonalSignReview,
} from "../domain/personalSign";
import {
  admitSessionRequest,
  EIP712_V4_METHOD,
  PERSONAL_SIGN_METHOD,
  type IncomingSessionRequest,
  type SessionGrant,
  type SupportedSessionMethod,
} from "../domain/walletConnect";
import type {
  NativeEip712V4SignResult,
  NativePersonalSignResult,
  NativeSigningResult,
} from "../ports/vault";

export interface WalletConnectRequestRuntime {
  readonly grant: SessionGrant;
  readonly account: Account;
  readonly supportedMethods: readonly SupportedSessionMethod[];
  readonly requester: unknown;
}

export interface WalletConnectRequestDependencies {
  readonly nowSeconds: () => number;
  readonly readRuntime: (
    topic: string,
  ) => WalletConnectRequestRuntime | undefined;
  readonly personalSign: (
    account: SecretAccount,
    review: PersonalSignReview,
  ) => Promise<NativePersonalSignResult>;
  readonly eip712V4: (
    account: SecretAccount,
    review: Eip712Review,
  ) => Promise<NativeEip712V4SignResult>;
}

export type WalletConnectRequestResolution =
  | { readonly outcome: "result"; readonly value: readonly string[] | string }
  | {
      readonly outcome: "error";
      readonly code: 4001 | 4100;
      readonly message: string;
    };

const UNAUTHORIZED = Object.freeze({
  outcome: "error" as const,
  code: 4100 as const,
  message: "Request is not authorized by this Wren session.",
});
const REJECTED = Object.freeze({
  outcome: "error" as const,
  code: 4001 as const,
  message: "User rejected the request.",
});

/**
 * Resolves one already-deduplicated request. Signing is re-admitted against
 * live session and selected-signer state immediately before native review and
 * again before returning a signature for transport settlement.
 */
export async function resolveWalletConnectRequest(
  request: IncomingSessionRequest,
  dependencies: WalletConnectRequestDependencies,
): Promise<WalletConnectRequestResolution> {
  try {
    const initial = admitLiveRequest(request, dependencies);
    if (initial.admitted.method !== PERSONAL_SIGN_METHOD) {
      if (initial.admitted.method === EIP712_V4_METHOD) {
        if (initial.runtime.account.type === "watch") return UNAUTHORIZED;

        const review = createEip712Review(
          {
            identity: initial.admitted.identity,
            chainId: initial.admitted.chainId,
            selectedAddress: initial.admitted.account,
            params: initial.admitted.params,
            requester: initial.runtime.requester,
            expiresAt: initial.admitted.expiresAt,
          },
          dependencies.nowSeconds(),
        );
        return await resolveSigningRequest(
          request,
          dependencies,
          initial.runtime.account,
          review,
          dependencies.eip712V4,
        );
      }
      if (
        !Array.isArray(initial.admitted.params) ||
        initial.admitted.params.length !== 0
      ) {
        return UNAUTHORIZED;
      }
      return Object.freeze({
        outcome: "result",
        value: Object.freeze([initial.admitted.account]),
      });
    }
    if (initial.runtime.account.type === "watch") return UNAUTHORIZED;
    const review = createPersonalSignReview(
      {
        identity: initial.admitted.identity,
        chainId: initial.admitted.chainId,
        selectedAddress: initial.admitted.account,
        params: initial.admitted.params,
        requester: initial.runtime.requester,
        expiresAt: initial.admitted.expiresAt,
      },
      dependencies.nowSeconds(),
    );
    return await resolveSigningRequest(
      request,
      dependencies,
      initial.runtime.account,
      review,
      dependencies.personalSign,
    );
  } catch {
    return UNAUTHORIZED;
  }
}

async function resolveSigningRequest<
  Review extends { readonly identity: string },
>(
  request: IncomingSessionRequest,
  dependencies: WalletConnectRequestDependencies,
  expectedSigner: SecretAccount,
  review: Review,
  sign: (
    account: SecretAccount,
    review: Review,
  ) => Promise<NativeSigningResult>,
): Promise<WalletConnectRequestResolution> {
  const beforeReview = admitLiveRequest(request, dependencies);
  if (
    beforeReview.runtime.account.type === "watch" ||
    !sameSigner(beforeReview.runtime.account, expectedSigner)
  ) {
    return UNAUTHORIZED;
  }

  const result = await sign(expectedSigner, review);
  if (result.identity !== review.identity) return UNAUTHORIZED;

  const beforeSettlement = admitLiveRequest(request, dependencies);
  if (
    beforeSettlement.runtime.account.type === "watch" ||
    !sameSigner(beforeSettlement.runtime.account, expectedSigner)
  ) {
    return UNAUTHORIZED;
  }
  if (result.outcome !== "signed") return REJECTED;

  return Object.freeze({ outcome: "result", value: result.signature });
}

function admitLiveRequest(
  request: IncomingSessionRequest,
  dependencies: WalletConnectRequestDependencies,
) {
  const runtime = dependencies.readRuntime(request.topic);
  if (!runtime) throw new Error("WalletConnect session is unavailable");
  const admitted = admitSessionRequest(
    runtime.grant,
    request,
    dependencies.nowSeconds(),
    {
      account: runtime.account,
      supportedMethods: runtime.supportedMethods,
    },
  );
  return { admitted, runtime };
}

function sameSigner(left: SecretAccount, right: SecretAccount) {
  return (
    left.id === right.id &&
    left.type === right.type &&
    left.address === right.address &&
    left.vaultId === right.vaultId &&
    left.derivationPath === right.derivationPath
  );
}
