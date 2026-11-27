import type {
  WrenVaultContractCallSigningRequest,
  WrenVaultEip1559FeeEditPreparation,
  WrenVaultErc20TransferSigningRequest,
} from "../../../modules/wren-vault";

import type { ContractCallSigningRequest } from "../../domain/contractCallExecution";
import type { Eip1559FeeEditPreparation } from "../../domain/eip1559FeeEdit";
import type { Erc20TransferSigningRequest } from "../../domain/erc20TransferExecution";
import { encodeOpStackFeeAmounts } from "../../domain/opStackFee";
import { encodeNativeBridgeSigner } from "./bridgeSigner";

export function encodeFeeEditForNative(
  value: Eip1559FeeEditPreparation,
): WrenVaultEip1559FeeEditPreparation {
  const transaction = (input: Eip1559FeeEditPreparation["original"]) => ({
    ...input,
    to: input.to ?? "",
    nonce: input.nonce.toString(),
    value: input.value.toString(),
    gasLimit: input.gasLimit.toString(),
    maxFeePerGas: input.maxFeePerGas.toString(),
    maxPriorityFeePerGas: input.maxPriorityFeePerGas.toString(),
  });
  return {
    ...value,
    original: transaction(value.original),
    edited: transaction(value.edited),
    fees: {
      ...value.fees,
      maxBaseFeePerGas: value.fees.maxBaseFeePerGas.toString(),
      maxPriorityFeePerGas: value.fees.maxPriorityFeePerGas.toString(),
      maxFeePerGas: value.fees.maxFeePerGas.toString(),
    },
  };
}

export function encodeContractCallRequestForNative(
  request: ContractCallSigningRequest,
): WrenVaultContractCallSigningRequest {
  const { feeEdit, ...reviewEvidence } = request.reviewEvidence;
  return {
    ...request,
    signer: encodeNativeBridgeSigner(request.signer),
    // Expo's recursive Any converter only accepts scalar values, arrays and objects.
    intent: {
      ...request.intent,
      call: { ...request.intent.call, to: request.intent.call.to ?? "" },
    },
    transaction: { ...request.transaction, to: request.transaction.to ?? "" },
    reviewEvidence: feeEdit
      ? { ...reviewEvidence, feeEdit: encodeFeeEditForNative(feeEdit) }
      : reviewEvidence,
  };
}

/** Projects domain bigint evidence into the decimal-only Expo native wire. */
export function encodeErc20TransferRequestForNative(
  request: Erc20TransferSigningRequest,
): WrenVaultErc20TransferSigningRequest {
  const { additionalFee, feeEdit, ...reviewEvidence } = request.reviewEvidence;
  return {
    ...request,
    signer: encodeNativeBridgeSigner(request.signer),
    reviewEvidence: {
      ...reviewEvidence,
      ...(additionalFee
        ? {
            additionalFee: {
              kind: additionalFee.kind,
              oracle: additionalFee.oracle,
              unsignedTransaction: additionalFee.unsignedTransaction,
              ...encodeOpStackFeeAmounts(additionalFee, (value) =>
                value.toString(),
              ),
            },
          }
        : {}),
      ...(feeEdit ? { feeEdit: encodeFeeEditForNative(feeEdit) } : {}),
    },
  };
}
