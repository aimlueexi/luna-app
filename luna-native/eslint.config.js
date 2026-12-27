// 代码规范机器化（2026-12-26 lint 棘轮批）：只开拦真 bug 的两条 hooks 规则。
// 风格类规则（命名/import 顺序）不启用：不拦 bug，只制造噪音。
const reactHooks = require('eslint-plugin-react-hooks');
const tsParser = require('@typescript-eslint/parser');

module.exports = [
  {
    files: ['App.tsx', 'src/**/*.ts', 'src/**/*.tsx', '__tests__/harness.tsx', '__tests__/ctx-fixture.ts', '__tests__/mock-fetch.ts'],
    languageOptions: {
      parser: tsParser,
      parserOptions: { ecmaFeatures: { jsx: true }, sourceType: 'module' },
    },
    plugins: { 'react-hooks': reactHooks },
    rules: {
      'react-hooks/rules-of-hooks': 'error',
      'react-hooks/exhaustive-deps': 'error',
    },
  },
];
