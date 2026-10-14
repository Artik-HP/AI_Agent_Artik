import ts from "typescript-eslint";
export default ts.config(
  { ignores: ["node_modules/**", "dist/**", "release/**", "test-results/**"] },
  ...ts.configs.recommended,
  {
    files: ["*.cjs"],
    rules: { "@typescript-eslint/no-require-imports": "off" },
  },
);
