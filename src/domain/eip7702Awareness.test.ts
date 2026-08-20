import assert from "node:assert/strict";
import test from "node:test";

import {
  createEip7702AwarenessObservation,
  parseEip7702AccountCode,
} from "./eip7702Awareness";

const DELEGATE = "0x1234567890abcdef1234567890abcdef12345678";
const DESIGNATOR = `0xef0100${DELEGATE.slice(2)}`;
const CHAIN = { id: "eip155:1" as const, name: "Ethereum" };
const BLOCK = { number: "0x10", hash: `0x${"a".repeat(64)}` };

test("strictly parses an exact EIP-7702 designator without following it", () => {
  assert.deepEqual(parseEip7702AccountCode("0x"), {
    kind: "empty",
    codeHash:
      "0xc5d2460186f7233c927e7db2dcc703c0e500b653ca82273b7bfad8045d85a470",
  });
  const parsed = parseEip7702AccountCode(
    `0xef0100${DELEGATE.slice(2).toUpperCase()}`,
  );
  assert.equal(parsed.kind, "delegated");
  assert.equal(
    parsed.kind === "delegated" ? parsed.delegate : undefined,
    "0x1234567890AbcdEF1234567890aBcdef12345678",
  );
  assert.equal(parseEip7702AccountCode(`${DESIGNATOR}00`).kind, "contract");
  assert.equal(
    parseEip7702AccountCode("0xef0100" + "00".repeat(19)).kind,
    "contract",
  );
  assert.throws(() => parseEip7702AccountCode("0x0"));
  assert.throws(() => parseEip7702AccountCode("not-code"));
  assert.throws(() => parseEip7702AccountCode(`0xef0100${"00".repeat(20)}`));
});

test("projects only a bounded first delegate outcome", () => {
  const delegated = parseEip7702AccountCode(DESIGNATOR);
  const contract = parseEip7702AccountCode("0x6000");
  const nested = parseEip7702AccountCode(DESIGNATOR.replace(/78$/u, "79"));
  const empty = parseEip7702AccountCode("0x");
  const shared = [CHAIN, `0x${"b".repeat(64)}`, BLOCK, delegated] as const;

  assert.equal(
    createEip7702AwarenessObservation(...shared, contract).status,
    "delegated",
  );
  assert.equal(
    createEip7702AwarenessObservation(...shared, nested).status,
    "nested",
  );
  assert.equal(
    createEip7702AwarenessObservation(...shared, empty).status,
    "empty-delegate-code",
  );
  assert.equal(
    createEip7702AwarenessObservation(
      CHAIN,
      `0x${"b".repeat(64)}`,
      BLOCK,
      contract,
    ).status,
    "none",
  );
  assert.throws(() => createEip7702AwarenessObservation(...shared));
});
