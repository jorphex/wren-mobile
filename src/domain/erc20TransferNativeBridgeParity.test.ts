import assert from "node:assert/strict";
import { test } from "node:test";

import type {
  WrenVaultErc20TransferSigningRequest,
  WrenVaultErc20TransferSigningResult,
} from "../../modules/wren-vault/src/WrenVault.types";
import type {
  Erc20TransferSigningAuthorization,
  Erc20TransferSigningRequest,
} from "./erc20TransferExecution";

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

type RequestParity = Assert<
  Equal<WrenVaultErc20TransferSigningRequest, Erc20TransferSigningRequest>
>;
type ResultParity = Assert<
  Equal<WrenVaultErc20TransferSigningResult, Erc20TransferSigningAuthorization>
>;

test("native ERC-20 bridge types remain identical to the execution verifier contract", () => {
  const requestParity: RequestParity = true;
  const resultParity: ResultParity = true;
  assert.equal(requestParity, true);
  assert.equal(resultParity, true);
});
