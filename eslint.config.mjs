import expoConfig from "eslint-config-expo/flat.js";
import { defineConfig } from "eslint/config";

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
          patterns: [
            {
              group: ["**/domain/send", "./send"],
              importNames: ["assembleNativeSendReview"],
              message:
                "Build Send reviews through the repository-backed application service.",
            },
            {
              group: [
                "**/domain/nativeTransferPreflight",
                "./nativeTransferPreflight",
              ],
              importNames: [
                "prepareNativeTransferPreflight",
                "createNativeTransferPreflight",
              ],
              message:
                "Build transfer preflight through the repository-backed application service.",
            },
          ],
        },
      ],
    },
  },
]);
