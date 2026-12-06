import type { SQLiteDatabase } from "expo-sqlite";
import { formatUnits, Transaction } from "ethers";
import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { StyleSheet, Text, View } from "react-native";

import {
  createCurrentEip1559FeeEditPreparation,
  discardEip1559FeeEditSource,
  gweiToWei,
  weiToGwei,
  type Eip1559FeeEditReviewSource,
} from "../../application/eip1559FeeEditRuntime.native";
import type { Eip1559FeeEditPreparation } from "../../domain/eip1559FeeEdit";
import { wrenSpace, wrenTextStyles } from "../../design/wren";
import { WrenButton } from "../WrenButton";
import { WrenInput } from "../WrenInput";
import { WrenSheet } from "../WrenSheet";

export interface Eip1559FeeControl {
  readonly busy: boolean;
  readonly custom: Eip1559FeeEditPreparation | undefined;
  readonly failure: string | undefined;
  readonly consume: () => Eip1559FeeEditPreparation | undefined;
  readonly open: () => void;
  readonly reset: () => void;
  readonly sheet: ReactNode;
}

export function useEip1559FeeControl(
  database: SQLiteDatabase,
  prepare: (signal: AbortSignal) => Promise<Eip1559FeeEditReviewSource>,
): Eip1559FeeControl {
  const generation = useRef(0);
  const controller = useRef<AbortController | undefined>(undefined);
  const source = useRef<Eip1559FeeEditReviewSource | undefined>(undefined);
  const [busy, setBusy] = useState(false);
  const [visible, setVisible] = useState(false);
  const [maximum, setMaximum] = useState("");
  const [priority, setPriority] = useState("");
  const [error, setError] = useState<string>();
  const [custom, setCustom] = useState<Eip1559FeeEditPreparation>();
  const [gasLimit, setGasLimit] = useState<bigint>();
  const [nativeCurrencySymbol, setNativeCurrencySymbol] = useState<string>();
  const [hasAdditionalNetworkFees, setHasAdditionalNetworkFees] =
    useState(false);

  const retire = useCallback(
    (candidate: Eip1559FeeEditReviewSource | undefined) => {
      if (!candidate) return;
      void discardEip1559FeeEditSource(
        database,
        candidate.operation.operationId,
      ).catch(() => undefined);
    },
    [database],
  );

  const reset = useCallback(() => {
    generation.current += 1;
    controller.current?.abort();
    controller.current = undefined;
    const current = source.current;
    source.current = undefined;
    retire(current);
    setBusy(false);
    setVisible(false);
    setMaximum("");
    setPriority("");
    setError(undefined);
    setCustom(undefined);
    setGasLimit(undefined);
    setNativeCurrencySymbol(undefined);
    setHasAdditionalNetworkFees(false);
  }, [retire]);

  useEffect(() => reset, [reset]);

  const open = useCallback(() => {
    if (busy || visible) return;
    const request = ++generation.current;
    controller.current?.abort();
    const prior = source.current;
    source.current = undefined;
    retire(prior);
    setCustom(undefined);
    setError(undefined);
    setBusy(true);
    const abort = new AbortController();
    controller.current = abort;
    void prepare(abort.signal)
      .then((prepared) => {
        if (request !== generation.current || abort.signal.aborted) {
          retire(prepared);
          return;
        }
        source.current = prepared;
        const transaction = Transaction.from(
          prepared.operation.unsignedTransaction,
        );
        setGasLimit(transaction.gasLimit);
        setNativeCurrencySymbol(prepared.nativeCurrencySymbol);
        setHasAdditionalNetworkFees(prepared.hasAdditionalNetworkFees);
        setMaximum(weiToGwei(prepared.fees.maxFeePerGas));
        setPriority(weiToGwei(prepared.fees.maxPriorityFeePerGas));
        setVisible(true);
      })
      .catch(() => {
        if (request !== generation.current || abort.signal.aborted) return;
        setError("Current fees could not be checked.");
      })
      .finally(() => {
        if (request !== generation.current) return;
        controller.current = undefined;
        setBusy(false);
      });
  }, [busy, prepare, retire, visible]);

  const close = useCallback(() => {
    const current = source.current;
    source.current = undefined;
    retire(current);
    setVisible(false);
    setMaximum("");
    setPriority("");
    setError(undefined);
    setGasLimit(undefined);
    setNativeCurrencySymbol(undefined);
    setHasAdditionalNetworkFees(false);
  }, [retire]);

  const consume = useCallback(() => {
    const prepared = custom;
    if (!prepared) return undefined;
    generation.current += 1;
    controller.current?.abort();
    controller.current = undefined;
    source.current = undefined;
    setCustom(undefined);
    setVisible(false);
    setError(undefined);
    setGasLimit(undefined);
    setNativeCurrencySymbol(undefined);
    setHasAdditionalNetworkFees(false);
    return prepared;
  }, [custom]);

  const apply = useCallback(() => {
    const current = source.current;
    if (!current) return;
    let maxFeePerGas: bigint;
    let maxPriorityFeePerGas: bigint;
    try {
      maxFeePerGas = gweiToWei(maximum.trim());
      maxPriorityFeePerGas = gweiToWei(priority.trim());
      if (maxFeePerGas === 0n) throw new Error("fees");
      if (maxPriorityFeePerGas > maxFeePerGas) throw new Error("fees");
      if (
        maxFeePerGas === current.fees.maxFeePerGas &&
        maxPriorityFeePerGas === current.fees.maxPriorityFeePerGas
      ) {
        throw new Error("unchanged");
      }
    } catch {
      setError(
        "Priority fee can’t be higher than the maximum fee, and at least one value must change.",
      );
      return;
    }
    setBusy(true);
    void createCurrentEip1559FeeEditPreparation(
      database,
      current.operation.operationId,
      { maxFeePerGas, maxPriorityFeePerGas },
    )
      .then((prepared) => {
        if (
          source.current?.operation.operationId !==
          current.operation.operationId
        ) {
          retire(current);
          return;
        }
        setCustom(prepared);
        setVisible(false);
        setError(undefined);
      })
      .catch(() => {
        setError("Fees changed or expired. Check them again.");
      })
      .finally(() => setBusy(false));
  }, [database, maximum, priority, retire]);
  const maximumGasCost = (() => {
    if (gasLimit === undefined) return undefined;
    try {
      return formatUnits(gasLimit * gweiToWei(maximum.trim()), 18);
    } catch {
      return undefined;
    }
  })();

  return {
    busy,
    custom,
    failure: error,
    consume,
    open,
    reset,
    sheet: (
      <WrenSheet
        dismissDisabled={busy}
        onClose={close}
        title="Network fee"
        visible={visible}
      >
        <View style={styles.flow}>
          <Text style={styles.copy}>
            Set the most you’re willing to pay for gas. You’ll still review the
            transaction before signing.
          </Text>
          <WrenInput
            inputMode="decimal"
            keyboardType="decimal-pad"
            label="Maximum fee (gwei)"
            onChangeText={(value) => {
              setMaximum(value);
              setError(undefined);
            }}
            value={maximum}
            valueRole="technical"
          />
          {maximumGasCost && nativeCurrencySymbol ? (
            <Text style={styles.maximumCost}>
              Max gas cost: {maximumGasCost} {nativeCurrencySymbol}
              {hasAdditionalNetworkFees ? " + L1 network fees" : ""}
            </Text>
          ) : null}
          <WrenInput
            {...(error ? { error } : {})}
            inputMode="decimal"
            keyboardType="decimal-pad"
            label="Priority fee (gwei)"
            onChangeText={(value) => {
              setPriority(value);
              setError(undefined);
            }}
            value={priority}
            valueRole="technical"
          />
          <View style={styles.actions}>
            <WrenButton
              label="Use automatic"
              onPress={close}
              variant="secondary"
            />
            <WrenButton
              busy={busy}
              busyLabel="Checking…"
              label="Use these fees"
              onPress={apply}
            />
          </View>
        </View>
      </WrenSheet>
    ),
  };
}

const styles = StyleSheet.create({
  flow: { gap: wrenSpace[4] },
  copy: wrenTextStyles.body,
  maximumCost: wrenTextStyles.small,
  actions: { gap: wrenSpace[3] },
});
