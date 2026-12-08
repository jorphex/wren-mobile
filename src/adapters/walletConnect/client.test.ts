import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { keccak256 } from "ethers";

import { createSecretAccount } from "../../domain/account";
import {
  getWalletConnectTransport,
  WalletConnectApprovalFailure,
  WalletConnectPairingCleanupStore,
  WalletConnectTransport,
  type WalletConnectChainHandler,
  type WalletConnectSigningHandler,
  type WalletConnectTransactionHandler,
  type WalletConnectWalletCallHandler,
} from "./client";
import type { WalletConnectSafeGuardrailRuntime } from "../../application/walletConnectSafeGuardrailRuntime";
import {
  WalletConnectRequestJournal,
  type AsyncStringKeyValueStore,
} from "./requestJournal";
import { WalletConnectRevocationStore } from "./revocationStore";
import {
  WalletConnectApprovalDenialStore,
  type WalletConnectApprovalDenial,
} from "./approvalDenialStore";

const topic = "a".repeat(64);
function pairingUriFor(pairingTopic: string) {
  return `wc:${pairingTopic}@2?relay-protocol=irn&symKey=${"d".repeat(64)}`;
}

const pairingUri = pairingUriFor("c".repeat(64));
const account = createSecretAccount({
  type: "seed",
  address: "0x000000000000000000000000000000000000dEaD",
  vaultId: "0123456789abcdef0123456789abcdef",
  derivationPath: "m/44'/60'/0'/0/0",
});
const eip712V3Payload = JSON.stringify({
  types: {
    EIP712Domain: [
      { name: "name", type: "string" },
      { name: "chainId", type: "uint256" },
    ],
    Message: [{ name: "contents", type: "string" }],
  },
  primaryType: "Message",
  domain: { name: "V3 transport sentinel", chainId: 1 },
  message: { contents: "never persist this raw payload" },
});

type Handler = (event: never) => void;

class MemoryStore implements AsyncStringKeyValueStore {
  private readonly values = new Map<string, string>();
  failWrites = false;

  async getItem(key: string) {
    return this.values.get(key) ?? null;
  }

  async setItem(key: string, value: string) {
    if (this.failWrites) throw new Error("storage unavailable");
    this.values.set(key, value);
  }

  async removeItem(key: string) {
    this.values.delete(key);
  }

  serializedValues() {
    return [...this.values.values()].join("\n");
  }
}

class BlockingWriteStore extends MemoryStore {
  private releaseWrite: (() => void) | undefined;
  private readonly release = new Promise<void>((resolve) => {
    this.releaseWrite = resolve;
  });
  private markWriting: (() => void) | undefined;
  readonly writing = new Promise<void>((resolve) => {
    this.markWriting = resolve;
  });

  override async setItem(key: string, value: string) {
    this.markWriting?.();
    await this.release;
    await super.setItem(key, value);
  }

  allowWrite() {
    this.releaseWrite?.();
  }
}

class FakeWalletKitClient {
  readonly responses: { topic: string; response: unknown }[] = [];
  readonly disconnects: string[] = [];
  readonly pairingDisconnects: string[] = [];
  readonly approvals: unknown[] = [];
  readonly rejections: unknown[] = [];
  readonly pairs: string[] = [];
  pendingProposals: Record<number, unknown> = {};
  failResponses = 0;
  failDisconnects = false;
  failPairingDisconnects = false;
  holdDisconnects = false;
  holdApprovals = false;
  holdRejections = false;
  omitApprovedSession = false;
  approvalFailure: Error | undefined;
  approvalFailureSession: typeof this.session | undefined;
  approvalSession: typeof this.session | undefined;
  holdPairs = false;
  pairFailure: Error | undefined;
  pendingRequests: ReturnType<typeof personalSignEvent>[] = [];
  private baseSessionActive = true;
  private readonly handlers = new Map<string, Handler[]>();
  private readonly approvedSessions = new Map<string, typeof this.session>();
  private readonly activePairings = new Set(["c".repeat(64)]);
  private disconnectRelease: (() => void) | undefined;
  private approvalRelease: ((session: typeof this.session) => void) | undefined;
  private rejectionRelease: (() => void) | undefined;
  private approvalStartedResolve: (() => void) | undefined;
  private pairRelease: (() => void) | undefined;
  readonly approvalStarted = new Promise<void>((resolve) => {
    this.approvalStartedResolve = resolve;
  });
  relayOpenCalls = 0;
  readonly core = {
    relayer: {
      connected: true,
      connecting: false,
      transportOpen: async () => {
        this.relayOpenCalls += 1;
        this.core.relayer.connected = true;
      },
    },
    pairing: {
      disconnect: async ({ topic: pairingTopic }: { topic: string }) => {
        this.pairingDisconnects.push(pairingTopic);
        if (this.failPairingDisconnects) {
          throw new Error("pairing disconnect failed");
        }
        this.activePairings.delete(pairingTopic);
      },
      getPairings: () =>
        [...this.activePairings].map((pairingTopic) => ({
          topic: pairingTopic,
        })),
    },
  };

  readonly session = {
    topic,
    pairingTopic: "c".repeat(64),
    expiry: Math.floor(Date.now() / 1_000) + 3_600,
    namespaces: {
      eip155: {
        chains: ["eip155:1"],
        accounts: [`eip155:1:${account.address}`],
        methods: ["eth_accounts", "eth_requestAccounts", "personal_sign"],
        events: [],
      },
    },
    peer: {
      metadata: {
        name: "Example",
        description: "",
        url: "https://example.com",
        icons: [],
      },
    },
  };

  on(name: string, handler: Handler) {
    const handlers = this.handlers.get(name) ?? [];
    handlers.push(handler);
    this.handlers.set(name, handlers);
  }

  emit(name: string, event: unknown) {
    this.handlers.get(name)?.forEach((handler) => handler(event as never));
  }

  getActiveSessions() {
    return Object.fromEntries([
      ...(this.baseSessionActive ? [[topic, this.session] as const] : []),
      ...this.approvedSessions.entries(),
    ]);
  }

  getPendingSessionRequests() {
    return this.pendingRequests;
  }

  getPendingSessionProposals() {
    // WalletKit returns a list, not an object keyed by the JSON-RPC id.
    return Object.values(this.pendingProposals);
  }

  async approveSession(input: unknown) {
    this.approvals.push(input);
    this.approvalStartedResolve?.();
    if (this.approvalFailure) {
      if (this.approvalFailureSession) {
        this.approvedSessions.set(
          this.approvalFailureSession.topic,
          this.approvalFailureSession,
        );
      }
      throw this.approvalFailure;
    }
    const approved = this.holdApprovals
      ? await new Promise<typeof this.session>((resolve) => {
          this.approvalRelease = resolve;
        })
      : (this.approvalSession ?? this.session);
    if (!this.omitApprovedSession) {
      this.approvedSessions.set(approved.topic, approved);
    }
    return approved;
  }

  releaseApproval(session: typeof this.session) {
    this.approvalRelease?.(session);
  }

  installSession(session: typeof this.session) {
    this.approvedSessions.set(session.topic, session);
    this.activePairings.add(session.pairingTopic);
  }

  removeSession(sessionTopic: string) {
    if (sessionTopic === topic) this.baseSessionActive = false;
    this.approvedSessions.delete(sessionTopic);
  }

  async rejectSession(input: unknown) {
    this.rejections.push(input);
    if (this.holdRejections) {
      await new Promise<void>((resolve) => {
        this.rejectionRelease = resolve;
      });
    }
    return undefined;
  }

  releaseRejection() {
    this.rejectionRelease?.();
  }

  async pair(input: { uri: string }) {
    this.pairs.push(input.uri);
    if (this.pairFailure) throw this.pairFailure;
    if (this.holdPairs) {
      await new Promise<void>((resolve) => {
        this.pairRelease = resolve;
      });
    }
  }

  releasePair() {
    this.pairRelease?.();
  }

  async respondSessionRequest(input: { topic: string; response: unknown }) {
    this.responses.push(input);
    if (this.failResponses > 0) {
      this.failResponses -= 1;
      throw new Error("transport unavailable");
    }
  }

  async disconnectSession(input: { topic: string }) {
    this.disconnects.push(input.topic);
    if (this.failDisconnects) throw new Error("disconnect failed");
    if (this.holdDisconnects) {
      await new Promise<void>((resolve) => {
        this.disconnectRelease = resolve;
      });
    }
    if (input.topic === topic) this.baseSessionActive = false;
    this.approvedSessions.delete(input.topic);
  }

  releaseDisconnects() {
    this.disconnectRelease?.();
  }
}

function createTransport(
  client: FakeWalletKitClient,
  journal = new WalletConnectRequestJournal({ storage: new MemoryStore() }),
  revocations = new WalletConnectRevocationStore(new MemoryStore()),
  revokedTopics: readonly string[] = [],
  qualificationBuild = false,
  proposalTimeoutMs?: number,
  approvalTimeoutMs?: number,
  approvalDenialStore = new WalletConnectApprovalDenialStore(new MemoryStore()),
  approvalDenials: readonly WalletConnectApprovalDenial[] = [],
  pairingCleanupStore = new WalletConnectPairingCleanupStore(new MemoryStore()),
  pairingCleanupTopics: readonly string[] = [],
) {
  const Constructor = WalletConnectTransport as unknown as new (
    client: FakeWalletKitClient,
    journal: WalletConnectRequestJournal,
    revocations: WalletConnectRevocationStore,
    approvalDenialStore: WalletConnectApprovalDenialStore,
    pairingCleanupStore: WalletConnectPairingCleanupStore,
    revokedTopics: readonly string[],
    approvalDenials: readonly WalletConnectApprovalDenial[],
    pairingCleanupTopics: readonly string[],
    qualificationBuild: boolean,
    proposalTimeoutMs?: number,
    approvalTimeoutMs?: number,
  ) => WalletConnectTransport;
  return new Constructor(
    client,
    journal,
    revocations,
    approvalDenialStore,
    pairingCleanupStore,
    revokedTopics,
    approvalDenials,
    pairingCleanupTopics,
    qualificationBuild,
    proposalTimeoutMs,
    approvalTimeoutMs,
  );
}

function personalSignEvent(id = 7) {
  return {
    topic,
    id,
    params: {
      chainId: "eip155:1",
      request: {
        method: "personal_sign",
        params: ["hello", account.address],
        expiryTimestamp: Math.floor(Date.now() / 1_000) + 300,
      },
    },
  };
}

function eip712V4Event(payload: string, id = 70) {
  return {
    topic,
    id,
    params: {
      chainId: "eip155:1",
      request: {
        method: "eth_signTypedData_v4",
        params: [account.address, payload],
        expiryTimestamp: Math.floor(Date.now() / 1_000) + 300,
      },
    },
  };
}

function eip712V3Event(payload: string, id = 69) {
  return {
    topic,
    id,
    params: {
      chainId: "eip155:1",
      request: {
        method: "eth_signTypedData_v3",
        params: [account.address, payload],
        expiryTimestamp: Math.floor(Date.now() / 1_000) + 300,
      },
    },
  };
}

function walletCallEvent(method: string, id = 71, params: unknown = []) {
  return {
    topic,
    id,
    params: {
      chainId: "eip155:1",
      request: {
        method,
        params,
        expiryTimestamp: Math.floor(Date.now() / 1_000) + 300,
      },
    },
  };
}

function transactionEvent(
  id: number,
  chainId: string,
  expiresAt = Math.floor(Date.now() / 1_000) + 300,
) {
  return {
    topic,
    id,
    params: {
      chainId,
      request: {
        method: "eth_sendTransaction",
        params: [
          {
            to: "0x0000000000000000000000000000000000000002",
            data: "0x1234",
            value: "0x1",
          },
        ],
        expiryTimestamp: expiresAt,
      },
    },
  };
}

function watchAssetEvent(id = 72) {
  return {
    topic,
    id,
    params: {
      chainId: "eip155:1",
      request: {
        method: "wallet_watchAsset",
        params: {
          type: "ERC20",
          options: {
            address: "0x0000000000000000000000000000000000000002",
          },
        },
        expiryTimestamp: Math.floor(Date.now() / 1_000) + 300,
      },
    },
  };
}

function addChainEvent(id = 73) {
  return {
    topic,
    id,
    params: {
      chainId: "eip155:1",
      request: {
        method: "wallet_addEthereumChain",
        params: [
          {
            chainId: "0x2105",
            chainName: "Base",
            nativeCurrency: { name: "Ether", symbol: "ETH", decimals: 18 },
            rpcUrls: ["https://mainnet.base.org"],
            blockExplorerUrls: ["https://base.blockscout.com"],
          },
        ],
        expiryTimestamp: Math.floor(Date.now() / 1_000) + 300,
      },
    },
  };
}

function proposalEvent(id = 81) {
  return {
    id,
    params: {
      // WalletKit's proposal store includes the JSON-RPC id in the stored
      // params object returned by getPendingSessionProposals().
      id,
      pairingTopic: "c".repeat(64),
      expiryTimestamp: Math.floor(Date.now() / 1_000) + 300,
      proposer: {
        metadata: {
          name: "Example\u202e app",
          description: "A connected app",
          url: "https://example.com",
          icons: [],
        },
      },
      requiredNamespaces: {
        eip155: {
          chains: ["eip155:1"],
          methods: ["eth_accounts", "eth_requestAccounts"],
          events: [],
        },
      },
      optionalNamespaces: {},
    },
    verifyContext: {
      verified: { origin: "", validation: "UNKNOWN", verifyUrl: "" },
    },
  };
}

function safetyRuntime(
  events: string[],
  options: {
    readonly failDelete?: boolean;
    readonly warnGuardrail?: boolean;
    readonly driftGuardrail?: boolean;
    readonly preNativeDrift?: boolean;
    readonly blockNativeGuardrail?: boolean;
    readonly requireAllUnverifiable?: boolean;
  } = {},
): WalletConnectSafeGuardrailRuntime {
  const fingerprint = `0x${"2".repeat(64)}`;
  const guardrail = (
    phase: string,
    input: {
      readonly acknowledgedFingerprint?: unknown;
      readonly intent?: unknown;
    },
  ) => {
    events.push(`guardrail:${phase}`);
    if (options.requireAllUnverifiable) {
      assert.deepEqual(input.intent, {
        targets: [],
        nativeValue: "0",
        tokenAmounts: [],
        spenders: [],
        unverifiable: ["targets", "native-value", "token-amounts", "spenders"],
      });
    }
    if (options.blockNativeGuardrail && phase === "native") {
      throw new Error("policy changed during preflight");
    }
    const expectedFingerprint =
      options.driftGuardrail && phase !== "request"
        ? `0x${"4".repeat(64)}`
        : options.preNativeDrift && phase === "native"
          ? `0x${"5".repeat(64)}`
          : fingerprint;
    if (
      (options.warnGuardrail ||
        options.driftGuardrail ||
        options.preNativeDrift) &&
      input.acknowledgedFingerprint !== expectedFingerprint
    ) {
      return {
        state: "warning-required" as const,
        phase,
        review: { fingerprint: expectedFingerprint },
      };
    }
    return { state: "admitted" as const };
  };
  return {
    advertisedSafeMethods: [
      "wallet_addEthereumChain",
      "wallet_watchAsset",
      "wallet_getAssets",
      "wallet_getPermissions",
      "wallet_requestPermissions",
    ],
    async resolveSafeMethod(context: { readonly expiresAt: number }) {
      return {
        state: "review-required" as const,
        review: {
          reviewId: "wc-safe-review:0123456789abcdef0123456789abcdef",
          fingerprint: `0x${"1".repeat(64)}`,
          expiresAt: context.expiresAt,
          kind: "watch-asset" as const,
          request: {
            method: "wallet_watchAsset" as const,
            type: "ERC20" as const,
            address: "0x0000000000000000000000000000000000000002",
          },
          persistence: "user-approval-required" as const,
        },
      };
    },
    async approveSafeMethod() {
      events.push("approve");
      return true;
    },
    async rejectSafeMethod() {
      events.push("reject");
      return true;
    },
    presentSafeMethodReview() {
      events.push("present");
    },
    checkGuardrail: async (
      input: Parameters<WalletConnectSafeGuardrailRuntime["checkGuardrail"]>[0],
    ) => guardrail("request", input),
    recheckGuardrailAfterQueuedChange: async (
      input: Parameters<
        WalletConnectSafeGuardrailRuntime["recheckGuardrailAfterQueuedChange"]
      >[0],
    ) => guardrail("queued", input),
    recheckGuardrailImmediatelyBeforeNative: async (
      input: Parameters<
        WalletConnectSafeGuardrailRuntime["recheckGuardrailImmediatelyBeforeNative"]
      >[0],
    ) => guardrail("native", input),
    presentGuardrailWarning: () => {
      events.push("guardrail:present");
    },
    async cancelForTopics() {
      events.push("cancel");
      return { sessionScopes: [], safeCancelled: 0, guardrailCancelled: 0 };
    },
    async deleteForTopics() {
      events.push("delete");
      if (options.failDelete) throw new Error("delete failed");
      return [];
    },
    async cancelAll() {
      return { safeCancelled: 0 };
    },
  } as unknown as WalletConnectSafeGuardrailRuntime;
}

const walletCallMethods = [
  "wallet_sendCalls",
  "wallet_getCallsStatus",
  "wallet_showCallsStatus",
  "wallet_getCapabilities",
] as const;

function walletSendCallsParams() {
  return [
    {
      version: "2.0.0",
      id: "bundle-1",
      chainId: "0x1",
      from: account.address,
      atomicRequired: false,
      calls: [
        {
          to: "0xbBbBBBBbbBBBbbbBbbBbbbbBBbBbbbbBbBbbBBbB",
          value: "0x1",
        },
      ],
    },
  ];
}

function signingHandler(): WalletConnectSigningHandler {
  return {
    personalSign: async (_account, review) => ({
      outcome: "rejected",
      identity: review.identity,
    }),
    cancel: async () => undefined,
  };
}

function eip712V3SigningHandler(
  options: {
    readonly sign?: WalletConnectSigningHandler["eip712V3"];
    readonly cancel?: (identity: string) => Promise<void>;
  } = {},
): WalletConnectSigningHandler {
  return {
    personalSign: async (_account, review) => ({
      outcome: "rejected",
      identity: review.identity,
    }),
    eip712V3:
      options.sign ??
      (async (_account, review) => ({
        outcome: "signed" as const,
        identity: review.identity,
        inputCommitment: keccak256(review.typedDataHex) as `0x${string}`,
        digest: `0x${"34".repeat(32)}` as const,
        signature: `0x${"12".repeat(65)}` as const,
        signer: review.address,
      })),
    cancelEip712V3: options.cancel ?? (async () => undefined),
    cancel: async () => undefined,
  };
}

async function waitFor(predicate: () => boolean) {
  for (let attempt = 0; attempt < 100; attempt += 1) {
    if (predicate()) return;
    await new Promise((resolve) => setTimeout(resolve, 0));
  }
  assert.fail("Timed out waiting for WalletConnect transport state");
}

