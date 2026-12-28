import js from "@eslint/js";
import reactHooks from "eslint-plugin-react-hooks";
import tseslint from "typescript-eslint";

export default tseslint.config(
  { ignores: ["dist", "playwright-report", "test-results", "eslint.config.js"] },
  js.configs.recommended,
  ...tseslint.configs.strictTypeChecked,
  reactHooks.configs.flat.recommended,
  {
    languageOptions: { parserOptions: { projectService: true } },
    rules: {
      "@typescript-eslint/restrict-template-expressions": ["error", { allowNumber: true }],
    },
  },
  {
    files: ["scripts/**/*.mjs"],
    ...tseslint.configs.disableTypeChecked,
    languageOptions: {
      parserOptions: { projectService: false },
      // Node globals, plus the browser globals used inside `page.evaluate`.
      globals: Object.fromEntries(
        [
          "console",
          "document",
          "fetch",
          "performance",
          "process",
          "requestAnimationFrame",
          "setTimeout",
          "URL",
          "window",
        ].map((name) => [name, "readonly"]),
      ),
    },
  },
);
