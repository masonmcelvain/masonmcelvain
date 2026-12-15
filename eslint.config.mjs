import js from "@eslint/js";
import typescriptEslint from "@typescript-eslint/eslint-plugin";
import typescriptParser from "@typescript-eslint/parser";
import astro from "eslint-plugin-astro";
import prettierConfig from "eslint-config-prettier";
import globals from "globals";

const config = [
   {
      ignores: [
         "**/node_modules/*",
         "dist/*",
         ".astro/*",
         ".cloudflare/*",
         ".husky/*",
         ".tmp/*",
         "**/pnpm-lock.yaml",
      ],
   },
   js.configs.recommended,
   {
      languageOptions: {
         globals: { ...globals.browser, ...globals.node },
      },
   },
   {
      files: ["**/*.ts", "**/*.mts"],
      languageOptions: {
         parser: typescriptParser,
         parserOptions: {},
      },
      plugins: {
         "@typescript-eslint": typescriptEslint,
      },
      rules: {
         ...typescriptEslint.configs.recommended.rules,
         // TypeScript handles undefined identifiers (and knows about types
         // like ImageMetadata that ESLint's no-undef doesn't).
         "no-undef": "off",
         "@typescript-eslint/no-unused-vars": [
            "warn",
            {
               argsIgnorePattern: "^_",
               caughtErrorsIgnorePattern: "^_",
               destructuredArrayIgnorePattern: "^_",
               ignoreRestSiblings: true,
               varsIgnorePattern: "^_",
            },
         ],
      },
   },
   ...astro.configs.recommended,
   {
      // Astro files are type-checked by `astro check`.
      files: ["**/*.astro"],
      rules: { "no-undef": "off" },
   },
   ...astro.configs["jsx-a11y-recommended"],
   {
      rules: {
         "arrow-parens": ["error", "always"],
         "arrow-spacing": [
            "error",
            {
               before: true,
               after: true,
            },
         ],
         "object-curly-spacing": ["error", "always"],
         quotes: [
            "error",
            "double",
            {
               avoidEscape: true,
            },
         ],
      },
   },
   // Prettier config should be last to override other formatting rules
   prettierConfig,
];

export default config;
