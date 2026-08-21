import assert from "node:assert/strict";
import { describe, test } from "node:test";

import { createEip712Review } from "../domain/eip712";
import {
  createDappGuardrailScope,
  createDappGuardrailSessionScopeId,
  type DappGuardrailPolicy,
  type DappGuardrailScope,
} from "../domain/dappGuardrail";
import type {
  SaveSessionGuardrailInput,
  SessionGuardrailStore,
} from "../adapters/sqlite/sessionGuardrails";
import {
  SessionGuardrailAdmissionError,
  createSessionGuardrailApplication,
  presentEip712V4AuthorityRecognition,
} from "./sessionGuardrails";

const topic = "a".repeat(64);
const reconnectTopic = "b".repeat(64);
const account = "0x0000000000000000000000000000000000000001";
const target = "0x0000000000000000000000000000000000000002";
const otherTarget = "0x0000000000000000000000000000000000000003";

function input(
  candidateTopic = topic,
  candidateAccount = account,
  chainId = "eip155:1",
) {
  return { topic: candidateTopic, account: candidateAccount, chainId };
}

function intent(overrides: Record<string, unknown> = {}) {
  return {
    targets: [target],
    nativeValue: "0",
    tokenAmounts: [],
    spenders: [],
    unverifiable: [],
    ...overrides,
  };
}

function key(scope: DappGuardrailScope) {
  return `${scope.sessionScope}:${scope.account}:${scope.chainId}`;
}

function memoryStore() {
  const policies = new Map<string, DappGuardrailPolicy>();
  const removedScopes: `wc-session-v1:${string}`[][] = [];
  let failRemoval = false;
  const store: SessionGuardrailStore = {
    async read(scope) {
      return policies.get(key(scope));
    },
    async save(candidate: SaveSessionGuardrailInput) {
      const previous = policies.get(key(candidate.scope));
      const policy = {
        version: 1 as const,
        ...candidate.scope,
        ...candidate.body,
        createdAt: previous?.createdAt ?? candidate.nowSeconds,
        updatedAt: candidate.nowSeconds,
        revision: (previous?.revision ?? 0) + 1,
      } as DappGuardrailPolicy;
      policies.set(key(candidate.scope), policy);
      return policy;
    },
    async remove(scope) {
      return policies.delete(key(scope));
    },
    async removeForSessionScopes(scopes) {
      if (failRemoval) throw new Error("unavailable");
      removedScopes.push([...scopes]);
      let count = 0;
      for (const [policyKey, policy] of policies) {
        if (scopes.includes(policy.sessionScope)) {
          policies.delete(policyKey);
          count += 1;
        }
      }
      return count;
    },
  };
  return {
    store,
    policies,
    removedScopes,
    failRemoval: () => {
      failRemoval = true;
    },
  };
}

function application(store: SessionGuardrailStore, active = () => true) {
  return createSessionGuardrailApplication({
    store,
    sessions: { isActiveScope: active },
    nowSeconds: () => 100,
  });
}

