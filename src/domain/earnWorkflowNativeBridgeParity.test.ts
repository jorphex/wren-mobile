import assert from "node:assert/strict";
import { test } from "node:test";

import type {
  WrenVaultEarnWorkflowSigningRequest,
  WrenVaultEarnWorkflowSigningResult,
  WrenVaultContractCallSigningRequest,
} from "../../modules/wren-vault/src/WrenVault.types";
import type {
  EarnWorkflowNativeResult,
  EarnWorkflowSigningRequest,
} from "./earnWorkflowSigning";

type Equal<Left, Right> =
  (<Value>() => Value extends Left ? 1 : 2) extends <
    Value,
  >() => Value extends Right ? 1 : 2
    ? (<Value>() => Value extends Right ? 1 : 2) extends <
        Value,
      >() => Value extends Left ? 1 : 2
      ? true
      : false
    : false;
type Assert<Condition extends true> = Condition;

type ExpectedWireRequest = Omit<EarnWorkflowSigningRequest, "contractCall"> & {
  readonly contractCall: WrenVaultContractCallSigningRequest;
};
type RequestParity = Assert<
  Equal<WrenVaultEarnWorkflowSigningRequest, ExpectedWireRequest>
>;
type ResultParity = Assert<
  Equal<WrenVaultEarnWorkflowSigningResult, EarnWorkflowNativeResult>
>;

test("native Earn bridge preserves the workflow contract with an Expo-safe signer", () => {
  const requestParity: RequestParity = true;
  const resultParity: ResultParity = true;
  assert.equal(requestParity, true);
  assert.equal(resultParity, true);
});
