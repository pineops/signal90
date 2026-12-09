import nextVitals from "eslint-config-next/core-web-vitals";
import nextTypescript from "eslint-config-next/typescript";

// eslint-config-next 16 ships flat configs, so they are spread in directly (no FlatCompat).
const eslintConfig = [
  { ignores: [".next/**", ".next-e2e/**", "node_modules/**", "coverage/**", "playwright-report/**", "test-results/**", ".local-preview/**", "next-env.d.ts"] },
  ...nextVitals,
  ...nextTypescript,
  {
    // Test helpers are not React components; the hook rules do not apply to them.
    files: ["tests/**/*.{ts,tsx}"],
    rules: { "react-hooks/immutability": "off", "react-hooks/refs": "off", "react-hooks/set-state-in-effect": "off", "react-hooks/purity": "off" },
  },
];

export default eslintConfig;
