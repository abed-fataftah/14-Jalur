import { defineConfig, globalIgnores } from "eslint/config";
import nextVitals from "eslint-config-next/core-web-vitals";
import nextTs from "eslint-config-next/typescript";

// Text a person can read or hear must come from messages/en.json (spec 0003, AC-17).
// jsx-no-literals catches text between tags. Its own attribute option would also
// flag every className, so the four attributes that carry words are checked here.
const WORD_ATTRIBUTES = "aria-label|alt|title|placeholder";

const eslintConfig = defineConfig([
  ...nextVitals,
  ...nextTs,
  {
    files: ["src/components/**/*.tsx", "src/app/**/*.tsx"],
    rules: {
      "react/jsx-no-literals": [
        "error",
        { noStrings: true, ignoreProps: true },
      ],
      "no-restricted-syntax": [
        "error",
        {
          selector: `JSXAttribute[name.name=/^(${WORD_ATTRIBUTES})$/] > Literal[value=/\\S/]`,
          message: "Words in this attribute come from messages/en.json.",
        },
        {
          selector: `JSXAttribute[name.name=/^(${WORD_ATTRIBUTES})$/] > JSXExpressionContainer > Literal[value=/\\S/]`,
          message: "Words in this attribute come from messages/en.json.",
        },
      ],
    },
  },
  // Override default ignores of eslint-config-next.
  globalIgnores([
    // Default ignores of eslint-config-next:
    ".next/**",
    "out/**",
    "build/**",
    "next-env.d.ts",
    // The approved design package is a record, never linted.
    "design-handoff/**",
  ]),
]);

export default eslintConfig;
