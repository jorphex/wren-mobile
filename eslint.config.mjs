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
]);
