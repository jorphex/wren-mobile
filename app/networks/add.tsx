import { useRouter } from "expo-router";
import { useSQLiteContext } from "expo-sqlite";
import { useEffect, useRef, useState } from "react";
import {
  Keyboard,
  Pressable,
  StyleSheet,
  Text,
  type TextInput,
  View,
} from "react-native";

import { verifyAndSaveCustomChain } from "../../src/application/chainRegistry";
import {
  MAX_CHAIN_NAME_LENGTH,
  MAX_NATIVE_CURRENCY_NAME_LENGTH,
  MAX_NATIVE_CURRENCY_SYMBOL_LENGTH,
  MAX_RPC_ENDPOINT_URL_LENGTH,
} from "../../src/domain/chain";
import { validateCustomChainForm } from "../../src/application/customChainForm";
import { RpcAdapterError } from "../../src/adapters/rpc/router";
import { nativeAuthorityCoordinator } from "../../src/application/nativeSecretAccounts";
import { WrenButton } from "../../src/components/WrenButton";
import { WrenInput } from "../../src/components/WrenInput";
import { WrenScreen } from "../../src/components/WrenScreen";
import {
  wrenColors,
  wrenRadii,
  wrenSpace,
  wrenTextStyles,
} from "../../src/design/wren";

export default function AddNetworkScreen() {
  const database = useSQLiteContext();
  const router = useRouter();
  const [chainNumber, setChainNumber] = useState("");
  const [name, setName] = useState("");
  const [currencyName, setCurrencyName] = useState("");
  const [symbol, setSymbol] = useState("");
  const [decimals, setDecimals] = useState("18");
  const [explorer, setExplorer] = useState("");
  const [rpcUrl, setRpcUrl] = useState("");
  const [testnet, setTestnet] = useState(false);
  const [verifying, setVerifying] = useState(false);
  const [message, setMessage] = useState<string>();
  const [fieldErrors, setFieldErrors] = useState<
    Readonly<Record<string, string | undefined>>
  >({});
  const mounted = useRef(true);
  const inFlight = useRef(false);
  const activeProbe = useRef<AbortController | undefined>(undefined);
  const chainNumberRef = useRef<TextInput>(null);
  const nameRef = useRef<TextInput>(null);
  const currencyNameRef = useRef<TextInput>(null);
  const symbolRef = useRef<TextInput>(null);
  const decimalsRef = useRef<TextInput>(null);
  const explorerRef = useRef<TextInput>(null);
  const rpcRef = useRef<TextInput>(null);

  useEffect(
    () => () => {
      mounted.current = false;
      activeProbe.current?.abort();
    },
    [],
  );

  const leaveAddNetwork = () => {
    if (router.canGoBack()) router.back();
    else router.replace("/networks");
  };

  const verifyAndSave = async () => {
    if (inFlight.current) return;
    inFlight.current = true;
    setVerifying(true);
    setMessage(undefined);
    setFieldErrors({});
    try {
      const validation = validateCustomChainForm({
        chainNumber,
        name,
        currencyName,
        symbol,
        decimals,
        explorer,
        rpcUrl,
        testnet,
      });
      if (!validation.ok) {
        if (validation.field === "form") setMessage(validation.message);
        else setFieldErrors({ [validation.field]: validation.message });
        const fieldRefs = {
          chainNumber: chainNumberRef,
          name: nameRef,
          currencyName: currencyNameRef,
          symbol: symbolRef,
          decimals: decimalsRef,
          explorer: explorerRef,
          rpcUrl: rpcRef,
        } as const;
        if (validation.field !== "form") {
          fieldRefs[validation.field].current?.focus();
        }
        return;
      }
      if (!mounted.current) return;
      const controller = new AbortController();
      activeProbe.current = controller;
      Keyboard.dismiss();
      await verifyAndSaveCustomChain(
        database,
        nativeAuthorityCoordinator,
        validation.chain,
        controller.signal,
      );
      if (mounted.current) leaveAddNetwork();
    } catch (error) {
      if (mounted.current) {
        setMessage(
          error instanceof RpcAdapterError && error.code === "unavailable"
            ? "The endpoint could not be reached or validated. Check it and try again."
            : "These details already exist, conflict with saved data, or report another chain.",
        );
      }
    } finally {
      inFlight.current = false;
      activeProbe.current = undefined;
      if (mounted.current) setVerifying(false);
    }
  };

  return (
    <WrenScreen
      backLabel="Networks"
      onBack={leaveAddNetwork}
      subtitle="Wren checks the endpoint’s chain ID before saving."
      title="Add network"
    >
      <View style={styles.form}>
        <View style={styles.section}>
          <Text accessibilityRole="header" style={styles.sectionLabel}>
            Network
          </Text>
          <WrenInput
            ref={chainNumberRef}
            editable={!verifying}
            {...(fieldErrors.chainNumber
              ? { error: fieldErrors.chainNumber }
              : {})}
            keyboardType="number-pad"
            label="Chain ID"
            maxLength={78}
            onChangeText={(value) => {
              setChainNumber(value);
              setFieldErrors({});
              setMessage(undefined);
            }}
            onSubmitEditing={() => nameRef.current?.focus()}
            placeholder="1"
            returnKeyType="next"
            value={chainNumber}
          />
          <WrenInput
            ref={nameRef}
            editable={!verifying}
            {...(fieldErrors.name ? { error: fieldErrors.name } : {})}
            label="Network name"
            maxLength={MAX_CHAIN_NAME_LENGTH * 4}
            onChangeText={(value) => {
              setName(value);
              setFieldErrors({});
              setMessage(undefined);
            }}
            onSubmitEditing={() => currencyNameRef.current?.focus()}
            placeholder="Network name"
            returnKeyType="next"
            value={name}
          />
        </View>

        <View style={styles.section}>
          <Text accessibilityRole="header" style={styles.sectionLabel}>
            Native currency
          </Text>
          <WrenInput
            ref={currencyNameRef}
            editable={!verifying}
            {...(fieldErrors.currencyName
              ? { error: fieldErrors.currencyName }
              : {})}
            label="Currency name"
            maxLength={MAX_NATIVE_CURRENCY_NAME_LENGTH * 4}
            onChangeText={(value) => {
              setCurrencyName(value);
              setFieldErrors({});
              setMessage(undefined);
            }}
            onSubmitEditing={() => symbolRef.current?.focus()}
            placeholder="Ether"
            returnKeyType="next"
            value={currencyName}
          />
          <WrenInput
            ref={symbolRef}
            autoCapitalize="characters"
            editable={!verifying}
            {...(fieldErrors.symbol ? { error: fieldErrors.symbol } : {})}
            label="Currency symbol"
            maxLength={MAX_NATIVE_CURRENCY_SYMBOL_LENGTH * 4}
            onChangeText={(value) => {
              setSymbol(value);
              setFieldErrors({});
              setMessage(undefined);
            }}
            onSubmitEditing={() => decimalsRef.current?.focus()}
            placeholder="ETH"
            returnKeyType="next"
            value={symbol}
          />
          <WrenInput
            ref={decimalsRef}
            editable={!verifying}
            {...(fieldErrors.decimals ? { error: fieldErrors.decimals } : {})}
            keyboardType="number-pad"
            label="Currency decimals"
            maxLength={3}
            onChangeText={(value) => {
              setDecimals(value);
              setFieldErrors({});
              setMessage(undefined);
            }}
            onSubmitEditing={() => explorerRef.current?.focus()}
            placeholder="18"
            returnKeyType="next"
            value={decimals}
          />
        </View>

        <View style={styles.section}>
          <Text accessibilityRole="header" style={styles.sectionLabel}>
            Endpoints
          </Text>
          <WrenInput
            ref={explorerRef}
            autoCapitalize="none"
            autoCorrect={false}
            editable={!verifying}
            {...(fieldErrors.explorer ? { error: fieldErrors.explorer } : {})}
            keyboardType="url"
            label="Block explorer · optional"
            maxLength={MAX_RPC_ENDPOINT_URL_LENGTH}
            onChangeText={(value) => {
              setExplorer(value);
              setFieldErrors({});
              setMessage(undefined);
            }}
            onSubmitEditing={() => rpcRef.current?.focus()}
            placeholder="https://…"
            returnKeyType="next"
            spellCheck={false}
            value={explorer}
          />
          <WrenInput
            ref={rpcRef}
            autoCapitalize="none"
            autoCorrect={false}
            editable={!verifying}
            {...(fieldErrors.rpcUrl ? { error: fieldErrors.rpcUrl } : {})}
            keyboardType="url"
            label="Custom HTTPS endpoint"
            maxLength={MAX_RPC_ENDPOINT_URL_LENGTH}
            onChangeText={(value) => {
              setRpcUrl(value);
              setFieldErrors({});
              setMessage(undefined);
            }}
            onSubmitEditing={() => void verifyAndSave()}
            placeholder="https://…"
            returnKeyType="done"
            spellCheck={false}
            value={rpcUrl}
          />
        </View>

        <Text style={styles.privacy}>
          Wren checks the reported chain ID; it does not vouch for the endpoint.
          The endpoint can see your IP and requests.
        </Text>

        <Pressable
          accessibilityLabel="Mark as testnet"
          accessibilityRole="checkbox"
          accessibilityState={{ checked: testnet, disabled: verifying }}
          disabled={verifying}
          onPress={() => {
            setTestnet((current) => !current);
            setMessage(undefined);
          }}
          style={({ pressed }) => [
            styles.checkRow,
            pressed && styles.pressed,
            verifying && styles.disabled,
          ]}
        >
          <View style={[styles.checkbox, testnet && styles.checkboxChecked]}>
            <Text style={styles.checkmark}>{testnet ? "✓" : ""}</Text>
          </View>
          <Text style={styles.checkLabel}>This is a testnet</Text>
        </Pressable>

        {message ? (
          <Text accessibilityRole="alert" style={styles.error}>
            {message}
          </Text>
        ) : null}
        <WrenButton
          busy={verifying}
          busyLabel="Verifying…"
          label="Verify and add network"
          onPress={() => void verifyAndSave()}
        />
      </View>
    </WrenScreen>
  );
}

const styles = StyleSheet.create({
  form: { gap: wrenSpace[6] },
  section: { gap: wrenSpace[4] },
  sectionLabel: {
    ...wrenTextStyles.small,
    color: wrenColors.textMuted,
  },
  privacy: { ...wrenTextStyles.small, color: wrenColors.warning },
  checkRow: {
    alignItems: "center",
    flexDirection: "row",
    minHeight: 48,
  },
  checkbox: {
    alignItems: "center",
    borderColor: wrenColors.borderStrong,
    borderRadius: wrenRadii.control,
    borderWidth: 1,
    height: 24,
    justifyContent: "center",
    marginRight: wrenSpace[3],
    width: 24,
  },
  checkboxChecked: {
    backgroundColor: wrenColors.gold,
    borderColor: wrenColors.gold,
  },
  checkmark: { color: wrenColors.textInverse, fontSize: 16 },
  checkLabel: { ...wrenTextStyles.body, flex: 1 },
  error: { ...wrenTextStyles.small, color: wrenColors.danger },
  pressed: { opacity: 0.68 },
  disabled: { opacity: 0.46 },
});
