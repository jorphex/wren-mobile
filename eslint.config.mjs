import expoConfig from "eslint-config-expo/flat.js";
import { defineConfig } from "eslint/config";

const RESTRICTED_DOMAIN_PATTERNS = [
  {
    group: ["**/domain/send", "./send"],
    importNames: ["assembleNativeSendReview"],
    message:
      "Build Send reviews through the repository-backed application service.",
  },
  {
    group: ["**/domain/nativeTransferPreflight", "./nativeTransferPreflight"],
    importNames: [
      "prepareNativeTransferPreflight",
      "createNativeTransferPreflight",
    ],
    message:
      "Build transfer preflight through the repository-backed application service.",
  },
];

const RESTRICTED_SAFE_AREA_PATHS = [
  {
    name: "react-native",
    importNames: ["SafeAreaView"],
    message:
      "Use WrenScreen or synchronous useSafeAreaInsets() instead of SafeAreaView to avoid Android screen-push top-jump flicker.",
  },
  {
    name: "react-native-safe-area-context",
    importNames: ["SafeAreaView"],
    message:
      "Use WrenScreen or synchronous useSafeAreaInsets() instead of SafeAreaView to avoid Android screen-push top-jump flicker.",
  },
  {
    name: "react-native-svg",
    importNames: ["SvgCss", "SvgCssUri", "SvgWithCss", "SvgWithCssUri"],
    message:
      "Do not use react-native-svg CSS parsers (pulls css-select/domutils/css-what into runtime); use SVG primitives or static local SvgXml.",
  },
];

const PURE_LAYER_FORBIDDEN_PATTERNS = [
  {
    group: [
      "react",
      "react-native",
      "react-native-*",
      "expo",
      "expo-*",
      "@reown/*",
      "@walletconnect/*",
      "../adapters/*",
      "../adapters/**",
      "../application/*",
      "../application/**",
      "../components/*",
      "../components/**",
      "../design/*",
      "../design/**",
      "../../app/*",
      "../../app/**",
    ],
    message:
      "Domain and port layers must stay platform- and SDK-free (no React Native, Expo, WalletConnect, adapter, application, or UI imports).",
  },
];

export default defineConfig([
  {
    ignores: [
      "android/**",
      "ios/**",
      "dist/**",
      "modules/**/build/**",
      "artifacts/**",
    ],
  },
  ...expoConfig,
  {
    rules: {
      "no-console": "error",
    },
  },
  {
    files: ["app/**/*.{ts,tsx}", "src/**/*.{ts,tsx}"],
    ignores: [
      "src/application/nativeTransferPreflight.ts",
      "src/domain/send.test.ts",
      "src/domain/nativeTransferPreflight.test.ts",
    ],
    rules: {
      "no-restricted-imports": [
        "error",
        {
          paths: RESTRICTED_SAFE_AREA_PATHS,
          patterns: RESTRICTED_DOMAIN_PATTERNS,
        },
      ],
    },
  },
  {
    files: [
      "src/application/nativeTransferPreflight.ts",
      "src/domain/send.test.ts",
      "src/domain/nativeTransferPreflight.test.ts",
    ],
    rules: {
      "no-restricted-imports": [
        "error",
        {
          paths: RESTRICTED_SAFE_AREA_PATHS,
        },
      ],
    },
  },
  {
    files: ["src/components/WrenSheet.tsx"],
    rules: {
      "no-restricted-imports": [
        "error",
        {
          patterns: RESTRICTED_DOMAIN_PATTERNS,
        },
      ],
    },
  },
  {
    files: ["src/domain/**/*.{ts,tsx}"],
    ignores: ["src/domain/**/*.test.{ts,tsx}"],
    rules: {
      "no-restricted-imports": [
        "error",
        {
          paths: RESTRICTED_SAFE_AREA_PATHS,
          patterns: [
            ...RESTRICTED_DOMAIN_PATTERNS,
            ...PURE_LAYER_FORBIDDEN_PATTERNS,
          ],
        },
      ],
    },
  },
  {
    files: ["src/ports/**/*.{ts,tsx}"],
    rules: {
      "no-restricted-imports": [
        "error",
        {
          paths: RESTRICTED_SAFE_AREA_PATHS,
          patterns: [
            ...RESTRICTED_DOMAIN_PATTERNS,
            ...PURE_LAYER_FORBIDDEN_PATTERNS,
            {
              group: ["../../modules/*", "../../modules/**"],
              message: "Port interfaces must not import native modules.",
            },
          ],
        },
      ],
    },
  },
]);
