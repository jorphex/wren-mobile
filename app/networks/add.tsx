import { useRouter } from "expo-router";
import { useEffect, useMemo, useRef, useState } from "react";
import {
  AppState,
  Keyboard,
  StyleSheet,
  type TextInput,
  View,
} from "react-native";

import { usePublicDatabase } from "../../src/components/PublicDatabaseProvider";
import { retireSigningProfile } from "../../src/adapters/nativeVault/signingProfiles";
import {
  createDeferredChainRegistryNotification,
  verifyAndSaveCustomChain,
} from "../../src/application/chainRegistry";
import {
  MAX_CHAIN_NAME_LENGTH,
  MAX_NATIVE_CURRENCY_NAME_LENGTH,
  MAX_NATIVE_CURRENCY_SYMBOL_LENGTH,
  MAX_RPC_ENDPOINT_URL_LENGTH,
} from "../../src/domain/chain";
import { validateCustomChainForm } from "../../src/application/customChainForm";
import { RpcAdapterError } from "../../src/adapters/rpc/router";
import { nativeAuthorityCoordinator } from "../../src/application/nativeSecretAccounts";
import { WrenActionShelf } from "../../src/components/WrenActionShelf";
import { WrenButton } from "../../src/components/WrenButton";
import { WrenCheckbox } from "../../src/components/WrenCheckbox";
import { WrenInput } from "../../src/components/WrenInput";
import { WrenFormSection } from "../../src/components/WrenLedger";
import { WrenNotice } from "../../src/components/WrenNotice";
import { WrenScreen } from "../../src/components/WrenScreen";
import { wrenMotion, wrenSpace } from "../../src/design/wren";

export default function AddNetworkScreen() {
  const database = usePublicDatabase();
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
  const registryNotification = useMemo(
    () => createDeferredChainRegistryNotification(),
    [],
  );

  useEffect(
    () => () => {
      mounted.current = false;
      activeProbe.current?.abort();
    },
    [],
  );
  useEffect(() => {
    const subscription = AppState.addEventListener("change", (nextState) => {
      if (nextState !== "active") activeProbe.current?.abort();
    });
    return () => subscription.remove();
  }, []);

  const leaveAddNetwork = () => {
    if (router.canGoBack()) router.back();
    else router.replace("/networks");
  };
  const publishRegistryAfterNavigation = () => {
    setTimeout(() => {
      requestIdleCallback(registryNotification.flush, {
        timeout: wrenMotion.slow,
      });
    }, wrenMotion.page);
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
        retireSigningProfile,
        controller.signal,
        undefined,
        registryNotification.defer,
      );
      publishRegistryAfterNavigation();
      if (mounted.current) {
        leaveAddNetwork();
      }
    } catch (error) {
      if (activeProbe.current?.signal.aborted) return;
      if (mounted.current) {
        setMessage(
          error instanceof RpcAdapterError && error.code === "unavailable"
            ? "Endpoint could not be reached or validated. Check it and try again."
            : "These details conflict with saved data or report a different chain.",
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
      actionShelf={
        <WrenActionShelf>
          <WrenButton
            busy={verifying}
            busyLabel="Verifying…"
            label="Verify and add network"
            onPress={() => void verifyAndSave()}
          />
        </WrenActionShelf>
      }
      backLabel="Networks"
      onBack={leaveAddNetwork}
      subtitle="Wren checks the endpoint’s chain ID before saving."
      title="Add network"
    >
      <View style={styles.form}>
        <WrenFormSection title="Network">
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
            valueRole="technical"
            value={chainNumber}
          />
          <WrenInput
            ref={nameRef}
            editable={!verifying}
            {...(fieldErrors.name ? { error: fieldErrors.name } : {})}
            label="Network name"
            maxLength={MAX_CHAIN_NAME_LENGTH}
            onChangeText={(value) => {
              setName(value);
              setFieldErrors({});
              setMessage(undefined);
            }}
            onSubmitEditing={() => currencyNameRef.current?.focus()}
            placeholder="Ethereum Mainnet"
            returnKeyType="next"
            value={name}
          />
        </WrenFormSection>

        <WrenFormSection title="Native currency">
          <WrenInput
            ref={currencyNameRef}
            editable={!verifying}
            {...(fieldErrors.currencyName
              ? { error: fieldErrors.currencyName }
              : {})}
            label="Currency name"
            maxLength={MAX_NATIVE_CURRENCY_NAME_LENGTH}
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
            maxLength={MAX_NATIVE_CURRENCY_SYMBOL_LENGTH}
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
            valueRole="technical"
            value={decimals}
          />
        </WrenFormSection>

        <WrenFormSection title="Endpoints">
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
            valueRole="technical"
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
            valueRole="technical"
            value={rpcUrl}
          />
        </WrenFormSection>

        <WrenNotice
          message="Wren checks only the chain ID. The provider can see your IP address and requests."
          title="RPC privacy"
          tone="warning"
        />

        <WrenCheckbox
          checked={testnet}
          description="Marks this network clearly throughout Wren."
          disabled={verifying}
          label="This is a testnet"
          onCheckedChange={(checked) => {
            setTestnet(checked);
            setMessage(undefined);
          }}
        />

        {message ? (
          <WrenNotice
            message={message}
            title="Network was not added"
            tone="danger"
          />
        ) : null}
      </View>
    </WrenScreen>
  );
}

const styles = StyleSheet.create({
  form: { gap: wrenSpace[4] },
});
