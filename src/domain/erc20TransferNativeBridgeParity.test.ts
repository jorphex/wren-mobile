import assert from "node:assert/strict";
import { test } from "node:test";

import type {
  WrenVaultErc20TransferSigningRequest,
  WrenVaultErc20TransferSigningResult,
  WrenVaultEip1559FeeEditPreparation,
  WrenVaultBridgeSigner,
} from "../../modules/wren-vault/src/WrenVault.types";
import type {
  Erc20TransferSigningAuthorization,
  Erc20TransferSigningRequest,
} from "./erc20TransferExecution";
import type { AddressSafetyHint } from "./addressSafety";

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

type ExpectedWireRequest = Omit<
  Erc20TransferSigningRequest,
  "reviewEvidence" | "signer"
> & {
  readonly signer: WrenVaultBridgeSigner;
  readonly addressSafety?: readonly AddressSafetyHint[];
  readonly reviewEvidence: Omit<
    Erc20TransferSigningRequest["reviewEvidence"],
    "additionalFee" | "feeEdit"
  > & {
    readonly additionalFee?: Readonly<{
      readonly kind: "op-stack-l1-fee";
      readonly l1Fee: string;
      readonly operatorFee?: string;
      readonly oracle: "0x420000000000000000000000000000000000000F";
      readonly unsignedTransaction: `0x02${string}`;
    }>;
    readonly feeEdit?: WrenVaultEip1559FeeEditPreparation;
  };
};
type RequestParity = Assert<
  Equal<WrenVaultErc20TransferSigningRequest, ExpectedWireRequest>
>;
type ResultParity = Assert<
  Equal<WrenVaultErc20TransferSigningResult, Erc20TransferSigningAuthorization>
>;

test("native ERC-20 bridge preserves the verifier contract with bigint-free fee proof", () => {
  const requestParity: RequestParity = true;
  const resultParity: ResultParity = true;
  assert.equal(requestParity, true);
  assert.equal(resultParity, true);
});
