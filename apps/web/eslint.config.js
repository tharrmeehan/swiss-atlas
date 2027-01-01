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
    // These files walk typed arrays by row. The compiler types every read as possibly missing, and
    // checking each one would cost time in the frame loop without a case it could catch.
    files: [
      "src/domain/container.ts",
      "src/features/mobility/{data,engine,rendering}/**/*.ts",
      "src/features/mobility/playback.ts",
      "src/features/population/{data,engine,rendering}/**/*.ts",
      "src/features/population/{measures,model}.ts",
      "src/features/walking/{data,engine,rendering}/**/*.ts",
      "src/features/walking/model.ts",
      "src/features/roads/{data,engine,rendering}/**/*.ts",
      "src/features/roads/model.ts",
      "src/features/roads/ui/CarDetails.tsx",
      "src/features/scenarios/{engine,rendering}/**/*.ts",
      "src/features/impact/{engine,rendering}/**/*.ts",
      "src/features/buildings/{engine,rendering}/**/*.ts",
      "tests/{mobility,population,walking,roads,scenarios,impact,buildings}/**/*.ts",
      "tests/roads/ui.test.tsx",
    ],
    rules: { "@typescript-eslint/no-non-null-assertion": "off" },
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
