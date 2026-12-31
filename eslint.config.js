// Flat ESLint config (ESLint 9 / 10). Three environment slices share a base
// JS+TS ruleset; React rules + browser globals only apply to the client app,
// shared code gets the web-standard globals both sides have, and the build,
// CLI, scripts, and tests get Node globals.

import js from "@eslint/js";
import tseslint from "typescript-eslint";
import react from "eslint-plugin-react";
import reactHooks from "eslint-plugin-react-hooks";
import reactRefresh from "eslint-plugin-react-refresh";
import prettier from "eslint-config-prettier";
import globals from "globals";

export default tseslint.config(
  {
    ignores: [
      "**/dist/**",
      "**/.wrangler/**",
      "**/.sources/**",
      "**/.cache/**",
      "**/node_modules/**",
      "app/local-docs/**",
      "release/**",
      "packages/vellum/src/shared/site-schema.json",
    ],
  },

  js.configs.recommended,
  ...tseslint.configs.recommended,

  {
    files: ["**/*.{ts,tsx}"],
    languageOptions: {
      parserOptions: {
        ecmaVersion: 2022,
        sourceType: "module",
        ecmaFeatures: { jsx: true },
      },
    },
    rules: {
      "@typescript-eslint/no-unused-vars": [
        "warn",
        {
          argsIgnorePattern: "^_",
          varsIgnorePattern: "^_",
          caughtErrorsIgnorePattern: "^_",
          ignoreRestSiblings: true,
        },
      ],
      "@typescript-eslint/no-explicit-any": "warn",
      "@typescript-eslint/triple-slash-reference": "off",
      "no-empty": ["warn", { allowEmptyCatch: true }],
    },
  },

  // Client app: browser globals + React rules.
  {
    files: ["packages/vellum/src/web/**/*.{ts,tsx}"],
    plugins: {
      react,
      "react-hooks": reactHooks,
      "react-refresh": reactRefresh,
    },
    languageOptions: {
      globals: { ...globals.browser },
    },
    settings: { react: { version: "18" } },
    rules: {
      ...react.configs.recommended.rules,
      ...reactHooks.configs.recommended.rules,
      "react-hooks/set-state-in-effect": "off",
      "react/react-in-jsx-scope": "off",
      "react/no-danger": "off",
      "react/prop-types": "off",
      "react/no-unescaped-entities": "off",
      "react-refresh/only-export-components": ["warn", { allowConstantExport: true }],
    },
  },

  // Shared: web standard globals (fetch, URL, etc), which the build has too.
  {
    files: ["packages/vellum/src/shared/**/*.{ts,tsx}"],
    languageOptions: {
      globals: { ...globals.worker },
    },
  },

  // Build, CLI, scripts, and tests: Node globals.
  {
    files: [
      "packages/vellum/src/index.ts",
      "packages/vellum/src/cli.ts",
      "packages/vellum/src/client-api.ts",
      "packages/vellum/src/build/**/*.{ts,tsx}",
      "packages/vellum/scripts/**/*.{ts,js}",
      "packages/vellum/test/**/*.{ts,tsx}",
      "scripts/**/*.{ts,js}",
    ],
    languageOptions: {
      globals: { ...globals.node },
    },
  },

  prettier,
);