describe("WalletConnect transport initialization and pairing lifecycle", () => {
  test("evicts a failed shared initialization while preserving concurrent single-flight success", async () => {
    const descriptor = Object.getOwnPropertyDescriptor(
      WalletConnectTransport,
      "create",
    );
    assert.ok(descriptor);
    const expected = createTransport(new FakeWalletKitClient());
    let attempts = 0;
    Object.defineProperty(WalletConnectTransport, "create", {
      configurable: true,
      value: async () => {
        attempts += 1;
        if (attempts === 1) throw new Error("offline relay");
        return expected;
      },
    });
    const projectId = `retry-${Date.now()}-${Math.random()}`;
    try {
      const failedFirst = getWalletConnectTransport(projectId);
      assert.strictEqual(failedFirst, getWalletConnectTransport(projectId));
      await assert.rejects(failedFirst, /offline relay/u);

      const retried = getWalletConnectTransport(projectId);
      assert.strictEqual(retried, getWalletConnectTransport(projectId));
      assert.strictEqual(await retried, expected);
      assert.equal(attempts, 2);
    } finally {
      Object.defineProperty(WalletConnectTransport, "create", descriptor);
    }
  });

  test("moves from pair to proposal without retaining pairing material in events", async () => {
    const client = new FakeWalletKitClient();
    const transport = createTransport(
      client,
      undefined,
      undefined,
      [],
      false,
      25,
    );
    const states: unknown[] = [];
    transport.subscribe((event) => {
      if (event.type === "pairing") states.push(event.pairing);
    });

    await transport.pair(pairingUri);
    const unrelated = proposalEvent(80);
    unrelated.params.pairingTopic = "e".repeat(64);
    client.emit("session_proposal", unrelated);
    assert.equal(
      (states.at(-1) as { milestone: string }).milestone,
      "awaiting-proposal",
    );
    client.emit("session_proposal", proposalEvent());

    assert.deepEqual(states, [
      { generation: 1, milestone: "pairing", failure: undefined },
      { generation: 1, milestone: "awaiting-proposal", failure: undefined },
      { generation: 1, milestone: "proposal-received", failure: undefined },
    ]);
    assert.doesNotMatch(JSON.stringify(states), /wc:|symKey|Example app/u);
  });

  test("times out a paired relay wait and permits a fresh retry", async () => {
    const client = new FakeWalletKitClient();
    const transport = createTransport(
      client,
      undefined,
      undefined,
      [],
      false,
      1,
    );
    const states: { generation: number; milestone: string }[] = [];
    transport.subscribe((event) => {
      if (event.type === "pairing") states.push(event.pairing);
    });

    await transport.pair(pairingUri);
    await waitFor(() =>
      states.some((state) => state.milestone === "proposal-timeout"),
    );
    await transport.pair(pairingUri);

    assert.deepEqual(
      states.map((state) => [state.generation, state.milestone]),
      [
        [1, "pairing"],
        [1, "awaiting-proposal"],
        [1, "proposal-timeout"],
        [2, "pairing"],
        [2, "awaiting-proposal"],
      ],
    );
  });

  test("bounds and cancels a WalletKit pair call that never settles", async () => {
    const timeoutClient = new FakeWalletKitClient();
    timeoutClient.holdPairs = true;
    const timeoutTransport = createTransport(
      timeoutClient,
      undefined,
      undefined,
      [],
      false,
      1,
    );
    const lateProposalIds: number[] = [];
    timeoutTransport.subscribe((event) => {
      if (event.type === "proposal") lateProposalIds.push(event.proposal.id);
    });
    await assert.rejects(
      timeoutTransport.pair(pairingUri),
      /pairing timed out/u,
    );
    await waitFor(() => timeoutClient.pairingDisconnects.length === 1);
    assert.deepEqual(timeoutClient.pairingDisconnects, ["c".repeat(64)]);
    timeoutClient.emit("session_proposal", proposalEvent(83));
    await waitFor(() => timeoutClient.rejections.length === 1);
    assert.deepEqual(timeoutClient.rejections, [
      { id: 83, reason: { code: 5000, message: "User rejected." } },
    ]);
    assert.deepEqual(lateProposalIds, []);
    timeoutClient.releasePair();
    await waitFor(() => timeoutClient.pairingDisconnects.length === 2);

    const cancelClient = new FakeWalletKitClient();
    cancelClient.holdPairs = true;
    const cancelTransport = createTransport(cancelClient);
    const cancelled = cancelTransport.pair(pairingUri);
    await waitFor(() => cancelClient.pairs.length === 1);
    cancelTransport.cancelPairing();
    await assert.rejects(cancelled, /pairing cancelled/u);
    await waitFor(() => cancelClient.pairingDisconnects.length === 1);
    cancelClient.emit("session_proposal", proposalEvent(84));
    await waitFor(() => cancelClient.rejections.length === 1);
    cancelClient.releasePair();
    await waitFor(() => cancelClient.pairingDisconnects.length === 2);
  });

  test("bounds cancelled pair cleanup and blocks same-topic reuse until it settles", async () => {
    const client = new FakeWalletKitClient();
    client.holdPairs = true;
    const transport = createTransport(client);
    const first = transport.pair(pairingUri);
    await waitFor(() => client.pairs.length === 1);
    transport.cancelPairing();
    await assert.rejects(first, /pairing cancelled/u);
    await assert.rejects(
      transport.pair(pairingUri),
      /pairing cleanup is still pending/u,
    );
    assert.equal(client.pairs.length, 1);

    for (let index = 0; index < 15; index += 1) {
      const pairingTopic = index.toString(16).padStart(2, "0").repeat(32);
      const pairing = transport.pair(pairingUriFor(pairingTopic));
      await waitFor(() => client.pairs.length === index + 2);
      transport.cancelPairing();
      await assert.rejects(pairing, /pairing cancelled/u);
    }
    await assert.rejects(
      transport.pair(pairingUriFor("ff".repeat(32))),
      /Too many WalletConnect pairing cleanups are pending/u,
    );
    assert.equal(client.pairs.length, 16);
  });

  test("keeps a cancelled pairing inadmissible when Core cleanup is offline", async () => {
    const client = new FakeWalletKitClient();
    client.holdPairs = true;
    client.failPairingDisconnects = true;
    const transport = createTransport(client);
    const pairing = transport.pair(pairingUri);
    await waitFor(() => client.pairs.length === 1);

    transport.cancelPairing();
    await assert.rejects(pairing, /pairing cancelled/u);
    await waitFor(() => client.pairingDisconnects.length === 1);
    client.emit("session_proposal", proposalEvent(88));
    await waitFor(() => client.rejections.length === 1);
  });

  test("restores a pending proposal without deleting its no-session pairing", () => {
    const client = new FakeWalletKitClient();
    void client.disconnectSession({ topic });
    client.pendingProposals = { 86: proposalEvent(86).params };
    const proposals: number[] = [];
    const transport = createTransport(client);
    transport.subscribe((event) => {
      if (event.type === "proposal") proposals.push(event.proposal.id);
    });

    transport.setAccount(account, signingHandler());

    assert.deepEqual(client.pairingDisconnects, []);
    assert.deepEqual(proposals, [86]);
  });

  test("projects relay failures into fixed safe categories", async () => {
    const cases = [
      ["network unavailable", "offline"],
      ["project id is not allowlisted", "relay-auth"],
      ["pairing already exists", "expired-or-duplicate"],
      ["subscription rejected", "subscribe"],
      ["opaque remote failure", "unknown"],
    ] as const;
    for (const [failure, category] of cases) {
      const client = new FakeWalletKitClient();
      client.pairFailure = new Error(failure);
      const transport = createTransport(client);
      const states: unknown[] = [];
      transport.subscribe((event) => {
        if (event.type === "pairing") states.push(event.pairing);
      });
      await assert.rejects(transport.pair(pairingUri));
      assert.deepEqual(states.at(-1), {
        generation: 1,
        milestone: "failed",
        failure: category,
      });
      assert.doesNotMatch(JSON.stringify(states), /opaque remote failure/u);
    }
  });

  test("invalidates stale pair completion on close and handles a proposal race", async () => {
    const client = new FakeWalletKitClient();
    client.holdPairs = true;
    const transport = createTransport(
      client,
      undefined,
      undefined,
      [],
      false,
      25,
    );
    const states: { generation: number; milestone: string }[] = [];
    transport.subscribe((event) => {
      if (event.type === "pairing") states.push(event.pairing);
    });

    const cancelledPair = transport.pair(pairingUri);
    await waitFor(() => states.length === 1);
    transport.cancelPairing();
    await assert.rejects(cancelledPair, /pairing cancelled/u);
    client.releasePair();
    await waitFor(() => client.pairingDisconnects.length === 1);
    assert.deepEqual(
      states.map((state) => state.milestone),
      ["pairing", "idle"],
    );

    const racedPair = transport.pair(pairingUri);
    await waitFor(() => states.at(-1)?.milestone === "pairing");
    client.emit("session_proposal", proposalEvent(82));
    client.releasePair();
    await racedPair;
    assert.deepEqual(
      states.slice(-2).map((state) => state.milestone),
      ["pairing", "proposal-received"],
    );
  });
});

