import js from "@eslint/js";
import reactHooks from "eslint-plugin-react-hooks";
import reactRefresh from "eslint-plugin-react-refresh";
import globals from "globals";
import tseslint from "typescript-eslint";

export default tseslint.config(
  {
    ignores: ["**/dist/**", "**/coverage/**", "**/node_modules/**", ".local/**"],
  },
  js.configs.recommended,
  ...tseslint.configs.recommended,
  {
    files: ["apps/web/**/*.{ts,tsx}"],
    languageOptions: {
      ecmaVersion: 2022,
      globals: globals.browser,
    },
    plugins: {
      "react-hooks": reactHooks,
      "react-refresh": reactRefresh,
    },
    rules: {
      ...reactHooks.configs.recommended.rules,
      "react-refresh/only-export-components": ["warn", { allowConstantExport: true }],
    },
  },
  {
    files: ["apps/extension/**/*.ts"],
    languageOptions: {
      ecmaVersion: 2022,
      globals: {
        ...globals.browser,
        chrome: "readonly",
        __SAVEDUE_TARGET_ORIGIN__: "readonly",
      },
    },
  },
  {
    files: ["apps/api/**/*.ts", "apps/worker/**/*.ts", "packages/shared/**/*.ts"],
    languageOptions: {
      ecmaVersion: 2022,
      globals: globals.node,
    },
  },
  {
    files: ["apps/web/pwa/**/*.mjs"],
    languageOptions: {
      ecmaVersion: 2022,
      globals: globals.node,
    },
  },
  {
    files: ["apps/web/pwa/sw-template.js"],
    languageOptions: {
      ecmaVersion: 2022,
      globals: {
        ...globals.serviceworker,
        __SAVEDUE_BUILD_VERSION__: "readonly",
        __SAVEDUE_CACHE_PREFIX__: "readonly",
        __SAVEDUE_ALLOWED_PATHS__: "readonly",
        __SAVEDUE_NETWORK_FIRST_PATHS__: "readonly",
        __SAVEDUE_MAX_CACHE_ENTRIES__: "readonly",
        __SAVEDUE_MAX_ASSET_BYTES__: "readonly",
        __SAVEDUE_MAX_TOTAL_CACHE_BYTES__: "readonly",
        __SAVEDUE_OFFLINE_CSP__: "readonly",
      },
    },
  },
  {
    files: ["scripts/**/*.{js,mjs,ts}", "infra/**/*.{js,mjs,ts}", "*.{js,ts}"],
    languageOptions: {
      ecmaVersion: 2022,
      globals: globals.node,
    },
  },
  {
    rules: {
      "@typescript-eslint/no-explicit-any": "error",
      "@typescript-eslint/no-unused-vars": [
        "error",
        { argsIgnorePattern: "^_", varsIgnorePattern: "^_" },
      ],
      "no-empty": "error",
    },
  },
);