describe("session guardrail application integration", () => {
  test("uses a live exact session scope and requires an exact fresh warning acknowledgement", async () => {
    const memory = memoryStore();
    const app = application(memory.store);
    const changes: unknown[] = [];
    const unsubscribe = app.subscribe((event) => changes.push(event));
    const policy = await app.save(input(), {
      mode: "warn",
      targets: [target],
    });
    assert.equal(policy.sessionScope, createDappGuardrailSessionScopeId(topic));
    assert.equal(JSON.stringify(changes).includes(topic), false);
    const first = await app.checkAtRequestTime({
      scope: input(),
      intent: intent({ targets: [otherTarget] }),
    });
    assert.equal(first.state, "warning-required");
    assert.equal(first.phase, "request-time");
    await assert.rejects(
      () => app.checkAtRequestTime({ scope: input(), intent: { targets: [] } }),
      (error) =>
        error instanceof SessionGuardrailAdmissionError &&
        error.code === "invalid-input",
    );
    const admitted = await app.recheckAfterQueuedChange({
      scope: input(),
      intent: intent({ targets: [otherTarget] }),
      acknowledgedFingerprint: first.review.fingerprint,
    });
    assert.equal(admitted.state, "admitted");
    const changedIntent = await app.recheckImmediatelyBeforeNative({
      scope: input(),
      intent: intent({ targets: [otherTarget], nativeValue: "1" }),
      acknowledgedFingerprint: first.review.fingerprint,
    });
    assert.equal(changedIntent.state, "warning-required");
    const changedPolicy = await app.save(input(), {
      mode: "warn",
      targets: [],
    });
    assert.notEqual(changedPolicy.revision, policy.revision);
    const staleAcknowledgement = await app.recheckImmediatelyBeforeNative({
      scope: input(),
      intent: intent({ targets: [otherTarget] }),
      acknowledgedFingerprint: first.review.fingerprint,
    });
    assert.equal(staleAcknowledgement.state, "warning-required");
    unsubscribe();
  });

  test("blocks closed at all execution boundaries and never treats a recognizer as authority", async () => {
    const memory = memoryStore();
    const app = application(memory.store);
    await app.save(input(), { mode: "block", targets: [target] });
    for (const check of [
      app.checkAtRequestTime.bind(app),
      app.recheckAfterQueuedChange.bind(app),
      app.recheckImmediatelyBeforeNative.bind(app),
    ]) {
      await assert.rejects(
        () =>
          check({ scope: input(), intent: intent({ targets: [otherTarget] }) }),
        (error) =>
          error instanceof SessionGuardrailAdmissionError &&
          error.code === "blocked" &&
          error.jsonRpcCode === 4100,
      );
    }

    const review = createEip712Review(
      {
        identity: `${topic}:1`,
        chainId: "eip155:1",
        selectedAddress: account,
        params: [
          account,
          JSON.stringify({
            types: {
              EIP712Domain: [
                { name: "name", type: "string" },
                { name: "version", type: "string" },
                { name: "chainId", type: "uint256" },
                { name: "verifyingContract", type: "address" },
              ],
              Permit: [
                { name: "owner", type: "address" },
                { name: "spender", type: "address" },
                { name: "value", type: "uint256" },
                { name: "nonce", type: "uint256" },
                { name: "deadline", type: "uint256" },
              ],
            },
            primaryType: "Permit",
            domain: {
              name: "Token",
              version: "1",
              chainId: 1,
              verifyingContract: target,
            },
            message: {
              owner: account,
              spender: otherTarget,
              value: "1",
              nonce: "0",
              deadline: "101",
            },
          }),
        ],
        requester: { label: "Example", url: "https://example.test" },
        expiresAt: 101,
      },
      100,
    );
    const presentation = presentEip712V4AuthorityRecognition(review, 100);
    assert.equal(presentation.version, "V4");
    assert.equal(presentation.displayOnly, true);
    assert.equal(presentation.authorizesSigning, false);
    assert.equal(presentation.recognition.recognized, true);
  });

  test("requires active-session re-admission and removes policies before session revocation starts", async () => {
    const memory = memoryStore();
    const app = application(memory.store);
    await app.save(input(), { mode: "warn", targets: [target] });
    await assert.rejects(
      () =>
        application(memory.store, () => false).checkAtRequestTime({
          scope: input(),
          intent: intent(),
        }),
      (error) =>
        error instanceof SessionGuardrailAdmissionError &&
        error.code === "session-unavailable",
    );

    let locallyDenied = false;
    let settled = false;
    await app.removeBeforeSessionRevocation([topic], {
      async fenceLocalAuthority(topics) {
        assert.deepEqual(topics, [topic]);
        locallyDenied = true;
        assert.equal(memory.policies.size, 1);
        return { localAuthorityDenied: true };
      },
      async settleRemoteRevocation() {
        settled = true;
        assert.equal(locallyDenied, true);
        assert.equal(memory.policies.size, 0);
        return "withdrawn";
      },
    });
    assert.equal(settled, true);
    assert.deepEqual(memory.removedScopes, [
      [createDappGuardrailSessionScopeId(topic)],
    ]);
    assert.equal(
      memory.policies.has(
        key(
          createDappGuardrailScope({
            sessionScope: createDappGuardrailSessionScopeId(reconnectTopic),
            account,
            chainId: "eip155:1",
          }),
        ),
      ),
      false,
    );

    const blocked = memoryStore();
    const blockedApp = application(blocked.store);
    blocked.failRemoval();
    let remoteSettlement = false;
    await assert.rejects(
      () =>
        blockedApp.removeBeforeSessionRevocation([topic], {
          async fenceLocalAuthority() {
            return { localAuthorityDenied: true };
          },
          async settleRemoteRevocation() {
            remoteSettlement = true;
          },
        }),
      (error) =>
        error instanceof SessionGuardrailAdmissionError &&
        error.code === "storage-unavailable",
    );
    assert.equal(remoteSettlement, false);

    const remoteFailure = memoryStore();
    const remoteFailureApp = application(remoteFailure.store);
    await remoteFailureApp.save(input(), { mode: "warn", targets: [target] });
    let localDenialSurvivedRemoteFailure = false;
    await assert.rejects(
      () =>
        remoteFailureApp.removeBeforeSessionRevocation([topic], {
          async fenceLocalAuthority() {
            localDenialSurvivedRemoteFailure = true;
            return { localAuthorityDenied: true };
          },
          async settleRemoteRevocation() {
            throw new Error("relay unavailable");
          },
        }),
      /relay unavailable/,
    );
    assert.equal(localDenialSurvivedRemoteFailure, true);
    assert.equal(remoteFailure.policies.size, 0);
  });

  test("cancels an in-flight save before revocation deletion so it cannot resurrect a policy", async () => {
    const memory = memoryStore();
    let writeStarted!: () => void;
    const writing = new Promise<void>((resolve) => {
      writeStarted = resolve;
    });
    let releaseWrite!: () => void;
    const release = new Promise<void>((resolve) => {
      releaseWrite = resolve;
    });
    const store: SessionGuardrailStore = {
      ...memory.store,
      async save(candidate, options) {
        writeStarted();
        await release;
        if (options?.signal?.aborted) throw new Error("cancelled");
        return memory.store.save(candidate);
      },
    };
    const app = application(store);
    const saving = app.save(input(), { mode: "warn", targets: [target] });
    await writing;

    await app.removeBeforeSessionRevocation([topic], {
      async fenceLocalAuthority() {
        return { localAuthorityDenied: true };
      },
      async settleRemoteRevocation() {
        return undefined;
      },
    });
    assert.equal(memory.policies.size, 0);

    releaseWrite();
    await assert.rejects(
      () => saving,
      (error) =>
        error instanceof SessionGuardrailAdmissionError &&
        error.code === "cancelled",
    );
    assert.equal(memory.policies.size, 0);
  });
});