describe("WalletConnect transport settlement", () => {
  test("keeps compatible sessions when another chain is enabled", async () => {
    const client = new FakeWalletKitClient();
    const transport = createTransport(client);
    const handler: WalletConnectSigningHandler = {
      personalSign: async (_account, review) => ({
        outcome: "rejected",
        identity: review.identity,
      }),
      cancel: async () => undefined,
    };

    transport.setAccount(account, handler, ["eip155:1"]);
    transport.setAccount(account, handler, ["eip155:1", "eip155:10"]);
    await new Promise((resolve) => setTimeout(resolve, 0));

    const withdrawal = await transport.withdrawAllSessionsForCurrentAccount(
      account.id,
    );
    assert.equal(withdrawal.accountId, account.id);
  });

  test("pauses admission during authority refresh without disconnecting a compatible session", async () => {
    const client = new FakeWalletKitClient();
    const transport = createTransport(client);
    let signingCalls = 0;
    const handler: WalletConnectSigningHandler = {
      personalSign: async (_selected, review) => {
        signingCalls += 1;
        return { outcome: "rejected", identity: review.identity };
      },
      cancel: async () => undefined,
    };
    transport.setAccount(account, handler, ["eip155:1"]);

    transport.suspendAuthorityAdmission(undefined);
    client.emit("session_request", personalSignEvent(701));
    await new Promise((resolve) => setTimeout(resolve, 0));
    assert.equal(signingCalls, 0);
    assert.equal(client.responses.length, 0);
    assert.equal(client.disconnects.length, 0);
    assert.equal(transport.sessionCount(), 1);

    transport.setAccount(account, handler, ["eip155:1", "eip155:10"]);
    await waitFor(() => client.responses.length === 1);
    assert.equal(signingCalls, 1);
    assert.equal(
      (client.responses[0]?.response as { error?: { code?: unknown } }).error
        ?.code,
      4001,
    );
    assert.equal(client.disconnects.length, 0);
    assert.equal(transport.sessionCount(), 1);
  });

  test("keeps configured EIP-155 capabilities exact and revokes on withdrawal", async () => {
    const client = new FakeWalletKitClient();
    client.session.namespaces.eip155.chains = ["eip155:10"];
    client.session.namespaces.eip155.accounts = [
      `eip155:10:${account.address}`,
    ];
    const transport = createTransport(client);
    const handler: WalletConnectSigningHandler = {
      personalSign: async (_account, review) => ({
        outcome: "rejected",
        identity: review.identity,
      }),
      cancel: async () => undefined,
    };

    transport.setAccount(account, handler, ["eip155:10", "eip155:1"]);
    assert.equal(transport.sessionCount(), 1);
    assert.deepEqual(client.disconnects, []);

    transport.setAccount(account, handler, ["eip155:1"]);
    assert.equal(transport.sessionCount(), 0);
    await waitFor(() => client.disconnects.length === 1);
  });

  test("keeps the session chain limit inside a larger configured registry", async () => {
    const client = new FakeWalletKitClient();
    const transport = createTransport(client);
    const chains = Array.from(
      { length: 33 },
      (_, index) => "eip155:" + (index + 1),
    );
    transport.setAccount(account, signingHandler(), chains);
    assert.equal(transport.sessionCount(), 1);

    const oversized = proposalEvent(9208);
    oversized.params.requiredNamespaces.eip155.chains = chains;
    client.pendingProposals = { [oversized.id]: oversized.params };
    client.emit("session_proposal", oversized);
    await assert.rejects(transport.approveProposal(oversized.id, account.id));

    const event = proposalEvent(9209);
    event.params.requiredNamespaces.eip155.chains = ["eip155:33"];
    event.params.optionalNamespaces = {
      eip155: {
        chains,
        methods: ["eth_accounts", "eth_requestAccounts"],
        events: [],
      },
    };
    client.pendingProposals = { [event.id]: event.params };
    client.holdApprovals = true;
    client.emit("session_proposal", event);
    const approval = transport.approveProposal(event.id, account.id);
    await client.approvalStarted;
    const { namespaces } = client.approvals[0] as {
      namespaces: typeof client.session.namespaces;
    };
    assert.equal(namespaces.eip155.chains.length, 32);
    assert.ok(namespaces.eip155.chains.includes("eip155:33"));
    client.releaseApproval({
      ...client.session,
      topic: "e".repeat(64),
      namespaces,
    });
    await approval;

    const restored = new FakeWalletKitClient();
    restored.session.namespaces.eip155.chains = chains;
    restored.session.namespaces.eip155.accounts = chains.map(
      (chain) => chain + ":" + account.address,
    );
    const restoring = createTransport(restored);
    restoring.setAccount(account, signingHandler(), chains);
    await waitFor(() => restored.disconnects.length === 1);
    assert.equal(restoring.sessionCount(), 0);
  });

  test("revokes retained transaction grants on a chain that loses signing support", async () => {
    const client = new FakeWalletKitClient();
    const chains = ["eip155:1", "eip155:8453"];
    client.session.namespaces.eip155.chains = chains;
    client.session.namespaces.eip155.accounts = chains.map(
      (chain) => `${chain}:${account.address}`,
    );
    client.session.namespaces.eip155.methods.push("eth_sendTransaction");
    const transport = createTransport(client);
    const signing = signingHandler();
    const supported = new Set(chains);
    const transactions: WalletConnectTransactionHandler = {
      supportsChain: (chain) => supported.has(chain),
      executeSendTransaction: async () => ({ outcome: "unavailable" }),
      cancel: async () => undefined,
    };
    transport.setAccount(account, signing, chains, undefined, transactions);
    assert.equal(transport.sessionCount(), 1);
    transport.suspendAuthorityAdmission(undefined);
    supported.delete("eip155:8453");
    transport.setAccount(account, signing, chains, undefined, transactions);
    await waitFor(() => client.disconnects.length === 1);
    assert.equal(transport.sessionCount(), 0);
  });

  test("exposes bounded session identity and disconnects only the selected session", async () => {
    const client = new FakeWalletKitClient();
    client.session.peer.metadata.name = "Example".repeat(40);
    const transport = createTransport(client);
    const events: unknown[] = [];
    transport.subscribe((event) => events.push(event));

    const [session] = transport.sessionViews();
    assert.ok(session);
    assert.equal(session.id, topic);
    assert.equal(session.name.length, 120);
    assert.equal(session.url, "https://example.com");
    assert.equal(session.accountAddress, account.address);
    assert.equal(session.accountAvailability, "single");
    assert.equal(session.permissionsAvailable, true);
    assert.deepEqual(session.chains, ["eip155:1"]);
    assert.deepEqual(session.methods, [
      "eth_accounts",
      "eth_requestAccounts",
      "personal_sign",
    ]);
    assert.equal(session.expiresAt, client.session.expiry);

    await transport.disconnectSession(topic);

    assert.deepEqual(client.disconnects, [topic]);
    await waitFor(() => client.pairingDisconnects.length === 1);
    assert.deepEqual(client.pairingDisconnects, ["c".repeat(64)]);
    assert.equal(transport.sessionCount(), 0);
    assert.deepEqual(transport.sessionViews(), []);
    assert.ok(
      events.some(
        (event) =>
          typeof event === "object" &&
          event !== null &&
          "type" in event &&
          event.type === "sessions-changed",
      ),
    );
    client.emit("session_proposal", proposalEvent(85));
    await waitFor(() => client.rejections.length === 1);
    assert.equal(
      events.some(
        (event) =>
          typeof event === "object" &&
          event !== null &&
          "type" in event &&
          event.type === "proposal",
      ),
      false,
    );
    await assert.rejects(transport.disconnectSession("not-a-topic"));
  });

  test("deduplicates pairing teardown when disconnecting all sessions", async () => {
    const client = new FakeWalletKitClient();
    const secondTopic = "e".repeat(64);
    client.installSession({ ...client.session, topic: secondTopic });
    const transport = createTransport(client);

    await transport.disconnectAllSessions();

    assert.deepEqual(client.disconnects, [topic, secondTopic]);
    await waitFor(() => client.pairingDisconnects.length === 1);
    assert.deepEqual(client.pairingDisconnects, ["c".repeat(64)]);
  });

  test("reports pairing teardown failure and retries it after restart", async () => {
    const storage = new MemoryStore();
    const revocations = new WalletConnectRevocationStore(storage);
    const pairingCleanup = new WalletConnectPairingCleanupStore(storage);
    const client = new FakeWalletKitClient();
    client.failPairingDisconnects = true;
    const first = createTransport(
      client,
      new WalletConnectRequestJournal({ storage }),
      revocations,
      [],
      false,
      undefined,
      undefined,
      new WalletConnectApprovalDenialStore(new MemoryStore()),
      [],
      pairingCleanup,
    );

    await assert.rejects(
      first.disconnectSession(topic),
      /session could not disconnect/u,
    );
    assert.deepEqual(client.pairingDisconnects, ["c".repeat(64)]);
    assert.deepEqual(await revocations.list(), [topic]);
    client.emit("session_proposal", proposalEvent(87));
    await waitFor(() => client.rejections.length === 1);

    const restarted = createTransport(
      client,
      new WalletConnectRequestJournal({ storage }),
      revocations,
      (await revocations.list()) ?? [],
      false,
      undefined,
      undefined,
      new WalletConnectApprovalDenialStore(new MemoryStore()),
      [],
      pairingCleanup,
      (await pairingCleanup.list()) ?? [],
    );
    await assert.rejects(
      restarted.disconnectSession(topic),
      /session is no longer available/u,
    );
    await waitFor(() => client.pairingDisconnects.length === 2);
    client.emit("session_proposal", proposalEvent(89));
    await waitFor(() => client.rejections.length >= 3);

    client.failPairingDisconnects = false;
    restarted.setAccount(account, signingHandler());
    await waitFor(() => client.pairingDisconnects.length === 3);
    assert.deepEqual(client.pairingDisconnects, [
      "c".repeat(64),
      "c".repeat(64),
      "c".repeat(64),
    ]);
  });

  test("tears down the exact unshared pairing after a peer session delete", async () => {
    const client = new FakeWalletKitClient();
    const transport = createTransport(client);

    client.removeSession(topic);
    client.emit("session_delete", { topic });

    await waitFor(() => client.pairingDisconnects.length === 1);
    assert.deepEqual(client.pairingDisconnects, ["c".repeat(64)]);
    assert.equal(transport.sessionCount(), 0);
  });

  test("fails closed on ambiguous session accounts", () => {
    const client = new FakeWalletKitClient();
    client.session.namespaces.eip155.accounts.push(
      "eip155:1:0x0000000000000000000000000000000000000001",
      "eip155:1:not-an-address",
    );
    client.session.expiry = Number.NaN;

    const [session] = createTransport(client).sessionViews();
    assert.ok(session);
    assert.equal(session.accountAddress, null);
    assert.equal(session.accountAvailability, "multiple");
    assert.equal(session.permissionsAvailable, true);
    assert.equal(session.expiresAt, null);
  });

  test("derives EIP-155 networks from accounts and ignores foreign methods", () => {
    const client = new FakeWalletKitClient();
    client.session.namespaces.eip155.chains = undefined as never;
    const namespaces = client.session.namespaces as unknown as Record<
      string,
      {
        chains?: string[];
        accounts: string[];
        methods: string[];
        events: never[];
      }
    >;
    namespaces.solana = {
      chains: ["solana:mainnet"],
      accounts: ["solana:mainnet:not-an-evm-address"],
      methods: ["solana_signTransaction"],
      events: [],
    };

    const [session] = createTransport(client).sessionViews();
    assert.ok(session);
    assert.equal(session.permissionsAvailable, true);
    assert.deepEqual(session.chains, ["eip155:1"]);
    assert.doesNotMatch(session.methods.join(","), /solana/u);
  });

  test("withdraws an oversized or malformed permission projection", () => {
    const oversized = new FakeWalletKitClient();
    oversized.session.namespaces.eip155.methods = Array.from(
      { length: 33 },
      () => "eth_accounts",
    );
    const [duplicateMethods] = createTransport(oversized).sessionViews();
    assert.ok(duplicateMethods);
    assert.equal(duplicateMethods.permissionsAvailable, false);
    assert.deepEqual(duplicateMethods.methods, []);
    assert.deepEqual(duplicateMethods.chains, []);

    const malformed = new FakeWalletKitClient();
    (
      malformed.session.namespaces.eip155 as unknown as {
        methods: unknown;
      }
    ).methods = "eth_accounts";
    const [invalid] = createTransport(malformed).sessionViews();
    assert.ok(invalid);
    assert.equal(invalid.permissionsAvailable, false);
  });

  test("does not present a partial account from oversized session authority", () => {
    const client = new FakeWalletKitClient();
    client.session.namespaces.eip155.accounts = Array.from(
      { length: 65 },
      () => `eip155:1:${account.address}`,
    );

    const [session] = createTransport(client).sessionViews();
    assert.ok(session);
    assert.equal(session.accountAddress, null);
    assert.equal(session.accountAvailability, "not-reported");
    assert.equal(session.permissionsAvailable, false);
  });

  test("rejects malformed or duplicate chain capabilities before mutation", () => {
    const client = new FakeWalletKitClient();
    const transport = createTransport(client);

    assert.throws(() => transport.setAccount(account, undefined, []));
    assert.throws(() =>
      transport.setAccount(account, undefined, ["eip155:01"]),
    );
    assert.throws(() =>
      transport.setAccount(account, undefined, ["eip155:1", "eip155:1"]),
    );
    assert.equal(transport.sessionCount(), 1);
    assert.deepEqual(client.disconnects, []);
  });

  test("keeps a failed disconnect durably revoked across restart", async () => {
    const storage = new MemoryStore();
    const firstClient = new FakeWalletKitClient();
    firstClient.failDisconnects = true;
    const first = createTransport(
      firstClient,
      new WalletConnectRequestJournal({ storage }),
      new WalletConnectRevocationStore(storage),
    );
    first.setAccount(account, {
      personalSign: async (_account, review) => ({
        outcome: "rejected",
        identity: review.identity,
      }),
      cancel: async () => undefined,
    });
    await assert.rejects(first.disconnectAllSessions());

    const restoredRevocations = new WalletConnectRevocationStore(storage);
    const revoked = await restoredRevocations.list();
    assert.deepEqual(revoked, [topic]);
    if (!revoked) assert.fail("revocation state must reload");
    const restoredClient = new FakeWalletKitClient();
    const restored = createTransport(
      restoredClient,
      new WalletConnectRequestJournal({ storage }),
      restoredRevocations,
      revoked,
    );
    let signingCalls = 0;
    restored.setAccount(account, {
      personalSign: async (_account, review) => {
        signingCalls += 1;
        return { outcome: "rejected", identity: review.identity };
      },
      cancel: async () => undefined,
    });
    assert.equal(restored.sessionCount(), 0);
    restoredClient.emit("session_request", personalSignEvent());
    await new Promise((resolve) => setTimeout(resolve, 10));
    assert.equal(signingCalls, 0);
    assert.equal(restoredClient.responses.length, 0);
  });

  test("does not call the SDK when durable revocation fails", async () => {
    const revocationStorage = new MemoryStore();
    const client = new FakeWalletKitClient();
    const transport = createTransport(
      client,
      new WalletConnectRequestJournal({ storage: new MemoryStore() }),
      new WalletConnectRevocationStore(revocationStorage),
    );
    transport.setAccount(account, {
      personalSign: async (_account, review) => ({
        outcome: "rejected",
        identity: review.identity,
      }),
      cancel: async () => undefined,
    });
    revocationStorage.failWrites = true;

    await assert.rejects(transport.disconnectAllSessions());

    assert.equal(transport.sessionCount(), 0);
    assert.deepEqual(client.disconnects, []);
  });

  test("fingerprints all bounded content of equal-length requests", async () => {
    const client = new FakeWalletKitClient();
    client.failResponses = 1;
    const transport = createTransport(client);
    let signingCalls = 0;
    transport.setAccount(account, {
      personalSign: async (_account, review) => {
        signingCalls += 1;
        return { outcome: "rejected", identity: review.identity };
      },
      cancel: async () => undefined,
    });
    const first = personalSignEvent(88);
    first.params.request.params = ["a".repeat(8_000), account.address];
    client.emit("session_request", first);
    await waitFor(() => client.responses.length === 1);

    const second = personalSignEvent(88);
    second.params.request.params = ["b".repeat(8_000), account.address];
    client.emit("session_request", second);
    await new Promise((resolve) => setTimeout(resolve, 10));
    assert.equal(client.responses.length, 1);
    assert.equal(signingCalls, 1);
  });

  test("uses one immutable request snapshot for journaling and review", async () => {
    const storage = new BlockingWriteStore();
    const client = new FakeWalletKitClient();
    const transport = createTransport(
      client,
      new WalletConnectRequestJournal({ storage }),
    );
    let signingCalls = 0;
    transport.setAccount(account, {
      personalSign: async (_account, review) => {
        signingCalls += 1;
        assert.equal(review.messageHex, "0x68656c6c6f");
        return { outcome: "rejected", identity: review.identity };
      },
      cancel: async () => undefined,
    });
    const event = personalSignEvent(87);
    client.emit("session_request", event);
    await storage.writing;
    event.params.request.params[0] = "changed after fingerprint";
    event.id = 999;
    event.topic = "b".repeat(64);
    storage.allowWrite();

    await waitFor(() => client.responses.length === 1);
    assert.equal(signingCalls, 1);
    assert.equal(client.responses[0]?.topic, topic);
    assert.equal((client.responses[0]?.response as { id?: unknown }).id, 87);
  });

  test("rejects oversized requests before native review", async () => {
    const client = new FakeWalletKitClient();
    const transport = createTransport(client);
    let signingCalls = 0;
    transport.setAccount(account, {
      personalSign: async (_account, review) => {
        signingCalls += 1;
        return { outcome: "rejected", identity: review.identity };
      },
      cancel: async () => undefined,
    });
    const event = personalSignEvent(89);
    event.params.request.params = ["a".repeat(8 * 1_024 + 1), account.address];

    client.emit("session_request", event);
    await waitFor(() => client.responses.length === 1);

    assert.equal(signingCalls, 0);
    const response = client.responses[0]?.response as {
      error?: { code?: unknown };
    };
    assert.equal(response.error?.code, 4100);
  });

  test("rejects a malformed oversized expiry before fingerprinting", async () => {
    const client = new FakeWalletKitClient();
    const transport = createTransport(client);
    let signingCalls = 0;
    transport.setAccount(account, {
      personalSign: async (_account, review) => {
        signingCalls += 1;
        return { outcome: "rejected", identity: review.identity };
      },
      cancel: async () => undefined,
    });
    const event = personalSignEvent(90) as unknown as {
      params: { request: { expiryTimestamp: unknown } };
    };
    event.params.request.expiryTimestamp = "9".repeat(100_000);

    client.emit("session_request", event);
    await waitFor(() => client.responses.length === 1);

    assert.equal(signingCalls, 0);
    const response = client.responses[0]?.response as {
      error?: { code?: unknown };
    };
    assert.equal(response.error?.code, 4100);
  });

  test("advertises typed-data only when its exact native handler is composed", async () => {
    const client = new FakeWalletKitClient();
    client.session.namespaces.eip155.methods.push("eth_signTypedData_v4");
    const transport = createTransport(client);
    let typedSigningCalls = 0;

    transport.setAccount(account, {
      personalSign: async (_account, review) => ({
        outcome: "rejected",
        identity: review.identity,
      }),
      eip712V4: async (_account, review) => {
        typedSigningCalls += 1;
        return { outcome: "rejected", identity: review.identity };
      },
      cancel: async () => undefined,
    });

    assert.equal(transport.sessionCount(), 1);
    client.emit("session_request", eip712V4Event("{}"));
    await waitFor(() => client.responses.length === 1);
    assert.equal(typedSigningCalls, 0);
    const response = client.responses[0]?.response as {
      error?: { code?: unknown };
    };
    assert.equal(response.error?.code, 4100);
  });

  test("keeps wallet-call methods unadvertised and unhandled", async () => {
    const client = new FakeWalletKitClient();
    const transport = createTransport(client);
    client.session.namespaces.eip155.methods.push("wallet_sendCalls");
    transport.setAccount(account, {
      personalSign: async (_account, review) => ({
        outcome: "rejected",
        identity: review.identity,
      }),
      cancel: async () => undefined,
    });

    assert.equal(transport.sessionCount(), 0);
    await waitFor(() => client.disconnects.length === 1);
    for (const method of [
      "wallet_sendCalls",
      "wallet_getCallsStatus",
      "wallet_showCallsStatus",
      "wallet_getCapabilities",
    ]) {
      client.emit("session_request", walletCallEvent(method));
    }
    await new Promise((resolve) => setTimeout(resolve, 10));
    assert.equal(client.responses.length, 0);
  });

  test("requires both signing and wallet-call handlers for advertisement", async () => {
    const client = new FakeWalletKitClient();
    client.session.namespaces.eip155.methods.push(...walletCallMethods);
    const transport = createTransport(client);
    const walletCalls: WalletConnectWalletCallHandler = {
      supportsChain: () => true,
      executeSendCalls: async () => ({ outcome: "unavailable" }),
      readStatus: async () => undefined,
      showStatus: async () => undefined,
      cancel: async () => undefined,
    };

    transport.setAccount(account, undefined, ["eip155:1"], walletCalls);

    assert.equal(transport.sessionCount(), 0);
    await waitFor(() => client.disconnects.length === 1);
  });

  test("routes eth_sendTransaction only through its qualified handler", async () => {
    const client = new FakeWalletKitClient();
    client.session.namespaces.eip155.methods.push("eth_sendTransaction");
    const transport = createTransport(client);
    let calls = 0;
    const transactions: WalletConnectTransactionHandler = {
      supportsChain: (chainId) => chainId === "eip155:1",
      executeSendTransaction: async (request) => {
        calls += 1;
        assert.equal(request.account.id, account.id);
        return Object.freeze({
          outcome: "submitted" as const,
          transactionHash: `0x${"a".repeat(64)}`,
        });
      },
      cancel: async () => undefined,
    };
    transport.setAccount(
      account,
      signingHandler(),
      ["eip155:1"],
      undefined,
      transactions,
    );
    client.emit("session_request", {
      topic,
      id: 75,
      params: {
        chainId: "eip155:1",
        request: {
          method: "eth_sendTransaction",
          params: [{ to: "0xbBbBBBBbbBBBbbbBbbBbbbbBBbBbbbbBbBbbBBbB" }],
          expiryTimestamp: Math.floor(Date.now() / 1_000) + 300,
        },
      },
    });
    await waitFor(() => client.responses.length === 1);
    assert.equal(calls, 1);
    const response = client.responses[0]?.response as { result?: unknown };
    assert.equal(response.result, `0x${"a".repeat(64)}`);
  });

  test("admits equivalent type-2 transaction fields on Base", async () => {
    const client = new FakeWalletKitClient();
    client.session.namespaces.eip155.chains = ["eip155:8453"];
    client.session.namespaces.eip155.accounts = [
      `eip155:8453:${account.address}`,
    ];
    client.session.namespaces.eip155.methods.push("eth_sendTransaction");
    const transport = createTransport(client);
    let calls = 0;
    const transactions: WalletConnectTransactionHandler = {
      supportsChain: (chainId) => chainId === "eip155:8453",
      executeSendTransaction: async (request) => {
        calls += 1;
        assert.equal(request.chainId, "eip155:8453");
        assert.deepEqual(request.transaction, {
          to: "0xbBbBBBBbbBBBbbbBbbBbbbbBBbBbbbbBbBbbBBbB",
          data: "0x1234",
          value: 0n,
          nonce: 0n,
          requestedGasLimit: 55_000n,
        });
        return Object.freeze({
          outcome: "submitted" as const,
          transactionHash: `0x${"b".repeat(64)}`,
        });
      },
      cancel: async () => undefined,
    };
    transport.setAccount(
      account,
      signingHandler(),
      ["eip155:8453"],
      undefined,
      transactions,
    );
    client.emit("session_request", {
      topic,
      id: 751,
      params: {
        chainId: "eip155:8453",
        request: {
          method: "eth_sendTransaction",
          params: [
            {
              from: account.address,
              to: "0xbBbBBBBbbBBBbbbBbbBbbbbBBbBbbbbBbBbbBBbB",
              data: "0x1234",
              input: "0x1234",
              gas: 55_000,
              gasLimit: "0xd6d8",
              chainId: 8453,
              type: "0x2",
              accessList: [],
              nonce: "0x0",
            },
          ],
          expiryTimestamp: Math.floor(Date.now() / 1_000) + 300,
        },
      },
    });
    await waitFor(() => client.responses.length === 1);
    assert.equal(calls, 1);
    const response = client.responses[0]?.response as { result?: unknown };
    assert.equal(response.result, `0x${"b".repeat(64)}`);
  });

  test("rejects conflicting transaction fields before invoking the qualified handler", async () => {
    const client = new FakeWalletKitClient();
    client.session.namespaces.eip155.methods.push("eth_sendTransaction");
    const transport = createTransport(client);
    let calls = 0;
    transport.setAccount(account, signingHandler(), ["eip155:1"], undefined, {
      supportsChain: () => true,
      executeSendTransaction: async () => {
        calls += 1;
        return { outcome: "unavailable" };
      },
      cancel: async () => undefined,
    });
    const invalid = [
      { input: "0xabcd" },
      { gas: "0xd6d8", gasLimit: "0xd6d9" },
      { chainId: 8453 },
      { from: "0x0000000000000000000000000000000000000003" },
      { type: 1 },
      { nonce: "0x20000000000000" },
    ];
    for (const [index, fields] of invalid.entries()) {
      const event = transactionEvent(7_520 + index, "eip155:1");
      Object.assign(event.params.request.params[0]!, fields);
      client.emit("session_request", event);
      await waitFor(() => client.responses.length === index + 1);
      const response = client.responses[index]?.response as {
        error?: { code: number };
      };
      assert.equal(response.error?.code, -32602);
    }
    assert.equal(calls, 0);
  });

  test("continues the same Base request after a confirmed network switch", async () => {
    const client = new FakeWalletKitClient();
    const transport = createTransport(client);
    const mainnet = "eip155:1";
    const base = "eip155:8453";
    const chains = [mainnet, base];
    const signing = signingHandler();
    client.session.namespaces.eip155.chains = chains;
    client.session.namespaces.eip155.accounts = chains.map(
      (chain) => chain + ":" + account.address,
    );
    client.session.namespaces.eip155.methods.push("eth_sendTransaction");
    let selected = mainnet;
    let interruptAfterSelection = false;
    const prompts: { chainId: string; answer: (approved: boolean) => void }[] =
      [];
    const protectedReviewIds: number[] = [];
    const networkConfirmations: string[] = [];
    transport.subscribe((event) => {
      if (event.type === "signing-network-selected")
        networkConfirmations.push(event.chainId);
    });
    const transactions: WalletConnectTransactionHandler = {
      supportsChain: (chain) => chains.includes(chain),
      async executeSendTransaction(request) {
        if (request.chainId !== selected) {
          if (!request.selectNetwork) return { outcome: "select-network" };
          const result = await request.selectNetwork();
          if (result === "rejected") return { outcome: "rejected" };
          if (result !== "approved") return { outcome: "unavailable" };
          if (interruptAfterSelection) {
            transport.suspendAuthorityAdmission(undefined);
            refresh();
          }
        }
        assert.equal(selected, request.chainId);
        await request.recheckImmediatelyBeforeNative?.();
        protectedReviewIds.push(request.id);
        return { outcome: "rejected" };
      },
      cancel: async () => undefined,
    };
    const chainHandler: WalletConnectChainHandler = {
      async switchChain({ chainId, assertCurrent }) {
        const approved = await new Promise<boolean>((answer) => {
          prompts.push({ chainId, answer });
        });
        if (!approved) return "rejected";
        assertCurrent();
        selected = chainId;
        refresh();
        return "approved";
      },
    };
    const refresh = () =>
      transport.setAccount(
        account,
        signing,
        chains,
        undefined,
        transactions,
        chainHandler,
      );
    refresh();
    const send = (id: number, chainId: string) =>
      client.emit("session_request", {
        topic,
        id,
        params: {
          chainId,
          request: {
            method: "eth_sendTransaction",
            params: [
              {
                to: "0xbBbBBBBbbBBBbbbBbbBbbbbBBbBbbbbBbBbbBBbB",
                data: "0x1234",
              },
            ],
            expiryTimestamp: Math.floor(Date.now() / 1_000) + 300,
          },
        },
      });

    send(9211, base);
    await waitFor(() => prompts.length === 1);
    assert.equal(prompts[0]?.chainId, base);
    assert.deepEqual(protectedReviewIds, []);
    prompts[0]?.answer(false);
    await waitFor(() => client.responses.length === 1);
    assert.equal(
      (client.responses[0]?.response as { error?: { code: number } }).error
        ?.code,
      4001,
    );
    assert.equal(selected, mainnet);
    assert.deepEqual(networkConfirmations, []);

    send(9212, base);
    await waitFor(() => prompts.length === 2);
    assert.deepEqual(protectedReviewIds, []);
    prompts[1]?.answer(true);
    await waitFor(() => client.responses.length === 2);
    assert.equal(selected, base);
    assert.deepEqual(protectedReviewIds, [9212]);
    assert.deepEqual(networkConfirmations, [base]);
    assert.equal(transport.sessionCount(), 1);

    send(9213, mainnet);
    await waitFor(() => prompts.length === 3);
    transport.suspendAuthorityAdmission(undefined);
    refresh();
    prompts[2]?.answer(true);
    await waitFor(() => client.responses.length === 3);
    assert.equal(selected, base);
    assert.deepEqual(protectedReviewIds, [9212]);
    assert.deepEqual(networkConfirmations, [base]);

    interruptAfterSelection = true;
    send(9214, mainnet);
    await waitFor(() => prompts.length === 4);
    prompts[3]?.answer(true);
    await waitFor(() => client.responses.length === 4);
    assert.equal(selected, mainnet);
    assert.deepEqual(protectedReviewIds, [9212]);
  });

  test("prepares a second Base request while the first relay acknowledgement is pending", async () => {
    const client = new FakeWalletKitClient();
    const transport = createTransport(client);
    const base = "eip155:8453";
    client.session.namespaces.eip155.chains = [base];
    client.session.namespaces.eip155.accounts = [`${base}:${account.address}`];
    client.session.namespaces.eip155.methods.push("eth_sendTransaction");
    let acknowledgeFirstResponse: () => void = () => undefined;
    const firstAcknowledgement = new Promise<void>((resolve) => {
      acknowledgeFirstResponse = resolve;
    });
    const recordResponse = client.respondSessionRequest.bind(client);
    client.respondSessionRequest = async (input) => {
      await recordResponse(input);
      if ((input.response as { id: number }).id === 9221) {
        await firstAcknowledgement;
      }
    };
    const firstOperation = `txop:${"1".repeat(32)}`;
    const nextOperation = `txop:${"2".repeat(32)}`;
    const phases: unknown[] = [];
    transport.subscribe((event) => {
      if (event.type === "transaction-feedback") phases.push(event.feedback);
    });
    const transactions: WalletConnectTransactionHandler = {
      supportsChain: (chain) => chain === base,
      async executeSendTransaction(request) {
        if (request.id === 9222) {
          return { outcome: "failed", reason: "pending-nonce-mismatch" };
        }
        await request.recheckImmediatelyBeforeNative?.();
        request.onSubmitting?.(
          request.id === 9221 ? firstOperation : nextOperation,
        );
        return { outcome: "submitted", transactionHash: `0x${"b".repeat(64)}` };
      },
      cancel: async () => undefined,
    };
    transport.setAccount(
      account,
      signingHandler(),
      [base],
      undefined,
      transactions,
    );
    const send = (id: number) =>
      client.emit("session_request", {
        topic,
        id,
        params: {
          chainId: base,
          request: {
            method: "eth_sendTransaction",
            params: [
              {
                to: "0x4200000000000000000000000000000000000006",
                data: "0xd0e30db0",
                value: "0x1",
              },
            ],
            expiryTimestamp: Math.floor(Date.now() / 1_000) + 300,
          },
        },
      });
    try {
      send(9221);
      await waitFor(() => client.responses.length === 1);
      send(9222);
      await waitFor(() => client.responses.length === 2);
      send(9223);
      await waitFor(() => client.responses.length === 3);
      const failed = client.responses[1]?.response as {
        error: { code: number };
      };
      assert.equal(failed.error.code, -32603);
      const status = (phase: string, operationId?: string) => ({
        phase,
        chainId: base,
        accountId: account.id,
        ...(operationId && { operationId }),
      });
      assert.deepEqual(phases, [
        status("preparing"),
        status("submitting", firstOperation),
        status("submitted", firstOperation),
        status("preparing"),
        {
          ...status("failed"),
          message:
            "The network's pending and confirmed transaction counts differ. Check Activity before retrying.",
        },
        status("preparing"),
        status("submitting", nextOperation),
        status("submitted", nextOperation),
      ]);
    } finally {
      acknowledgeFirstResponse();
    }
  });

  test("retries a later signed reply while an earlier retry waits for acknowledgement", async () => {
    const client = new FakeWalletKitClient();
    const journal = new WalletConnectRequestJournal({
      storage: new MemoryStore(),
    });
    const transport = createTransport(client, journal, undefined, [], true);
    const reviewed: number[] = [];
    const signing = signingHandler();
    client.session.namespaces.eip155.methods.push("eth_sendTransaction");
    const transactions: WalletConnectTransactionHandler = {
      supportsChain: (id) => id === "eip155:1",
      async executeSendTransaction(request) {
        reviewed.push(request.id);
        return { outcome: "submitted", transactionHash: `0x${"a".repeat(64)}` };
      },
      cancel: async () => undefined,
    };
    const configure = () =>
      transport.setAccount(
        account,
        signing,
        ["eip155:1"],
        undefined,
        transactions,
      );
    configure();

    let releaseEarlierReply = () => {};
    const earlierAcknowledgement = new Promise<void>((resolve) => {
      releaseEarlierReply = resolve;
    });
    const attempts = new Map<number, number>();
    const respond = client.respondSessionRequest.bind(client);
    client.respondSessionRequest = async (input) => {
      const id = (input.response as { id: number }).id;
      const attempt = (attempts.get(id) ?? 0) + 1;
      attempts.set(id, attempt);
      await respond(input);
      if (attempt === 1) throw new Error("transient relay error");
      if (id === 9231) await earlierAcknowledgement;
    };
    try {
      client.emit("session_request", transactionEvent(9231, "eip155:1"));
      await waitFor(() => attempts.get(9231) === 1);
      configure();
      await waitFor(() => attempts.get(9231) === 2);
      client.emit("session_request", transactionEvent(9232, "eip155:1"));
      for (
        let attempt = 0;
        attempt < 250 && attempts.get(9232) !== 2;
        attempt += 1
      ) {
        await new Promise((resolve) => setTimeout(resolve, 20));
      }
      assert.equal(attempts.get(9232), 2);
      assert.deepEqual(reviewed, [9231, 9232]);
      const pending = await journal.listPendingSettlements();
      assert.deepEqual(
        pending?.map(({ id }) => id),
        [9231],
      );
    } finally {
      releaseEarlierReply();
    }
  });

  test("an expiry before journal claim does not hold a later transaction review", async () => {
    const client = new FakeWalletKitClient();
    let clockOffset = 3;
    const journal = new WalletConnectRequestJournal({
      storage: new MemoryStore(),
      nowSeconds: () => Math.floor(Date.now() / 1_000) + clockOffset,
    });
    const transport = createTransport(client, journal, undefined, [], true);
    const reviewed: number[] = [];
    client.session.namespaces.eip155.methods.push("eth_sendTransaction");
    const transactions: WalletConnectTransactionHandler = {
      supportsChain: (id) => id === "eip155:1",
      async executeSendTransaction(request) {
        reviewed.push(request.id);
        return { outcome: "rejected" };
      },
      cancel: async () => undefined,
    };
    transport.setAccount(
      account,
      signingHandler(),
      ["eip155:1"],
      undefined,
      transactions,
    );
    let releaseDeniedReply = () => {};
    const deniedAcknowledgement = new Promise<void>((resolve) => {
      releaseDeniedReply = resolve;
    });
    const respond = client.respondSessionRequest.bind(client);
    client.respondSessionRequest = async (input) => {
      await respond(input);
      if ((input.response as { id: number }).id === 9233)
        await deniedAcknowledgement;
    };
    try {
      client.emit(
        "session_request",
        transactionEvent(9233, "eip155:1", Math.floor(Date.now() / 1_000) + 1),
      );
      await waitFor(() => client.responses.length === 1);
      assert.equal(
        (client.responses[0]?.response as { error?: { code: number } }).error
          ?.code,
        4100,
      );
      clockOffset = 0;
      client.emit("session_request", transactionEvent(9234, "eip155:1"));
      await waitFor(() => client.responses.length === 2);
      assert.deepEqual(reviewed, [9234]);
    } finally {
      releaseDeniedReply();
    }
  });

  test("releases the next review after the asset decision even while its reply is pending", async () => {
    const client = new FakeWalletKitClient();
    const transport = createTransport(client, undefined, undefined, [], true);
    client.session.namespaces.eip155.methods.push(
      "wallet_watchAsset",
      "eth_sendTransaction",
    );
    let nativeStarts = 0;
    const transactions: WalletConnectTransactionHandler = {
      supportsChain: (id) => id === "eip155:1",
      async executeSendTransaction() {
        assert.equal(transport.pendingSafeMethodReviews().length, 0);
        nativeStarts += 1;
        return { outcome: "rejected" };
      },
      cancel: async () => undefined,
    };
    transport.setAccount(
      account,
      signingHandler(),
      ["eip155:1"],
      undefined,
      transactions,
      undefined,
      undefined,
      safetyRuntime([]),
    );
    let releaseAssetReply = () => {};
    const assetAck = new Promise<void>((resolve) => {
      releaseAssetReply = resolve;
    });
    const respond = client.respondSessionRequest.bind(client);
    client.respondSessionRequest = async (input) => {
      await respond(input);
      if ((input.response as { id: number }).id === 9235) await assetAck;
    };
    try {
      client.emit("session_request", watchAssetEvent(9235));
      await waitFor(() => transport.pendingSafeMethodReviews().length === 1);
      client.emit("session_request", transactionEvent(9236, "eip155:1"));
      client.emit("session_request", walletCallEvent("eth_accounts", 9237));
      await waitFor(() => client.responses.length === 1);
      assert.equal((client.responses[0]?.response as { id: number }).id, 9237);
      assert.equal(nativeStarts, 0);
      const review = transport.pendingSafeMethodReviews()[0];
      assert.ok(review);
      assert.equal(
        await transport.rejectSafeMethodReview(review.reviewId),
        true,
      );
      await waitFor(() => client.responses.length === 3);
      assert.equal(nativeStarts, 1);
    } finally {
      releaseAssetReply();
      await transport.rejectAllSafeMethodReviews();
    }
  });

  test("releases an expired asset review and continues the next queued review", async () => {
    const client = new FakeWalletKitClient();
    const transport = createTransport(client, undefined, undefined, [], true);
    client.session.namespaces.eip155.methods.push(
      "wallet_watchAsset",
      "eth_sendTransaction",
    );
    let nativeStarts = 0;
    const transactions: WalletConnectTransactionHandler = {
      supportsChain: (id) => id === "eip155:1",
      async executeSendTransaction() {
        assert.equal(transport.pendingSafeMethodReviews().length, 0);
        nativeStarts += 1;
        return { outcome: "rejected" };
      },
      cancel: async () => undefined,
    };
    const events: string[] = [];
    const runtime = safetyRuntime(events);
    transport.setAccount(
      account,
      signingHandler(),
      ["eip155:1"],
      undefined,
      transactions,
      undefined,
      undefined,
      runtime,
    );
    const request = watchAssetEvent(9238);
    request.params.request.expiryTimestamp = Math.ceil(Date.now() / 1_000) + 1;
    try {
      client.emit("session_request", request);
      await waitFor(() => transport.pendingSafeMethodReviews().length === 1);
      client.emit("session_request", transactionEvent(9239, "eip155:1"));
      for (let attempt = 0; attempt < 150 && nativeStarts === 0; attempt += 1) {
        await new Promise((resolve) => setTimeout(resolve, 20));
      }
      assert.deepEqual(events.slice(0, 2), ["present", "reject"]);
      assert.equal(nativeStarts, 1);
    } finally {
      await transport.rejectAllSafeMethodReviews();
    }
  });

  test("confirms a standalone switch only after selecting the signing network", async () => {
    const client = new FakeWalletKitClient();
    const transport = createTransport(client, undefined, undefined, [], true);
    client.session.namespaces.eip155.methods.push("wallet_switchEthereumChain");
    const confirmations: unknown[] = [];
    transport.subscribe((event) => {
      if (event.type === "signing-network-selected") confirmations.push(event);
    });
    const decisions: ((approved: boolean) => void)[] = [];
    const chainHandler: WalletConnectChainHandler = {
      async switchChain({ chainId, assertCurrent }) {
        assert.equal(chainId, "eip155:8453");
        const approved = await new Promise<boolean>((resolve) =>
          decisions.push(resolve),
        );
        if (!approved) return "rejected";
        assertCurrent();
        return "approved";
      },
    };
    transport.setAccount(
      account,
      signingHandler(),
      ["eip155:1", "eip155:8453"],
      undefined,
      undefined,
      chainHandler,
    );
    client.emit(
      "session_request",
      walletCallEvent("wallet_switchEthereumChain", 9241, [
        { chainId: "0x2105" },
      ]),
    );
    await waitFor(() => decisions.length === 1);
    assert.deepEqual(confirmations, []);
    decisions[0]?.(false);
    await waitFor(() => client.responses.length === 1);
    assert.deepEqual(confirmations, []);
    client.emit(
      "session_request",
      walletCallEvent("wallet_switchEthereumChain", 9242, [
        { chainId: "0x2105" },
      ]),
    );
    await waitFor(() => decisions.length === 2);
    assert.deepEqual(confirmations, []);
    decisions[1]?.(true);
    await waitFor(() => client.responses.length === 2);
    assert.deepEqual(confirmations, [
      {
        type: "signing-network-selected",
        accountId: account.id,
        chainId: "eip155:8453",
      },
    ]);
  });

  test("rechecks a warning acknowledgement at request, queued, and pre-native boundaries", async () => {
    const client = new FakeWalletKitClient();
    client.session.namespaces.eip155.methods.push("eth_sendTransaction");
    const transport = createTransport(client);
    const events: string[] = [];
    const warnings: { reviewId: string; fingerprint: string }[] = [];
    transport.subscribe((event) => {
      if (event.type === "guardrail-warning") {
        warnings.push({
          reviewId: event.reviewId,
          fingerprint: event.fingerprint,
        });
      }
    });
    let calls = 0;
    const transactions: WalletConnectTransactionHandler = {
      supportsChain: () => true,
      async executeSendTransaction(request) {
        await request.recheckImmediatelyBeforeNative?.();
        calls += 1;
        return {
          outcome: "submitted" as const,
          transactionHash: `0x${"b".repeat(64)}`,
        };
      },
      cancel: async () => undefined,
    };
    transport.setAccount(
      account,
      signingHandler(),
      ["eip155:1"],
      undefined,
      transactions,
      undefined,
      undefined,
      safetyRuntime(events, { warnGuardrail: true }),
    );
    client.emit("session_request", {
      topic,
      id: 76,
      params: {
        chainId: "eip155:1",
        request: {
          method: "eth_sendTransaction",
          params: [{ to: "0xbBbBBBBbbBBBbbbBbbBbbbbBBbBbbbbBbBbbBBbB" }],
          expiryTimestamp: Math.floor(Date.now() / 1_000) + 300,
        },
      },
    });
    await waitFor(() => warnings.length === 1);
    const warning = warnings[0];
    assert.ok(warning);
    assert.equal(
      transport.approveGuardrailWarning(
        warning.reviewId,
        `0x${"3".repeat(64)}`,
      ),
      false,
    );
    assert.equal(
      transport.approveGuardrailWarning(warning.reviewId, warning.fingerprint),
      true,
    );
    await waitFor(() => client.responses.length === 1);
    assert.equal(calls, 1);
    assert.deepEqual(events, [
      "guardrail:request",
      "guardrail:present",
      "guardrail:request",
      "guardrail:queued",
      "guardrail:native",
    ]);
  });

  test("requires a fresh warning acknowledgement when queued guardrail evidence drifts", async () => {
    const client = new FakeWalletKitClient();
    client.session.namespaces.eip155.methods.push("eth_sendTransaction");
    const transport = createTransport(client);
    const events: string[] = [];
    const warnings: { reviewId: string; fingerprint: string }[] = [];
    transport.subscribe((event) => {
      if (event.type === "guardrail-warning") {
        warnings.push({
          reviewId: event.reviewId,
          fingerprint: event.fingerprint,
        });
      }
    });
    let nativeCalls = 0;
    const transactions: WalletConnectTransactionHandler = {
      supportsChain: () => true,
      async executeSendTransaction(request) {
        await request.recheckImmediatelyBeforeNative?.();
        nativeCalls += 1;
        return {
          outcome: "submitted" as const,
          transactionHash: `0x${"e".repeat(64)}`,
        };
      },
      cancel: async () => undefined,
    };
    transport.setAccount(
      account,
      signingHandler(),
      ["eip155:1"],
      undefined,
      transactions,
      undefined,
      undefined,
      safetyRuntime(events, { driftGuardrail: true }),
    );
    client.emit("session_request", {
      topic,
      id: 77,
      params: {
        chainId: "eip155:1",
        request: {
          method: "eth_sendTransaction",
          params: [{ to: "0xbBbBBBBbbBBBbbbBbbBbbbbBBbBbbbbBbBbbBBbB" }],
          expiryTimestamp: Math.floor(Date.now() / 1_000) + 300,
        },
      },
    });
    await waitFor(() => warnings.length === 1);
    const requestWarning = warnings[0];
    assert.ok(requestWarning);
    assert.equal(
      transport.approveGuardrailWarning(
        requestWarning.reviewId,
        requestWarning.fingerprint,
      ),
      true,
    );
    await waitFor(() => warnings.length === 2);
    assert.equal(nativeCalls, 0);
    const queuedWarning = warnings[1];
    assert.ok(queuedWarning);
    assert.notEqual(queuedWarning.fingerprint, requestWarning.fingerprint);
    assert.equal(
      transport.approveGuardrailWarning(
        queuedWarning.reviewId,
        queuedWarning.fingerprint,
      ),
      true,
    );
    await waitFor(() => client.responses.length === 1);
    assert.equal(nativeCalls, 1);
    assert.deepEqual(events, [
      "guardrail:request",
      "guardrail:present",
      "guardrail:request",
      "guardrail:queued",
      "guardrail:present",
      "guardrail:queued",
      "guardrail:native",
    ]);
  });

  test("a guardrail change during preflight fences the native signer with 4100", async () => {
    const client = new FakeWalletKitClient();
    client.session.namespaces.eip155.methods.push("eth_sendTransaction");
    const transport = createTransport(client);
    const events: string[] = [];
    let nativeCalls = 0;
    const transactions: WalletConnectTransactionHandler = {
      supportsChain: () => true,
      async executeSendTransaction(request) {
        events.push("preflight");
        await request.recheckImmediatelyBeforeNative?.();
        nativeCalls += 1;
        return {
          outcome: "submitted" as const,
          transactionHash: `0x${"d".repeat(64)}`,
        };
      },
      cancel: async () => undefined,
    };
    transport.setAccount(
      account,
      signingHandler(),
      ["eip155:1"],
      undefined,
      transactions,
      undefined,
      undefined,
      safetyRuntime(events, { blockNativeGuardrail: true }),
    );
    client.emit("session_request", {
      topic,
      id: 78,
      params: {
        chainId: "eip155:1",
        request: {
          method: "eth_sendTransaction",
          params: [{ to: "0xbBbBBBBbbBBBbbbBbbBbbbbBBbBbbbbBbBbbBBbB" }],
          expiryTimestamp: Math.floor(Date.now() / 1_000) + 300,
        },
      },
    });
    await waitFor(() => client.responses.length === 1);
    assert.equal(nativeCalls, 0);
    assert.deepEqual(events, [
      "guardrail:request",
      "guardrail:queued",
      "preflight",
      "guardrail:native",
    ]);
    const response = client.responses[0]?.response as {
      error?: { readonly code?: unknown };
    };
    assert.equal(response.error?.code, 4100);
  });

  test("rechecks an edited ERC-20 approval with the exact spender and lower amount", async () => {
    const client = new FakeWalletKitClient();
    client.session.namespaces.eip155.methods.push("eth_sendTransaction");
    const transport = createTransport(client);
    const token = "0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48";
    const spender = `0x${"12".repeat(20)}`;
    const data = `0x095ea7b3${spender.slice(2).padStart(64, "0")}${"b".padStart(64, "0")}`;
    const checkedAmounts: string[] = [];
    const baseSafety = safetyRuntime([]);
    const checkAmount: WalletConnectSafeGuardrailRuntime["checkGuardrail"] =
      async (input) => {
        assert.deepEqual(input.intent, {
          targets: [token.toLowerCase()],
          nativeValue: "0",
          tokenAmounts: [{ token: token.toLowerCase(), amount: "7" }],
          spenders: [spender],
          unverifiable: [],
        });
        checkedAmounts.push("7");
        return baseSafety.checkGuardrail(input);
      };
    const safety: WalletConnectSafeGuardrailRuntime = {
      ...baseSafety,
      checkGuardrail: checkAmount,
      recheckGuardrailAfterQueuedChange: checkAmount,
      recheckGuardrailImmediatelyBeforeNative: checkAmount,
    };
    let signed = 0;
    transport.setAccount(
      account,
      signingHandler(),
      ["eip155:1"],
      undefined,
      {
        supportsApprovalEditor: true,
        supportsChain: () => true,
        async executeSendTransaction(request) {
          assert.ok(request.authorizeApproval);
          assert.equal(request.transaction.data, data);
          const edited = await request.authorizeApproval(
            request.id === 90 ? 7n : 12n,
          );
          assert.equal(edited, data.slice(0, -1) + "7");
          await request.recheckImmediatelyBeforeNative?.();
          signed += 1;
          return {
            outcome: "submitted",
            transactionHash: `0x${"a".repeat(64)}`,
          };
        },
        cancel: async () => undefined,
      },
      undefined,
      undefined,
      safety,
    );
    for (const id of [90, 91]) {
      client.emit("session_request", {
        topic,
        id,
        params: {
          chainId: "eip155:1",
          request: {
            method: "eth_sendTransaction",
            params: [{ to: token, data }],
            expiryTimestamp: Math.floor(Date.now() / 1_000) + 300,
          },
        },
      });
      await waitFor(() => client.responses.length === id - 89);
    }
    assert.deepEqual(checkedAmounts, ["7", "7", "7"]);
    assert.equal(signed, 1);
    const denied = client.responses[1]?.response as {
      error?: { code?: number };
    };
    assert.equal(denied.error?.code, 4100);
  });

  test("keeps a mixed-chain session and rejects wallet calls on ineligible chains", async () => {
    const client = new FakeWalletKitClient();
    client.session.namespaces.eip155.methods.push(...walletCallMethods);
    const transport = createTransport(client);
    const walletCalls: WalletConnectWalletCallHandler = {
      supportsChain: (chainId) => chainId === "eip155:1",
      executeSendCalls: async () => ({ outcome: "unavailable" }),
      readStatus: async () => undefined,
      showStatus: async () => undefined,
      cancel: async () => undefined,
    };

    transport.setAccount(
      account,
      signingHandler(),
      ["eip155:1", "eip155:8453"],
      walletCalls,
    );

    assert.equal(transport.sessionCount(), 1);
    const event = walletCallEvent("wallet_getCapabilities", 78, [
      account.address,
    ]);
    event.params.chainId = "eip155:8453";
    client.emit("session_request", event);
    await waitFor(() => client.responses.length === 1);
    const response = client.responses[0]?.response as {
      error?: { code?: unknown };
    };
    assert.equal(response.error?.code, 5710);
  });

  test("reports bundle capabilities only for granted and currently supported chains", async () => {
    const client = new FakeWalletKitClient();
    const transport = createTransport(client);
    const mainnet = "eip155:1";
    const sepolia = "eip155:11155111";
    const base = "eip155:8453";
    client.session.namespaces.eip155.methods.push(...walletCallMethods);
    Object.assign(client.session.namespaces, {
      [base]: {
        accounts: [base + ":" + account.address],
        methods: ["eth_accounts"],
        events: [],
      },
      [sepolia]: {
        accounts: [sepolia + ":" + account.address],
        methods: [...walletCallMethods],
        events: [],
      },
    });
    const supported = new Set([mainnet, sepolia]);
    transport.setAccount(account, signingHandler(), [mainnet, base, sepolia], {
      supportsChain: (chain) => supported.has(chain),
      executeSendCalls: async () => ({ outcome: "unavailable" }),
      readStatus: async () => undefined,
      showStatus: async () => undefined,
      cancel: async () => undefined,
    });
    assert.equal(transport.sessionCount(), 1);
    supported.delete(sepolia);
    client.emit(
      "session_request",
      walletCallEvent("wallet_getCapabilities", 9210, [account.address]),
    );
    await waitFor(() => client.responses.length === 1);
    assert.deepEqual(
      (client.responses[0]?.response as { result?: unknown }).result,
      {
        "0x1": { atomic: { status: "unsupported" } },
      },
    );
  });

  test("grants optional transactions only on their eligible chain and rejects a wider required scope", async () => {
    const client = new FakeWalletKitClient();
    const transport = createTransport(client);
    const methods = ["eth_accounts", "eth_sendTransaction"];
    const chains = ["eip155:1", "eip155:8453"];
    transport.setAccount(account, signingHandler(), chains, undefined, {
      supportsChain: (chain) => chain === "eip155:1",
      executeSendTransaction: async () => ({ outcome: "unavailable" }),
      cancel: async () => undefined,
    });

    const required = proposalEvent(9101);
    required.params.requiredNamespaces.eip155.chains = chains;
    required.params.requiredNamespaces.eip155.methods = methods;
    client.pendingProposals = { [required.id]: required.params };
    client.emit("session_proposal", required);
    await assert.rejects(transport.approveProposal(required.id, account.id));
    assert.equal(client.approvals.length, 0);

    const optional = proposalEvent(9102);
    optional.params.requiredNamespaces.eip155.methods = methods;
    optional.params.optionalNamespaces = {
      eip155: { chains, methods, events: [] },
    };
    client.pendingProposals = { [optional.id]: optional.params };
    client.holdApprovals = true;
    client.emit("session_proposal", optional);
    const approval = transport.approveProposal(optional.id, account.id);
    await client.approvalStarted;
    const { namespaces } = client.approvals[0] as {
      readonly namespaces: Record<
        string,
        typeof client.session.namespaces.eip155
      >;
    };
    assert.deepEqual(namespaces["eip155:1"]?.methods, methods);
    assert.deepEqual(namespaces["eip155:8453"]?.methods, ["eth_accounts"]);
    assert.equal(namespaces.eip155, undefined);
    client.releaseApproval({
      ...client.session,
      topic: "e".repeat(64),
      namespaces: namespaces as typeof client.session.namespaces,
    });
    await approval;
  });

  test("approves a bounded mixed-chain proposal and presents its exact per-chain methods", async () => {
    const client = new FakeWalletKitClient();
    const transport = createTransport(client);
    const chains = ["eip155:1", "eip155:8453", "eip155:42161", "eip155:43114"];
    const unavailable = async () => {
      throw new Error("Unexpected request in proposal test");
    };
    const safety = safetyRuntime([]);
    transport.setAccount(
      account,
      { ...eip712V3SigningHandler(), eip712V4: unavailable },
      chains,
      {
        supportsChain: (chain) => chain === "eip155:1",
        executeSendCalls: unavailable,
        readStatus: unavailable,
        showStatus: unavailable,
        cancel: async () => undefined,
      },
      {
        supportsChain: (chain) => chain !== "eip155:43114",
        executeSendTransaction: unavailable,
        cancel: async () => undefined,
      },
      undefined,
      undefined,
      safety,
    );
    const event = proposalEvent(9103);
    event.params.requiredNamespaces.eip155.methods = ["eth_sendTransaction"];
    event.params.optionalNamespaces = {
      eip155: {
        chains,
        methods: [
          "eth_accounts",
          "eth_requestAccounts",
          "personal_sign",
          "eth_signTypedData_v3",
          "eth_signTypedData_v4",
          "eth_sendTransaction",
          ...walletCallMethods,
          ...safety.advertisedSafeMethods,
        ],
        events: [],
      },
    };
    transport.subscribe((received) => {
      if (received.type !== "proposal") return;
      const grant = received.proposal.grantable;
      assert.ok(received.proposal.compatibleWithCurrentCapabilities);
      const avalanche = grant?.chainMethods.find(
        (scope) => scope.chainId === "eip155:43114",
      );
      assert.ok(avalanche);
      assert.ok(avalanche.methods.includes("eth_accounts"));
      assert.ok(!avalanche.methods.includes("eth_sendTransaction"));
      assert.ok(avalanche.omittedMethods.includes("eth_sendTransaction"));
    });
    client.pendingProposals = { [event.id]: event.params };
    client.holdApprovals = true;
    client.emit("session_proposal", event);
    const approval = transport.approveProposal(event.id, account.id);
    await client.approvalStarted;
    const { namespaces } = client.approvals[0] as {
      readonly namespaces: typeof client.session.namespaces;
    };
    assert.ok(
      Object.values(namespaces).flatMap(({ methods }) => methods).length > 32,
    );
    const approvedTopic = "e".repeat(64);
    client.releaseApproval({
      ...client.session,
      topic: approvedTopic,
      namespaces,
    });
    await approval;
    assert.equal(
      transport.sessionViews().find(({ id }) => id === approvedTopic)
        ?.permissionsAvailable,
      true,
    );
  });

  test("advertises and routes all qualified wallet-call methods", async () => {
    const client = new FakeWalletKitClient();
    client.session.namespaces.eip155.methods = [
      "eth_accounts",
      "eth_requestAccounts",
      "personal_sign",
      ...walletCallMethods,
    ];
    const transport = createTransport(client);
    const confirmations: string[] = [];
    transport.subscribe((event) => {
      if (event.type === "signing-network-selected")
        confirmations.push(event.chainId);
    });
    let selections = 0;
    let executeCalls = 0;
    let shown = 0;
    const walletCalls: WalletConnectWalletCallHandler = {
      supportsChain: () => true,
      executeSendCalls: async (_request, readRuntime) => {
        executeCalls += 1;
        const live = readRuntime(topic);
        assert.equal(live?.requester.label, "Example");
        assert.equal(live?.requester.url, "https://example.com");
        return {
          outcome: "accepted",
          execution: "submitted",
          status: {
            version: "2.0.0",
            id: "bundle-1",
            chainId: "0x1",
            status: 100,
            atomic: false,
          },
        };
      },
      readStatus: async (_scope, id) => ({
        version: "2.0.0",
        id,
        chainId: "0x1",
        status: 100,
        atomic: false,
      }),
      showStatus: async () => {
        shown += 1;
      },
      cancel: async () => undefined,
    };
    transport.setAccount(
      account,
      signingHandler(),
      ["eip155:1"],
      walletCalls,
      undefined,
      {
        async switchChain({ chainId, assertCurrent }) {
          assertCurrent();
          assert.equal(chainId, "eip155:1");
          selections += 1;
          return "unchanged";
        },
      },
    );

    assert.equal(transport.sessionCount(), 1);
    client.emit(
      "session_request",
      walletCallEvent("wallet_sendCalls", 71, walletSendCallsParams()),
    );
    client.emit(
      "session_request",
      walletCallEvent("wallet_getCallsStatus", 72, ["bundle-1"]),
    );
    client.emit(
      "session_request",
      walletCallEvent("wallet_showCallsStatus", 73, ["bundle-1"]),
    );
    client.emit(
      "session_request",
      walletCallEvent("wallet_getCapabilities", 74, [account.address, ["0x1"]]),
    );
    await waitFor(() => client.responses.length === 4);

    const responses = new Map(
      client.responses.map(({ response }) => {
        const value = response as { id: number; result: unknown };
        return [value.id, value.result] as const;
      }),
    );
    assert.deepEqual(responses.get(71), { id: "bundle-1" });
    assert.deepEqual(responses.get(72), {
      version: "2.0.0",
      id: "bundle-1",
      chainId: "0x1",
      status: 100,
      atomic: false,
    });
    assert.equal(responses.get(73), null);
    assert.deepEqual(responses.get(74), {
      "0x1": { atomic: { status: "unsupported" } },
    });
    assert.equal(executeCalls, 1);
    assert.equal(shown, 1);
    assert.equal(selections, 1);
    assert.deepEqual(confirmations, []);
  });

  test("replays a journaled send result without reviewing or executing twice", async () => {
    const client = new FakeWalletKitClient();
    client.failResponses = 1;
    client.session.namespaces.eip155.methods.push(...walletCallMethods);
    const transport = createTransport(client);
    let executeCalls = 0;
    const walletCalls: WalletConnectWalletCallHandler = {
      supportsChain: () => true,
      executeSendCalls: async () => {
        executeCalls += 1;
        return {
          outcome: "accepted",
          execution: "uncertain",
          status: {
            version: "2.0.0",
            id: "bundle-uncertain",
            chainId: "0x1",
            status: 100,
            atomic: false,
          },
        };
      },
      readStatus: async () => undefined,
      showStatus: async () => undefined,
      cancel: async () => undefined,
    };
    transport.setAccount(account, signingHandler(), ["eip155:1"], walletCalls);
    const event = walletCallEvent(
      "wallet_sendCalls",
      81,
      walletSendCallsParams(),
    );

    client.emit("session_request", event);
    await waitFor(() => client.responses.length === 1);
    client.emit("session_request", event);
    await waitFor(() => client.responses.length === 2);

    assert.equal(executeCalls, 1);
    assert.deepEqual(client.responses[1], client.responses[0]);
  });

  test("serializes wallet_sendCalls and cancels native authority withdrawal", async () => {
    const queuedClient = new FakeWalletKitClient();
    queuedClient.session.namespaces.eip155.methods.push(...walletCallMethods);
    const queued = createTransport(queuedClient);
    let executeCalls = 0;
    let releaseFirst: (() => void) | undefined;
    const firstPending = new Promise<void>((resolve) => {
      releaseFirst = resolve;
    });
    const queuedHandler: WalletConnectWalletCallHandler = {
      supportsChain: () => true,
      executeSendCalls: async () => {
        executeCalls += 1;
        if (executeCalls === 1) await firstPending;
        return {
          outcome: "accepted",
          execution: "submitted",
          status: {
            version: "2.0.0",
            id: `bundle-${executeCalls}`,
            chainId: "0x1",
            status: 100,
            atomic: false,
          },
        };
      },
      readStatus: async () => undefined,
      showStatus: async () => undefined,
      cancel: async () => undefined,
    };
    queued.setAccount(account, signingHandler(), ["eip155:1"], queuedHandler);
    queuedClient.emit(
      "session_request",
      walletCallEvent("wallet_sendCalls", 91, walletSendCallsParams()),
    );
    queuedClient.emit(
      "session_request",
      walletCallEvent("wallet_sendCalls", 92, walletSendCallsParams()),
    );
    await waitFor(() => executeCalls === 1);
    assert.equal(queuedClient.responses.length, 0);
    releaseFirst?.();
    await waitFor(
      () => executeCalls === 2 && queuedClient.responses.length === 2,
    );

    const withdrawnClient = new FakeWalletKitClient();
    withdrawnClient.holdDisconnects = true;
    withdrawnClient.session.namespaces.eip155.methods.push(
      ...walletCallMethods,
    );
    const withdrawn = createTransport(withdrawnClient);
    let cancelCalls = 0;
    let finish: (() => void) | undefined;
    const pending = new Promise<void>((resolve) => {
      finish = resolve;
    });
    const withdrawnHandler: WalletConnectWalletCallHandler = {
      supportsChain: () => true,
      executeSendCalls: async (_request, readRuntime) => {
        assert.ok(readRuntime(topic));
        await pending;
        assert.equal(readRuntime(topic), undefined);
        return { outcome: "review-rejected" };
      },
      readStatus: async () => undefined,
      showStatus: async () => undefined,
      cancel: async () => {
        cancelCalls += 1;
      },
    };
    withdrawn.setAccount(
      account,
      signingHandler(),
      ["eip155:1"],
      withdrawnHandler,
    );
    withdrawnClient.emit(
      "session_request",
      walletCallEvent("wallet_sendCalls", 93, walletSendCallsParams()),
    );
    await new Promise((resolve) => setTimeout(resolve, 0));
    await withdrawn.withdrawAllSessionsForCurrentAccount(account.id);
    await waitFor(() => cancelCalls === 1);
    finish?.();
    await new Promise((resolve) => setTimeout(resolve, 10));
    assert.equal(withdrawnClient.responses.length, 0);
    withdrawnClient.releaseDisconnects();
  });

  test("bounds exact typed-data UTF-8 bytes before journaling", async () => {
    const acceptedStorage = new MemoryStore();
    const acceptedClient = new FakeWalletKitClient();
    acceptedClient.session.namespaces.eip155.methods = [
      "eth_accounts",
      "eth_requestAccounts",
    ];
    const accepted = createTransport(
      acceptedClient,
      new WalletConnectRequestJournal({ storage: acceptedStorage }),
    );
    accepted.setAccount(account);
    acceptedClient.emit(
      "session_request",
      eip712V4Event("a".repeat(32 * 1_024), 91),
    );
    await waitFor(() => acceptedClient.responses.length === 1);
    assert.notEqual(
      await acceptedStorage.getItem("wren.walletconnect.request-journal.v1"),
      null,
    );

    const rejectedStorage = new MemoryStore();
    const rejectedClient = new FakeWalletKitClient();
    rejectedClient.session.namespaces.eip155.methods = [
      "eth_accounts",
      "eth_requestAccounts",
    ];
    const rejected = createTransport(
      rejectedClient,
      new WalletConnectRequestJournal({ storage: rejectedStorage }),
    );
    rejected.setAccount(account);
    rejectedClient.emit(
      "session_request",
      eip712V4Event("😀".repeat(8_193), 92),
    );
    await waitFor(() => rejectedClient.responses.length === 1);
    assert.equal(
      await rejectedStorage.getItem("wren.walletconnect.request-journal.v1"),
      null,
    );
    rejectedClient.emit("session_request", eip712V4Event("\ud800", 95));
    await waitFor(() => rejectedClient.responses.length === 2);
    assert.equal(
      await rejectedStorage.getItem("wren.walletconnect.request-journal.v1"),
      null,
    );

    const v3Storage = new MemoryStore();
    const v3Client = new FakeWalletKitClient();
    v3Client.session.namespaces.eip155.methods.push("eth_signTypedData_v3");
    const v3 = createTransport(
      v3Client,
      new WalletConnectRequestJournal({ storage: v3Storage }),
      undefined,
      [],
      true,
    );
    let v3Calls = 0;
    v3.setAccount(
      account,
      eip712V3SigningHandler({
        sign: async (_selected, review) => {
          v3Calls += 1;
          return { outcome: "rejected", identity: review.identity };
        },
      }),
      ["eip155:1"],
      undefined,
      undefined,
      undefined,
      undefined,
      safetyRuntime([]),
    );
    v3Client.emit("session_request", eip712V3Event("😀".repeat(8_193), 96));
    await waitFor(() => v3Client.responses.length === 1);
    assert.equal(v3Calls, 0);
    assert.equal(
      await v3Storage.getItem("wren.walletconnect.request-journal.v1"),
      null,
    );
  });

  test("fingerprints all bounded typed-data content", async () => {
    const client = new FakeWalletKitClient();
    client.session.namespaces.eip155.methods = [
      "eth_accounts",
      "eth_requestAccounts",
    ];
    const transport = createTransport(client);
    transport.setAccount(account);

    client.emit("session_request", eip712V4Event('{"value":"a"}', 94));
    await waitFor(() => client.responses.length === 1);
    client.emit("session_request", eip712V4Event('{"value":"b"}', 94));
    await new Promise((resolve) => setTimeout(resolve, 10));

    assert.equal(client.responses.length, 1);
  });

  test("rejects malformed restored request envelopes without throwing", async () => {
    const client = new FakeWalletKitClient();
    client.session.namespaces.eip155.methods = [
      "eth_accounts",
      "eth_requestAccounts",
    ];
    const transport = createTransport(client);
    transport.setAccount(account);
    const malformed = personalSignEvent(93) as unknown as {
      params: { chainId: unknown };
    };
    malformed.params.chainId = { oversized: "x".repeat(100_000) };

    client.emit("session_request", malformed);
    await waitFor(() => client.responses.length === 1);
    const response = client.responses[0]?.response as {
      error?: { code?: unknown };
    };
    assert.equal(response.error?.code, 4100);
  });

  test("never relaunches an indeterminate review after durable reload", async () => {
    const store = new MemoryStore();
    const firstClient = new FakeWalletKitClient();
    const first = createTransport(
      firstClient,
      new WalletConnectRequestJournal({ storage: store }),
    );
    let firstSigningCalls = 0;
    let finish: (() => void) | undefined;
    const approval = new Promise<void>((resolve) => {
      finish = resolve;
    });
    first.setAccount(account, {
      personalSign: async (_account, review) => {
        firstSigningCalls += 1;
        await approval;
        return { outcome: "rejected", identity: review.identity };
      },
      cancel: async () => undefined,
    });
    const event = personalSignEvent();
    firstClient.emit("session_request", event);
    await waitFor(() => firstSigningCalls === 1);

    const restoredClient = new FakeWalletKitClient();
    restoredClient.pendingRequests = [event];
    const restored = createTransport(
      restoredClient,
      new WalletConnectRequestJournal({ storage: store }),
    );
    let restoredSigningCalls = 0;
    restored.setAccount(account, {
      personalSign: async (_account, review) => {
        restoredSigningCalls += 1;
        return { outcome: "rejected", identity: review.identity };
      },
      cancel: async () => undefined,
    });
    await waitFor(() => restoredClient.responses.length === 1);

    assert.equal(restoredSigningCalls, 0);
    const response = restoredClient.responses[0]?.response as {
      error?: { code?: unknown };
    };
    assert.equal(response.error?.code, 4100);
    finish?.();
  });

  test("proactively retries a durable terminal response after reload", async () => {
    const store = new MemoryStore();
    const firstClient = new FakeWalletKitClient();
    firstClient.failResponses = 1;
    const first = createTransport(
      firstClient,
      new WalletConnectRequestJournal({ storage: store }),
    );
    let signingCalls = 0;
    first.setAccount(account, {
      personalSign: async (_account, review) => {
        signingCalls += 1;
        return { outcome: "rejected", identity: review.identity };
      },
      cancel: async () => undefined,
    });
    firstClient.emit("session_request", personalSignEvent());
    await waitFor(() => firstClient.responses.length === 1);

    const restoredClient = new FakeWalletKitClient();
    const restored = createTransport(
      restoredClient,
      new WalletConnectRequestJournal({ storage: store }),
    );
    restored.setAccount(account, {
      personalSign: async () => {
        assert.fail("terminal settlement must not reopen native review");
      },
      cancel: async () => undefined,
    });
    await waitFor(() => restoredClient.responses.length === 1);

    assert.equal(signingCalls, 1);
    assert.deepEqual(restoredClient.responses[0], firstClient.responses[0]);
  });

  test("buffers restored requests until authoritative account state is ready", async () => {
    const client = new FakeWalletKitClient();
    const transport = createTransport(client);
    let signingCalls = 0;
    const event = personalSignEvent();
    client.pendingRequests = [event];
    client.emit("session_request", event);
    await new Promise((resolve) => setTimeout(resolve, 10));
    assert.equal(client.responses.length, 0);

    transport.setAccount(account, {
      personalSign: async (_account, review) => {
        signingCalls += 1;
        return { outcome: "rejected", identity: review.identity };
      },
      cancel: async () => undefined,
    });
    await waitFor(() => client.responses.length === 1);
    assert.equal(signingCalls, 1);
  });

  test("ignores malformed restored request envelopes", async () => {
    const client = new FakeWalletKitClient();
    client.pendingRequests = [
      {
        topic,
        id: 105,
        params: null,
      } as never,
    ];
    const transport = createTransport(client);

    assert.doesNotThrow(() =>
      transport.setAccount(account, {
        personalSign: async (_account, review) => ({
          outcome: "rejected",
          identity: review.identity,
        }),
        cancel: async () => undefined,
      }),
    );
    await new Promise((resolve) => setTimeout(resolve, 10));
    assert.equal(client.responses.length, 0);
  });

  test("reads only a bounded prefix of restored SDK requests", async () => {
    const client = new FakeWalletKitClient();
    const pending = Array.from({ length: 257 }, () => personalSignEvent(106));
    Object.defineProperty(pending, 256, {
      configurable: true,
      get: () => {
        throw new Error("unbounded pending request access");
      },
    });
    client.pendingRequests = pending;
    const transport = createTransport(client);
    let signingCalls = 0;

    assert.doesNotThrow(() =>
      transport.setAccount(account, {
        personalSign: async (_account, review) => {
          signingCalls += 1;
          return { outcome: "rejected", identity: review.identity };
        },
        cancel: async () => undefined,
      }),
    );
    await waitFor(() => client.responses.length === 1);
    assert.equal(signingCalls, 1);
  });

  test("revokes a restored session incompatible with initial capabilities", async () => {
    const client = new FakeWalletKitClient();
    client.holdDisconnects = true;
    const transport = createTransport(client);

    transport.setAccount(account);
    assert.equal(transport.sessionCount(), 0);
    await waitFor(() => client.disconnects.length === 1);
    client.releaseDisconnects();
  });

  test("retries a cached terminal response without repeating native signing", async () => {
    const client = new FakeWalletKitClient();
    client.failResponses = 1;
    const transport = createTransport(client);
    let signingCalls = 0;
    const handler: WalletConnectSigningHandler = {
      personalSign: async (_account, review) => {
        signingCalls += 1;
        return {
          outcome: "signed",
          identity: review.identity,
          signature: `0x${"11".repeat(64)}1b`,
        };
      },
      cancel: async () => undefined,
    };
    transport.setAccount(account, handler);

    const event = personalSignEvent();
    client.emit("session_request", event);
    await waitFor(() => client.responses.length === 1);
    client.emit("session_request", event);
    await waitFor(() => client.responses.length === 2);

    assert.equal(signingCalls, 1);
    assert.deepEqual(client.responses[1], client.responses[0]);

    client.emit("session_request", event);
    await new Promise((resolve) => setTimeout(resolve, 10));
    assert.equal(client.responses.length, 2);
    assert.equal(signingCalls, 1);
  });

  test("serializes duplicate signing requests and runs native approval once", async () => {
    const client = new FakeWalletKitClient();
    const transport = createTransport(client);
    let signingCalls = 0;
    let release: (() => void) | undefined;
    const wait = new Promise<void>((resolve) => {
      release = resolve;
    });
    transport.setAccount(account, {
      personalSign: async (_account, review) => {
        signingCalls += 1;
        await wait;
        return { outcome: "rejected", identity: review.identity };
      },
      cancel: async () => undefined,
    });

    const event = personalSignEvent();
    client.emit("session_request", event);
    client.emit("session_request", event);
    await waitFor(() => signingCalls === 1);
    release?.();
    await waitFor(() => client.responses.length === 1);
    await new Promise((resolve) => setTimeout(resolve, 10));

    assert.equal(signingCalls, 1);
    assert.equal(client.responses.length, 1);
  });

  test("revokes synchronously and discards an in-flight signature", async () => {
    const client = new FakeWalletKitClient();
    client.holdDisconnects = true;
    const transport = createTransport(client);
    let cancelCalls = 0;
    let signingCalls = 0;
    let finish: (() => void) | undefined;
    const approval = new Promise<void>((resolve) => {
      finish = resolve;
    });
    transport.setAccount(account, {
      personalSign: async (_account, review) => {
        signingCalls += 1;
        await approval;
        return {
          outcome: "signed",
          identity: review.identity,
          signature: `0x${"11".repeat(64)}1b`,
        };
      },
      cancel: async () => {
        cancelCalls += 1;
      },
    });
    client.emit("session_request", personalSignEvent());
    await waitFor(() => signingCalls === 1);

    transport.setAccount(undefined);
    assert.equal(transport.sessionCount(), 0);
    await waitFor(() => cancelCalls === 1 && client.disconnects.length === 1);
    finish?.();
    await new Promise((resolve) => setTimeout(resolve, 10));

    assert.equal(client.responses.length, 0);
    client.releaseDisconnects();
  });

  test("disconnect revokes before the SDK disconnect promise settles", async () => {
    const client = new FakeWalletKitClient();
    client.holdDisconnects = true;
    const transport = createTransport(client);
    let cancelCalls = 0;
    let signingCalls = 0;
    let finish: (() => void) | undefined;
    const approval = new Promise<void>((resolve) => {
      finish = resolve;
    });
    transport.setAccount(account, {
      personalSign: async (_account, review) => {
        signingCalls += 1;
        await approval;
        return {
          outcome: "signed",
          identity: review.identity,
          signature: `0x${"11".repeat(64)}1b`,
        };
      },
      cancel: async () => {
        cancelCalls += 1;
      },
    });
    client.emit("session_request", personalSignEvent());
    await waitFor(() => signingCalls === 1);

    const disconnecting = transport.disconnectAllSessions();
    assert.equal(transport.sessionCount(), 0);
    await waitFor(() => cancelCalls === 1 && client.disconnects.length === 1);
    finish?.();
    await new Promise((resolve) => setTimeout(resolve, 10));
    assert.equal(client.responses.length, 0);

    client.releaseDisconnects();
    await disconnecting;
    assert.equal(transport.sessionCount(), 0);
  });

  test("withdrawal returns durable local-denial evidence before remote disconnect settles", async () => {
    const storage = new MemoryStore();
    const client = new FakeWalletKitClient();
    client.holdDisconnects = true;
    const transport = createTransport(
      client,
      new WalletConnectRequestJournal({ storage }),
      new WalletConnectRevocationStore(storage),
    );
    let cancelCalls = 0;
    let signingCalls = 0;
    let finish: (() => void) | undefined;
    const approval = new Promise<void>((resolve) => {
      finish = resolve;
    });
    transport.setAccount(account, {
      personalSign: async (_account, review) => {
        signingCalls += 1;
        await approval;
        return {
          outcome: "signed",
          identity: review.identity,
          signature: `0x${"11".repeat(64)}1b`,
        };
      },
      cancel: async () => {
        cancelCalls += 1;
      },
    });
    client.emit("session_request", personalSignEvent());
    await waitFor(() => signingCalls === 1);

    const withdrawal = await transport.withdrawAllSessionsForCurrentAccount();

    assert.deepEqual(withdrawal, {
      localAuthorityDenied: true,
      accountId: account.id,
      topics: [topic],
      remoteDisconnect: "scheduled",
    });
    assert.equal(transport.sessionCount(), 0);
    await waitFor(() => cancelCalls === 1 && client.disconnects.length === 1);
    assert.deepEqual(await new WalletConnectRevocationStore(storage).list(), [
      topic,
    ]);
    const journal = JSON.parse(
      (await storage.getItem("wren.walletconnect.request-journal.v1")) ??
        '{"entries":[]}',
    ) as { entries?: unknown[] };
    assert.deepEqual(journal.entries, []);

    finish?.();
    await new Promise((resolve) => setTimeout(resolve, 10));
    assert.equal(client.responses.length, 0);
    client.releaseDisconnects();
  });

  test("withdrawal is bound to the expected current account", async () => {
    const client = new FakeWalletKitClient();
    const transport = createTransport(client);
    transport.setAccount(account);

    await assert.rejects(
      transport.withdrawAllSessionsForCurrentAccount(
        `watch:0x${"22".repeat(20)}`,
      ),
      /account authority changed/u,
    );
    assert.deepEqual(client.disconnects, []);

    const withdrawal = await transport.withdrawAllSessionsForCurrentAccount(
      account.id,
    );
    assert.equal(withdrawal.accountId, account.id);
    assert.equal(withdrawal.localAuthorityDenied, true);
  });

  test("withdrawal proves the durable selected scope after route blur cleared memory", async () => {
    const client = new FakeWalletKitClient();
    const transport = createTransport(client);
    transport.setAccount(account);

    // Wallet route blur denies in-memory authority before a management route
    // asks for the stronger durable removal proof.
    transport.setAccount(undefined);
    const withdrawal = await transport.withdrawAllSessionsForCurrentAccount(
      account.id,
    );

    assert.deepEqual(withdrawal, {
      localAuthorityDenied: true,
      accountId: account.id,
      topics: [topic],
      remoteDisconnect: "scheduled",
    });
    assert.equal(transport.sessionCount(), 0);
    await waitFor(() => client.disconnects.length === 1);
  });

  test("withdrawal denies queued and restored requests without reopening signing", async () => {
    const storage = new MemoryStore();
    const firstClient = new FakeWalletKitClient();
    firstClient.failDisconnects = true;
    const first = createTransport(
      firstClient,
      new WalletConnectRequestJournal({ storage }),
      new WalletConnectRevocationStore(storage),
    );
    let signingCalls = 0;
    let finish: (() => void) | undefined;
    const approval = new Promise<void>((resolve) => {
      finish = resolve;
    });
    first.setAccount(account, {
      personalSign: async (_account, review) => {
        signingCalls += 1;
        await approval;
        return { outcome: "rejected", identity: review.identity };
      },
      cancel: async () => undefined,
    });
    firstClient.emit("session_request", personalSignEvent(31));
    firstClient.emit("session_request", personalSignEvent(32));
    await waitFor(() => signingCalls === 1);

    await first.withdrawAllSessionsForCurrentAccount();
    finish?.();
    await new Promise((resolve) => setTimeout(resolve, 10));
    assert.equal(signingCalls, 1);
    assert.equal(firstClient.responses.length, 0);

    const revoked = await new WalletConnectRevocationStore(storage).list();
    if (!revoked) assert.fail("revocation state must reload");
    const restoredClient = new FakeWalletKitClient();
    restoredClient.pendingRequests = [personalSignEvent(33)];
    const restored = createTransport(
      restoredClient,
      new WalletConnectRequestJournal({ storage }),
      new WalletConnectRevocationStore(storage),
      revoked,
    );
    restored.setAccount(account, {
      personalSign: async () => {
        assert.fail("a withdrawn session must never regain signing authority");
      },
      cancel: async () => undefined,
    });
    await new Promise((resolve) => setTimeout(resolve, 10));
    assert.equal(restoredClient.responses.length, 0);
  });

  test("withdrawal never calls the SDK when its tombstone cannot persist", async () => {
    const revocationStorage = new MemoryStore();
    const client = new FakeWalletKitClient();
    const transport = createTransport(
      client,
      new WalletConnectRequestJournal({ storage: new MemoryStore() }),
      new WalletConnectRevocationStore(revocationStorage),
    );
    transport.setAccount(account, {
      personalSign: async (_account, review) => ({
        outcome: "rejected",
        identity: review.identity,
      }),
      cancel: async () => undefined,
    });
    revocationStorage.failWrites = true;

    await assert.rejects(transport.withdrawAllSessionsForCurrentAccount());

    assert.equal(transport.sessionCount(), 0);
    assert.deepEqual(client.disconnects, []);
  });

  test("withdrawal keeps remote disconnect failures retryable without restoring authority", async () => {
    const client = new FakeWalletKitClient();
    client.failDisconnects = true;
    const transport = createTransport(client);
    transport.setAccount(account, {
      personalSign: async () => {
        assert.fail("a withdrawn session must never sign");
      },
      cancel: async () => undefined,
    });

    await transport.withdrawAllSessionsForCurrentAccount();
    await waitFor(() => client.disconnects.length === 1);
    await new Promise((resolve) => setTimeout(resolve, 0));
    assert.equal(transport.sessionCount(), 0);
    client.emit("session_request", personalSignEvent(41));
    await new Promise((resolve) => setTimeout(resolve, 10));
    assert.equal(client.responses.length, 0);

    client.failDisconnects = false;
    await transport.withdrawAllSessionsForCurrentAccount();
    await waitFor(() => client.disconnects.length === 2);
    assert.equal(transport.sessionCount(), 0);
  });

  test("repeat withdrawal is locally idempotent and does not repeat a successful disconnect", async () => {
    const client = new FakeWalletKitClient();
    const transport = createTransport(client);
    transport.setAccount(account, {
      personalSign: async (_account, review) => ({
        outcome: "rejected",
        identity: review.identity,
      }),
      cancel: async () => undefined,
    });

    const first = await transport.withdrawAllSessionsForCurrentAccount();
    await waitFor(() => client.disconnects.length === 1);
    await new Promise((resolve) => setTimeout(resolve, 0));
    const second = await transport.withdrawAllSessionsForCurrentAccount();

    assert.deepEqual(first.topics, [topic]);
    assert.deepEqual(second.topics, []);
    assert.equal(second.localAuthorityDenied, true);
    assert.deepEqual(client.disconnects, [topic]);
  });

  test("advertises and settles V3 only when complete native handlers are present", async () => {
    const ordinaryClient = new FakeWalletKitClient();
    ordinaryClient.session.namespaces.eip155.methods.push(
      "eth_signTypedData_v3",
    );
    const ordinary = createTransport(ordinaryClient);
    ordinary.setAccount(
      account,
      eip712V3SigningHandler(),
      ["eip155:1"],
      undefined,
      undefined,
      undefined,
      undefined,
      safetyRuntime([]),
    );
    await new Promise((resolve) => setTimeout(resolve, 20));
    assert.equal(ordinaryClient.disconnects.length, 0);
    assert.equal(ordinary.sessionCount(), 1);

    const incompleteClient = new FakeWalletKitClient();
    incompleteClient.session.namespaces.eip155.methods.push(
      "eth_signTypedData_v3",
    );
    const incomplete = createTransport(
      incompleteClient,
      undefined,
      undefined,
      [],
      true,
    );
    const incompleteHandler = eip712V3SigningHandler();
    delete incompleteHandler.cancelEip712V3;
    incomplete.setAccount(
      account,
      incompleteHandler,
      ["eip155:1"],
      undefined,
      undefined,
      undefined,
      undefined,
      safetyRuntime([]),
    );
    await waitFor(() => incompleteClient.disconnects.length === 1);
    assert.equal(incomplete.sessionCount(), 0);

    const noPolicyClient = new FakeWalletKitClient();
    noPolicyClient.session.namespaces.eip155.methods.push(
      "eth_signTypedData_v3",
    );
    const noPolicy = createTransport(
      noPolicyClient,
      undefined,
      undefined,
      [],
      true,
    );
    noPolicy.setAccount(account, eip712V3SigningHandler());
    await waitFor(() => noPolicyClient.disconnects.length === 1);
    assert.equal(noPolicy.sessionCount(), 0);

    const storage = new MemoryStore();
    const qualifiedClient = new FakeWalletKitClient();
    qualifiedClient.session.namespaces.eip155.methods.push(
      "eth_signTypedData_v3",
    );
    let signCalls = 0;
    const qualified = createTransport(
      qualifiedClient,
      new WalletConnectRequestJournal({ storage }),
      undefined,
      [],
      true,
    );
    qualified.setAccount(
      account,
      eip712V3SigningHandler({
        sign: async (_selected, review) => {
          signCalls += 1;
          assert.equal(
            review.typedDataHex,
            `0x${Buffer.from(eip712V3Payload, "utf8").toString("hex")}`,
          );
          assert.deepEqual(review.requester, {
            label: "Example",
            url: "https://example.com/",
            verified: false,
          });
          return {
            outcome: "signed",
            identity: review.identity,
            inputCommitment: keccak256(review.typedDataHex) as `0x${string}`,
            digest: `0x${"34".repeat(32)}`,
            signature: `0x${"12".repeat(65)}`,
            signer: review.address,
          };
        },
      }),
      ["eip155:1"],
      undefined,
      undefined,
      undefined,
      undefined,
      safetyRuntime([]),
    );
    assert.equal(qualified.sessionCount(), 1);
    qualifiedClient.emit("session_request", eip712V3Event(eip712V3Payload));
    await waitFor(() => qualifiedClient.responses.length === 1);
    const response = qualifiedClient.responses[0]?.response as {
      result?: unknown;
    };
    assert.equal(response.result, `0x${"12".repeat(65)}`);
    assert.equal(signCalls, 1);
    assert.doesNotMatch(storage.serializedValues(), /V3 transport sentinel/u);
    assert.doesNotMatch(
      storage.serializedValues(),
      /never persist this raw payload|https:\/\/example\.com|Example/u,
    );
  });

  test("runs V3 through all-dependent guardrails and blocks a restrictive pre-native policy", async () => {
    const client = new FakeWalletKitClient();
    client.session.namespaces.eip155.methods.push("eth_signTypedData_v3");
    const transport = createTransport(client, undefined, undefined, [], true);
    const events: string[] = [];
    let nativeCalls = 0;
    transport.setAccount(
      account,
      eip712V3SigningHandler({
        sign: async (_selected, review) => {
          nativeCalls += 1;
          return {
            outcome: "rejected",
            identity: review.identity,
          };
        },
      }),
      ["eip155:1"],
      undefined,
      undefined,
      undefined,
      undefined,
      safetyRuntime(events, {
        blockNativeGuardrail: true,
        requireAllUnverifiable: true,
      }),
    );
    client.emit("session_request", eip712V3Event(eip712V3Payload, 101));
    await waitFor(() => client.responses.length === 1);
    assert.equal(nativeCalls, 0);
    assert.deepEqual(events, [
      "guardrail:request",
      "guardrail:queued",
      "guardrail:native",
    ]);
    const response = client.responses[0]?.response as {
      error?: { readonly code?: unknown };
    };
    assert.equal(response.error?.code, 4100);
  });

  test("requires a fresh V3 acknowledgement when policy changes immediately before native", async () => {
    const client = new FakeWalletKitClient();
    client.session.namespaces.eip155.methods.push("eth_signTypedData_v3");
    const transport = createTransport(client, undefined, undefined, [], true);
    const events: string[] = [];
    const warnings: { reviewId: string; fingerprint: string }[] = [];
    let nativeCalls = 0;
    transport.subscribe((event) => {
      if (event.type === "guardrail-warning") {
        warnings.push({
          reviewId: event.reviewId,
          fingerprint: event.fingerprint,
        });
      }
    });
    transport.setAccount(
      account,
      eip712V3SigningHandler({
        sign: async (_selected, review) => {
          nativeCalls += 1;
          return { outcome: "rejected", identity: review.identity };
        },
      }),
      ["eip155:1"],
      undefined,
      undefined,
      undefined,
      undefined,
      safetyRuntime(events, {
        preNativeDrift: true,
        requireAllUnverifiable: true,
      }),
    );
    client.emit("session_request", eip712V3Event(eip712V3Payload, 102));
    await waitFor(() => warnings.length === 1);
    const requestWarning = warnings[0];
    assert.ok(requestWarning);
    assert.equal(
      transport.approveGuardrailWarning(
        requestWarning.reviewId,
        requestWarning.fingerprint,
      ),
      true,
    );
    await waitFor(() => warnings.length === 2);
    assert.equal(nativeCalls, 0);
    const preNativeWarning = warnings[1];
    assert.ok(preNativeWarning);
    assert.notEqual(preNativeWarning.fingerprint, requestWarning.fingerprint);
    assert.equal(
      transport.approveGuardrailWarning(
        preNativeWarning.reviewId,
        preNativeWarning.fingerprint,
      ),
      true,
    );
    await waitFor(() => client.responses.length === 1);
    assert.equal(nativeCalls, 1);
    assert.deepEqual(events, [
      "guardrail:request",
      "guardrail:present",
      "guardrail:request",
      "guardrail:queued",
      "guardrail:native",
      "guardrail:present",
      "guardrail:native",
    ]);
  });

  test("cancels the exact V3 identity on background and fences late native results", async () => {
    const client = new FakeWalletKitClient();
    client.session.namespaces.eip155.methods.push("eth_signTypedData_v3");
    const transport = createTransport(client, undefined, undefined, [], true);
    const cancelled: string[] = [];
    let finish: (() => void) | undefined;
    const pending = new Promise<void>((resolve) => {
      finish = resolve;
    });
    let entered: (() => void) | undefined;
    const started = new Promise<void>((resolve) => {
      entered = resolve;
    });
    transport.setAccount(
      account,
      eip712V3SigningHandler({
        sign: async (_selected, review) => {
          entered?.();
          await pending;
          return {
            outcome: "signed",
            identity: review.identity,
            inputCommitment: keccak256(review.typedDataHex) as `0x${string}`,
            digest: `0x${"34".repeat(32)}`,
            signature: `0x${"12".repeat(65)}`,
            signer: review.address,
          };
        },
        cancel: async (identity) => {
          cancelled.push(identity);
        },
      }),
      ["eip155:1"],
      undefined,
      undefined,
      undefined,
      undefined,
      safetyRuntime([]),
    );
    client.emit("session_request", eip712V3Event(eip712V3Payload, 103));
    await started;
    transport.cancelActiveSigningReview();
    await waitFor(() => cancelled.length === 1);
    assert.deepEqual(cancelled, [`${topic}:103`]);
    finish?.();
    await waitFor(() => client.responses.length === 1);
    const response = client.responses[0]?.response as {
      error?: { readonly code?: unknown };
      result?: unknown;
    };
    assert.equal(response.error?.code, 4100);
    assert.equal(response.result, undefined);
  });

  test("withdrawal cancels the exact V3 identity and drops its late result", async () => {
    const client = new FakeWalletKitClient();
    client.holdDisconnects = true;
    client.session.namespaces.eip155.methods.push("eth_signTypedData_v3");
    const transport = createTransport(client, undefined, undefined, [], true);
    const cancelled: string[] = [];
    let finish: (() => void) | undefined;
    const pending = new Promise<void>((resolve) => {
      finish = resolve;
    });
    let entered: (() => void) | undefined;
    const started = new Promise<void>((resolve) => {
      entered = resolve;
    });
    transport.setAccount(
      account,
      eip712V3SigningHandler({
        sign: async (_selected, review) => {
          entered?.();
          await pending;
          return {
            outcome: "signed",
            identity: review.identity,
            inputCommitment: keccak256(review.typedDataHex) as `0x${string}`,
            digest: `0x${"34".repeat(32)}`,
            signature: `0x${"12".repeat(65)}`,
            signer: review.address,
          };
        },
        cancel: async (identity) => {
          cancelled.push(identity);
        },
      }),
      ["eip155:1"],
      undefined,
      undefined,
      undefined,
      undefined,
      safetyRuntime([]),
    );
    client.emit("session_request", eip712V3Event(eip712V3Payload, 104));
    await started;
    await transport.withdrawAllSessionsForCurrentAccount(account.id);
    await waitFor(() => cancelled.length === 1);
    assert.deepEqual(cancelled, [`${topic}:104`]);
    finish?.();
    await new Promise((resolve) => setTimeout(resolve, 10));
    assert.equal(client.responses.length, 0);
    client.releaseDisconnects();
  });

  test("cancels the matching native review on the SDK expiry event", async () => {
    const client = new FakeWalletKitClient();
    const transport = createTransport(client);
    let cancelCalls = 0;
    let finish: (() => void) | undefined;
    const approval = new Promise<void>((resolve) => {
      finish = resolve;
    });
    transport.setAccount(account, {
      personalSign: async (_account, review) => {
        await approval;
        return {
          outcome: "signed",
          identity: review.identity,
          signature: `0x${"11".repeat(64)}1b`,
        };
      },
      cancel: async () => {
        cancelCalls += 1;
      },
    });
    client.emit("session_request", personalSignEvent(9));
    await new Promise((resolve) => setTimeout(resolve, 0));

    client.emit("session_request_expire", { id: 9 });
    await waitFor(() => cancelCalls === 1);
    finish?.();
    await waitFor(() => client.responses.length === 1);
    const response = client.responses[0]?.response as {
      error?: { code?: unknown };
      result?: unknown;
    };
    assert.equal(response.error?.code, 4100);
    assert.equal(response.result, undefined);
  });

  test("keeps safe methods unadvertised unless one complete runtime proves the exact full set", async () => {
    const client = new FakeWalletKitClient();
    client.session.namespaces.eip155.methods = [
      "eth_accounts",
      "eth_requestAccounts",
      "wallet_watchAsset",
    ];
    const transport = createTransport(client);
    const partial = safetyRuntime([]) as unknown as {
      advertisedSafeMethods: readonly string[];
    };
    partial.advertisedSafeMethods = ["wallet_watchAsset"];
    transport.setAccount(
      account,
      undefined,
      ["eip155:1"],
      undefined,
      undefined,
      undefined,
      undefined,
      partial as unknown as WalletConnectSafeGuardrailRuntime,
    );
    await waitFor(() => client.disconnects.length === 1);
    assert.equal(transport.sessionCount(), 0);
  });

  test("binds displayed proposal grants to the exact account snapshot at approval", async () => {
    const client = new FakeWalletKitClient();
    const event = proposalEvent();
    client.pendingProposals = { [event.id]: event.params };
    const transport = createTransport(client);
    const events: unknown[] = [];
    transport.subscribe((received) => events.push(received));
    transport.setAccount(account, signingHandler());
    client.emit("session_proposal", event);

    const proposal = events.find(
      (
        received,
      ): received is {
        readonly type: "proposal";
        readonly proposal: {
          readonly id: number;
          readonly name: string;
          readonly grantable:
            | {
                readonly accountId: string;
                readonly accountAddress: string;
                readonly methods: readonly string[];
              }
            | undefined;
        };
      } =>
        typeof received === "object" &&
        received !== null &&
        (received as { readonly type?: unknown }).type === "proposal",
    );
    assert.ok(proposal);
    assert.equal(proposal.proposal.name, "Example app");
    assert.deepEqual(proposal.proposal.grantable, {
      accountId: account.id,
      accountAddress: account.address,
      chains: ["eip155:1"],
      methods: ["eth_accounts", "eth_requestAccounts"],
      chainMethods: [
        {
          chainId: "eip155:1",
          methods: ["eth_accounts", "eth_requestAccounts"],
          omittedMethods: [],
        },
      ],
    });

    transport.setAccount(undefined);
    await assert.rejects(
      transport.approveProposal(event.id, account.id),
      /proposal authority changed/u,
    );
    assert.deepEqual(client.approvals, []);
  });

  test("approves a Base-only proposal when Base is enabled", async () => {
    const client = new FakeWalletKitClient();
    const event = proposalEvent(905);
    event.params.requiredNamespaces.eip155.chains = ["eip155:8453"];
    client.pendingProposals = { [event.id]: event.params };
    const baseTopic = "b".repeat(64);
    client.holdApprovals = true;
    const transport = createTransport(client);
    transport.setAccount(account, signingHandler(), [
      "eip155:1",
      "eip155:8453",
    ]);
    client.emit("session_proposal", event);

    const approvalPromise = transport.approveProposal(event.id, account.id);
    await client.approvalStarted;

    const approval = client.approvals[0] as {
      readonly namespaces: {
        readonly eip155: {
          readonly chains: readonly string[];
          readonly accounts: readonly string[];
          readonly methods: readonly string[];
          readonly events: readonly string[];
        };
      };
    };
    assert.deepEqual(approval.namespaces.eip155.chains, ["eip155:8453"]);
    assert.deepEqual(approval.namespaces.eip155.accounts, [
      `eip155:8453:${account.address}`,
    ]);
    client.releaseApproval({
      ...client.session,
      topic: baseTopic,
      namespaces: {
        eip155: {
          chains: [...approval.namespaces.eip155.chains],
          accounts: [...approval.namespaces.eip155.accounts],
          methods: [...approval.namespaces.eip155.methods],
          events: [],
        },
      },
    });
    await approvalPromise;
    assert.equal(
      transport.sessionViews().some((session) => session.id === baseTopic),
      true,
    );
  });

  test("returns safe approval categories and verifies the established session", async () => {
    const relayClient = new FakeWalletKitClient();
    const relayEvent = proposalEvent();
    relayClient.pendingProposals = { [relayEvent.id]: relayEvent.params };
    relayClient.approvalFailure = new Error("401 project id rejected");
    const relayTransport = createTransport(relayClient);
    relayTransport.setAccount(account, signingHandler());
    relayClient.emit("session_proposal", relayEvent);
    await assert.rejects(
      relayTransport.approveProposal(relayEvent.id, account.id),
      (error) =>
        error instanceof WalletConnectApprovalFailure &&
        error.category === "relay-configuration",
    );

    const missingClient = new FakeWalletKitClient();
    const missingEvent = proposalEvent(906);
    const missingTopic = "e".repeat(64);
    missingClient.holdApprovals = true;
    missingClient.omitApprovedSession = true;
    missingClient.pendingProposals = { [missingEvent.id]: missingEvent.params };
    const missingTransport = createTransport(missingClient);
    missingTransport.setAccount(account, signingHandler());
    missingClient.emit("session_proposal", missingEvent);
    const missingApproval = missingTransport.approveProposal(
      missingEvent.id,
      account.id,
    );
    await missingClient.approvalStarted;
    missingClient.releaseApproval({
      ...missingClient.session,
      topic: missingTopic,
    });
    await assert.rejects(
      missingApproval,
      (error) =>
        error instanceof WalletConnectApprovalFailure &&
        error.category === "session-not-established",
    );
    await waitFor(() => missingClient.disconnects.includes(missingTopic));
  });

  test("times out stalled approval and revokes a session that arrives late", async () => {
    const client = new FakeWalletKitClient();
    const event = proposalEvent(907);
    const lateTopic = "f".repeat(64);
    client.holdApprovals = true;
    client.pendingProposals = { [event.id]: event.params };
    const transport = createTransport(
      client,
      undefined,
      undefined,
      [],
      false,
      undefined,
      5,
    );
    transport.setAccount(account, signingHandler());
    client.emit("session_proposal", event);

    await assert.rejects(
      transport.approveProposal(event.id, account.id),
      (error) =>
        error instanceof WalletConnectApprovalFailure &&
        error.category === "approval-timeout",
    );
    client.releaseApproval({ ...client.session, topic: lateTopic });
    await waitFor(() => client.disconnects.includes(lateTopic));
  });

  test("denies a session installed after approval timeout while approval never settles", async () => {
    const client = new FakeWalletKitClient();
    const event = proposalEvent(909);
    const installedTopic = "d".repeat(64);
    const denialStore = new WalletConnectApprovalDenialStore(new MemoryStore());
    let signingCalls = 0;
    client.holdApprovals = true;
    client.pendingProposals = { [event.id]: event.params };
    const transport = createTransport(
      client,
      undefined,
      undefined,
      [],
      false,
      undefined,
      5,
      denialStore,
    );
    transport.setAccount(account, {
      personalSign: async () => {
        signingCalls += 1;
        assert.fail("a locally denied late session must never start signing");
      },
      cancel: async () => undefined,
    });
    client.emit("session_proposal", event);
    const approval = transport.approveProposal(event.id, account.id);
    await client.approvalStarted;

    await assert.rejects(
      approval,
      (error) =>
        error instanceof WalletConnectApprovalFailure &&
        error.category === "approval-timeout",
    );
    assert.equal(client.disconnects.includes(installedTopic), false);
    const sessionsBeforeLateInstall = transport.sessionCount();
    client.installSession({
      ...client.session,
      topic: installedTopic,
      namespaces: {
        eip155: {
          ...client.session.namespaces.eip155,
          methods: [
            ...client.session.namespaces.eip155.methods,
            "wallet_switchEthereumChain",
          ],
        },
      },
    });
    client.emit("session_request", {
      ...personalSignEvent(9091),
      topic: installedTopic,
    });
    await waitFor(() => client.disconnects.includes(installedTopic));
    assert.equal(signingCalls, 0);
    assert.equal(transport.sessionCount(), sessionsBeforeLateInstall);
    assert.equal(
      transport.sessionViews().some((session) => session.id === installedTopic),
      false,
    );

    const storedDenials = await denialStore.list();
    assert.equal(storedDenials?.length, 1);
    const restoredClient = new FakeWalletKitClient();
    restoredClient.installSession({
      ...client.session,
      topic: installedTopic,
      namespaces: {
        eip155: {
          ...client.session.namespaces.eip155,
          methods: [
            ...client.session.namespaces.eip155.methods,
            "wallet_switchEthereumChain",
          ],
        },
      },
    });
    restoredClient.pendingRequests = [
      { ...personalSignEvent(9092), topic: installedTopic },
    ];
    let restoredSigningCalls = 0;
    const restored = createTransport(
      restoredClient,
      undefined,
      undefined,
      [],
      false,
      undefined,
      5,
      denialStore,
      storedDenials ?? [],
    );
    restored.setAccount(account, {
      personalSign: async () => {
        restoredSigningCalls += 1;
        assert.fail("a restored late session must never start signing");
      },
      cancel: async () => undefined,
    });
    await waitFor(() => restoredClient.disconnects.includes(installedTopic));
    assert.equal(restoredSigningCalls, 0);
    assert.equal(
      restored.sessionViews().some((session) => session.id === installedTopic),
      false,
    );
  });

  test("retires a prewritten approval denial only after exact session validation", async () => {
    const client = new FakeWalletKitClient();
    const event = proposalEvent(9093);
    const denialStore = new WalletConnectApprovalDenialStore(new MemoryStore());
    const approvedTopic = "e".repeat(64);
    client.holdApprovals = true;
    client.pendingProposals = { [event.id]: event.params };
    const transport = createTransport(
      client,
      undefined,
      undefined,
      [],
      false,
      undefined,
      5,
      denialStore,
    );
    transport.setAccount(account, signingHandler());
    client.emit("session_proposal", event);
    const approval = transport.approveProposal(event.id, account.id);
    await client.approvalStarted;
    assert.equal((await denialStore.list())?.length, 1);
    const requestedNamespaces = (
      client.approvals[0] as {
        readonly namespaces: typeof client.session.namespaces;
      }
    ).namespaces;

    client.releaseApproval({
      ...client.session,
      topic: approvedTopic,
      namespaces: requestedNamespaces,
    });
    await approval;

    assert.equal((await denialStore.list())?.length, 0);
    assert.equal(client.disconnects.includes(approvedTopic), false);
    assert.equal(
      transport.sessionViews().some((session) => session.id === approvedTopic),
      true,
    );
  });

  test("fences an exact returned session when denial retirement cannot be persisted", async () => {
    const client = new FakeWalletKitClient();
    const event = proposalEvent(9094);
    const denialStorage = new MemoryStore();
    const denialStore = new WalletConnectApprovalDenialStore(denialStorage);
    const approvedTopic = "f".repeat(64);
    client.holdApprovals = true;
    client.pendingProposals = { [event.id]: event.params };
    const transport = createTransport(
      client,
      undefined,
      undefined,
      [],
      false,
      undefined,
      5,
      denialStore,
    );
    transport.setAccount(account, signingHandler());
    client.emit("session_proposal", event);
    const approval = transport.approveProposal(event.id, account.id);
    await client.approvalStarted;
    const requestedNamespaces = (
      client.approvals[0] as {
        readonly namespaces: typeof client.session.namespaces;
      }
    ).namespaces;
    denialStorage.failWrites = true;
    client.releaseApproval({
      ...client.session,
      topic: approvedTopic,
      namespaces: requestedNamespaces,
    });

    await assert.rejects(
      approval,
      (error) =>
        error instanceof WalletConnectApprovalFailure &&
        error.category === "storage-unavailable",
    );
    await waitFor(() => client.disconnects.includes(approvedTopic));
    assert.equal(
      transport.sessionViews().some((session) => session.id === approvedTopic),
      false,
    );
  });

  test("fails closed when a timed-out approval denial cannot be persisted", async () => {
    const client = new FakeWalletKitClient();
    const event = proposalEvent(9092);
    const denialStorage = new MemoryStore();
    denialStorage.failWrites = true;
    client.holdApprovals = true;
    client.pendingProposals = { [event.id]: event.params };
    const transport = createTransport(
      client,
      undefined,
      undefined,
      [],
      false,
      undefined,
      5,
      new WalletConnectApprovalDenialStore(denialStorage),
    );
    transport.setAccount(account, signingHandler());
    client.emit("session_proposal", event);

    await assert.rejects(
      transport.approveProposal(event.id, account.id),
      (error) =>
        error instanceof WalletConnectApprovalFailure &&
        error.category === "storage-unavailable",
    );
    assert.deepEqual(client.approvals, []);
    assert.equal(transport.sessionCount(), 0);
    transport.setAccount(account, signingHandler());
    assert.equal(transport.sessionCount(), 0);
  });

  test("fences a session installed before approval rejects", async () => {
    const client = new FakeWalletKitClient();
    const event = proposalEvent(910);
    const installedTopic = "e".repeat(64);
    client.pendingProposals = { [event.id]: event.params };
    client.approvalFailure = new Error("relay unavailable");
    client.approvalFailureSession = {
      ...client.session,
      topic: installedTopic,
    };
    const transport = createTransport(client);
    transport.setAccount(account, signingHandler());
    client.emit("session_proposal", event);

    await assert.rejects(
      transport.approveProposal(event.id, account.id),
      (error) =>
        error instanceof WalletConnectApprovalFailure &&
        error.category === "relay-unavailable",
    );
    await waitFor(() => client.disconnects.includes(installedTopic));
  });

  test("revokes an overgranted returned session", async () => {
    const client = new FakeWalletKitClient();
    const event = proposalEvent(911);
    const returnedTopic = "f".repeat(64);
    client.pendingProposals = { [event.id]: event.params };
    client.approvalSession = {
      ...client.session,
      topic: returnedTopic,
      namespaces: {
        eip155: {
          ...client.session.namespaces.eip155,
          methods: ["eth_accounts", "eth_requestAccounts", "personal_sign"],
        },
      },
    };
    const transport = createTransport(client);
    transport.setAccount(account, signingHandler());
    client.emit("session_proposal", event);

    await assert.rejects(
      transport.approveProposal(event.id, account.id),
      (error) =>
        error instanceof WalletConnectApprovalFailure &&
        error.category === "session-capabilities-mismatch",
    );
    await waitFor(() => client.disconnects.includes(returnedTopic));
  });

  test("returns control when proposal rejection stalls", async () => {
    const client = new FakeWalletKitClient();
    const event = proposalEvent(908);
    const closed: number[] = [];
    client.holdRejections = true;
    const transport = createTransport(
      client,
      undefined,
      undefined,
      [],
      false,
      undefined,
      5,
    );
    transport.subscribe((event) => {
      if (event.type === "proposal-closed") closed.push(event.id);
    });
    client.emit("session_proposal", event);

    await assert.rejects(
      transport.rejectProposal(event.id),
      (error) =>
        error instanceof WalletConnectApprovalFailure &&
        error.category === "approval-timeout",
    );
    assert.deepEqual(closed, []);
    client.releaseRejection();
  });

  test("fences a session returned after proposal authority changes during approval", async () => {
    const client = new FakeWalletKitClient();
    const event = proposalEvent();
    const returnedTopic = "b".repeat(64);
    client.holdApprovals = true;
    client.pendingProposals = { [event.id]: event.params };
    const revocationStorage = new MemoryStore();
    const revocations = new WalletConnectRevocationStore(revocationStorage);
    const transport = createTransport(
      client,
      new WalletConnectRequestJournal({ storage: new MemoryStore() }),
      revocations,
    );
    let signingCalls = 0;
    const handler: WalletConnectSigningHandler = {
      personalSign: async (_selected, review) => {
        signingCalls += 1;
        return { outcome: "rejected", identity: review.identity };
      },
      cancel: async () => undefined,
    };
    transport.setAccount(account, handler);
    client.emit("session_proposal", event);

    const approval = transport.approveProposal(event.id, account.id);
    await client.approvalStarted;
    transport.setAccount(undefined);
    client.releaseApproval({ ...client.session, topic: returnedTopic });

    await assert.rejects(approval, /proposal authority changed/u);
    await waitFor(
      () =>
        client.disconnects.includes(topic) &&
        client.disconnects.includes(returnedTopic),
    );
    assert.equal(transport.sessionCount(), 0);
    assert.deepEqual(transport.sessionViews(), []);
    assert.deepEqual(await revocations.list(), [topic, returnedTopic]);

    client.emit("session_request", {
      ...personalSignEvent(820),
      topic: returnedTopic,
    });
    await new Promise((resolve) => setTimeout(resolve, 0));
    assert.equal(signingCalls, 0);
    assert.equal(client.responses.length, 0);
  });

  test("journals safe review context and settles only after explicit matching approval", async () => {
    const client = new FakeWalletKitClient();
    client.session.namespaces.eip155.methods = [
      "eth_accounts",
      "eth_requestAccounts",
      "wallet_watchAsset",
    ];
    const events: string[] = [];
    const transport = createTransport(client);
    transport.setAccount(
      account,
      undefined,
      ["eip155:1"],
      undefined,
      undefined,
      undefined,
      undefined,
      safetyRuntime(events),
    );
    client.emit("session_request", watchAssetEvent());
    await waitFor(() => transport.pendingSafeMethodReviews().length === 1);
    assert.deepEqual(events, ["present"]);
    assert.equal(client.responses.length, 0);

    assert.equal(
      await transport.approveSafeMethodReview(
        "wc-safe-review:0123456789abcdef0123456789abcdef",
        `0x${"1".repeat(64)}`,
      ),
      true,
    );
    await waitFor(() => client.responses.length === 1);
    const response = client.responses[0]?.response as { result?: unknown };
    assert.equal(response.result, true);
    assert.deepEqual(events, ["present", "approve"]);
  });

  test("times out a stalled safe review approval and records a terminal denial", async () => {
    const client = new FakeWalletKitClient();
    client.session.namespaces.eip155.methods = [
      "eth_accounts",
      "eth_requestAccounts",
      "wallet_watchAsset",
    ];
    const baseRuntime = safetyRuntime([]);
    let cancellationCalls = 0;
    const runtime: WalletConnectSafeGuardrailRuntime = {
      ...baseRuntime,
      approveSafeMethod: async () => new Promise<true>(() => undefined),
      cancelAll: async () => {
        cancellationCalls += 1;
        return { safeCancelled: 1 };
      },
    };
    const transport = createTransport(
      client,
      undefined,
      undefined,
      [],
      false,
      undefined,
      5,
    );
    transport.setAccount(
      account,
      undefined,
      ["eip155:1"],
      undefined,
      undefined,
      undefined,
      undefined,
      runtime,
    );
    client.emit("session_request", watchAssetEvent(725));
    await waitFor(() => transport.pendingSafeMethodReviews().length === 1);

    assert.equal(
      await transport.approveSafeMethodReview(
        "wc-safe-review:0123456789abcdef0123456789abcdef",
        `0x${"1".repeat(64)}`,
      ),
      false,
    );
    await waitFor(
      () => cancellationCalls === 1 && client.responses.length === 1,
    );
    const response = client.responses[0]?.response as {
      error?: { code?: unknown };
    };
    assert.equal(response.error?.code, -32603);
    assert.equal(transport.pendingSafeMethodReviews().length, 0);
  });

  test("an add-chain commit survives only its own synchronous registry refresh", async () => {
    const client = new FakeWalletKitClient();
    client.session.namespaces.eip155.methods = [
      "eth_accounts",
      "eth_requestAccounts",
      "wallet_addEthereumChain",
    ];
    const savedChains: string[] = [];
    const baseRuntime = safetyRuntime([]);
    let transport: WalletConnectTransport;
    const runtime: WalletConnectSafeGuardrailRuntime = {
      ...baseRuntime,
      resolveSafeMethod: async (context) => ({
        state: "review-required" as const,
        review: {
          reviewId: "wc-safe-review:fedcba9876543210fedcba9876543210",
          fingerprint: `0x${"6".repeat(64)}`,
          expiresAt: context.expiresAt,
          kind: "add-chain" as const,
          request: {
            method: "wallet_addEthereumChain" as const,
            chainId: "eip155:8453" as const,
            rpcChainId: "0x2105" as const,
            chainName: "Base",
            nativeCurrency: { name: "Ether", symbol: "ETH", decimals: 18 },
            rpcUrls: ["https://mainnet.base.org/"],
            blockExplorerUrls: ["https://base.blockscout.com/"],
            iconUrls: [],
          },
          persistence: "user-approval-required" as const,
          chainDisposition: "custom-policy-required" as const,
        },
      }),
      approveSafeMethod: async () => {
        const origin = transport.currentChainRegistryCommitOrigin();
        assert.ok(origin);
        savedChains.push("eip155:8453");
        // This is the synchronous mutateAndNotify callback. Only its exact
        // opaque identity may preserve the committing safe review.
        transport.suspendAuthorityAdmission(origin);
        return null;
      },
    };
    transport = createTransport(client);
    transport.setAccount(
      account,
      undefined,
      ["eip155:1"],
      undefined,
      undefined,
      undefined,
      undefined,
      runtime,
    );
    client.emit("session_request", addChainEvent(730));
    await waitFor(() => transport.pendingSafeMethodReviews().length === 1);

    assert.equal(
      await transport.approveSafeMethodReview(
        "wc-safe-review:fedcba9876543210fedcba9876543210",
        `0x${"6".repeat(64)}`,
      ),
      true,
    );
    transport.setAccount(
      account,
      undefined,
      ["eip155:1", "eip155:8453"],
      undefined,
      undefined,
      undefined,
      undefined,
      runtime,
    );
    assert.deepEqual(savedChains, ["eip155:8453"]);
    await waitFor(() => client.responses.length === 1);
    assert.equal(
      (client.responses[0]?.response as { result?: unknown }).result,
      null,
    );
    assert.equal(client.disconnects.length, 0);
    assert.equal(transport.pendingSafeMethodReviews().length, 0);
  });

  test("rejects every pending safe review during lifecycle withdrawal", async () => {
    const client = new FakeWalletKitClient();
    client.session.namespaces.eip155.methods = [
      "eth_accounts",
      "eth_requestAccounts",
      "wallet_watchAsset",
    ];
    const events: string[] = [];
    const transport = createTransport(client);
    transport.setAccount(
      account,
      undefined,
      ["eip155:1"],
      undefined,
      undefined,
      undefined,
      undefined,
      safetyRuntime(events),
    );
    client.emit("session_request", watchAssetEvent());
    await waitFor(() => transport.pendingSafeMethodReviews().length === 1);

    await transport.rejectAllSafeMethodReviews();
    await waitFor(() => client.responses.length === 1);
    assert.equal(transport.pendingSafeMethodReviews().length, 0);
    assert.deepEqual(events, ["present", "reject"]);
    assert.equal(
      (client.responses[0]?.response as { error?: { code?: unknown } }).error
        ?.code,
      4001,
    );
  });

  test("lifecycle withdrawal settles the open safe review and leaves queued reviews unopened", async () => {
    const client = new FakeWalletKitClient();
    client.session.namespaces.eip155.methods = [
      "eth_accounts",
      "eth_requestAccounts",
      "wallet_watchAsset",
    ];
    const events: string[] = [];
    const baseRuntime = safetyRuntime(events);
    const runtime: WalletConnectSafeGuardrailRuntime = {
      ...baseRuntime,
      resolveSafeMethod: async (context) => ({
        state: "review-required" as const,
        review: {
          reviewId: `wc-safe-review:${context.requestId.toString(16).padStart(32, "0")}`,
          fingerprint: `0x${context.requestId.toString(16).padStart(64, "0")}`,
          expiresAt: context.expiresAt,
          kind: "watch-asset" as const,
          request: {
            method: "wallet_watchAsset" as const,
            type: "ERC20" as const,
            address: "0x0000000000000000000000000000000000000002",
          },
          persistence: "user-approval-required" as const,
        },
      }),
    };
    const transport = createTransport(client);
    transport.setAccount(
      account,
      undefined,
      ["eip155:1"],
      undefined,
      undefined,
      undefined,
      undefined,
      runtime,
    );
    client.emit("session_request", watchAssetEvent(721));
    client.emit("session_request", watchAssetEvent(722));
    await waitFor(() => transport.pendingSafeMethodReviews().length === 1);

    await transport.withdrawLifecycleAuthority();
    assert.equal(transport.pendingSafeMethodReviews().length, 0);
    assert.equal(transport.sessionCount(), 0);
    const denial = client.responses.find(
      ({ response }) => (response as { id: number }).id === 721,
    );
    assert.deepEqual(
      (denial?.response as { error?: { code?: unknown } }).error?.code,
      4001,
    );
    assert.equal(events.filter((event) => event === "present").length, 1);
    assert.deepEqual(client.disconnects, [topic]);

    const responseCount = client.responses.length;
    client.emit("session_request", watchAssetEvent(723));
    await new Promise((resolve) => setTimeout(resolve, 0));
    assert.equal(client.responses.length, responseCount);
    assert.equal(transport.pendingSafeMethodReviews().length, 0);
  });

  test("lifecycle withdrawal awaits an already-settling safe approval and returns 4001", async () => {
    const client = new FakeWalletKitClient();
    client.session.namespaces.eip155.methods = [
      "eth_accounts",
      "eth_requestAccounts",
      "wallet_watchAsset",
    ];
    const events: string[] = [];
    const baseRuntime = safetyRuntime(events);
    let releaseApproval: () => void = () => undefined;
    let markApprovalStarted: () => void = () => undefined;
    const approvalStarted = new Promise<void>((resolve) => {
      markApprovalStarted = resolve;
    });
    const approvalBlocked = new Promise<void>((resolve) => {
      releaseApproval = resolve;
    });
    const runtime: WalletConnectSafeGuardrailRuntime = {
      ...baseRuntime,
      approveSafeMethod: async () => {
        markApprovalStarted();
        await approvalBlocked;
        return true;
      },
      cancelAll: async () => {
        releaseApproval();
        return { safeCancelled: 1 };
      },
    };
    const transport = createTransport(client);
    transport.setAccount(
      account,
      undefined,
      ["eip155:1"],
      undefined,
      undefined,
      undefined,
      undefined,
      runtime,
    );
    client.emit("session_request", watchAssetEvent(724));
    await waitFor(() => transport.pendingSafeMethodReviews().length === 1);
    const approval = transport.approveSafeMethodReview(
      "wc-safe-review:0123456789abcdef0123456789abcdef",
      `0x${"1".repeat(64)}`,
    );
    await approvalStarted;

    const withdrawal = transport.withdrawLifecycleAuthority();
    await Promise.all([approval, withdrawal]);
    assert.equal(client.responses.length, 1);
    const response = client.responses[0]?.response as {
      error?: { code?: unknown };
      result?: unknown;
    };
    assert.equal(response.error?.code, 4001);
    assert.equal(response.result, undefined);
    assert.equal(transport.pendingSafeMethodReviews().length, 0);
    assert.equal(transport.sessionCount(), 0);
    assert.deepEqual(client.disconnects, [topic]);
  });

  test("a paired-scope deletion failure remains locally denied and never starts remote disconnect", async () => {
    const client = new FakeWalletKitClient();
    client.session.namespaces.eip155.methods = [
      "eth_accounts",
      "eth_requestAccounts",
    ];
    const events: string[] = [];
    const transport = createTransport(client);
    transport.setAccount(
      account,
      undefined,
      ["eip155:1"],
      undefined,
      undefined,
      undefined,
      undefined,
      safetyRuntime(events, { failDelete: true }),
    );
    await assert.rejects(() => transport.disconnectSession(topic));
    assert.deepEqual(events, ["cancel", "delete"]);
    assert.equal(transport.sessionCount(), 0);
    assert.deepEqual(client.disconnects, []);
  });

  test("retains the first fenced runtime through a concurrent account-runtime change", async () => {
    const client = new FakeWalletKitClient();
    const transport = createTransport(client);
    const firstEvents: string[] = [];
    const secondEvents: string[] = [];
    transport.setAccount(
      account,
      signingHandler(),
      ["eip155:1"],
      undefined,
      undefined,
      undefined,
      undefined,
      safetyRuntime(firstEvents),
    );
    // This schedules withdrawal with the first runtime. A second explicit
    // disconnect races before its durable cleanup starts and must not replace
    // that original scope-deletion authority.
    transport.setAccount(
      account,
      signingHandler(),
      ["eip155:1"],
      undefined,
      undefined,
      undefined,
      undefined,
      safetyRuntime(secondEvents),
    );
    await transport.disconnectSession(topic);
    assert.deepEqual(firstEvents, ["cancel", "delete"]);
    assert.deepEqual(secondEvents, []);
  });

  test("ensureRelayConnected reopens a closed socket for active sessions and flushes pending settlements", async () => {
    const client = new FakeWalletKitClient();
    const transport = createTransport(client);
    transport.setAccount(account, signingHandler(), ["eip155:1"]);

    client.failResponses = 1;
    client.emit("session_request", personalSignEvent(901));
    await waitFor(() => client.responses.length === 0);
    // Allow initial failed respondSessionRequest to leave a pending settlement.
    await new Promise((resolve) => setTimeout(resolve, 25));

    client.core.relayer.connected = false;
    transport.ensureRelayConnected();
    // Single-flight while reconnect is already running or connected.
    transport.ensureRelayConnected();
    await waitFor(() => client.responses.length === 1);
    assert.equal(client.relayOpenCalls, 1);
    assert.equal(client.core.relayer.connected, true);

    // Idle transport with no sessions/pairings/proposals skips relay open.
    await transport.disconnectSession(topic);
    client.core.relayer.connected = false;
    transport.ensureRelayConnected();
    assert.equal(client.relayOpenCalls, 1);
  });

  test("suspending admission on transient reload failure preserves compatible sessions and replays deferred requests", async () => {
    const client = new FakeWalletKitClient();
    const transport = createTransport(client);
    const handler = signingHandler();
    transport.setAccount(account, handler, ["eip155:1"]);

    transport.suspendAuthorityAdmission();
    assert.equal(transport.sessionCount(), 1);
    assert.deepEqual(client.disconnects, []);

    client.emit("session_request", personalSignEvent(902));
    await new Promise((resolve) => setTimeout(resolve, 25));
    assert.equal(client.responses.length, 0);

    transport.setAccount(account, handler, ["eip155:1"]);
    await waitFor(() => client.responses.length === 1);
    assert.equal(transport.sessionCount(), 1);
    assert.deepEqual(client.disconnects, []);
  });
});
