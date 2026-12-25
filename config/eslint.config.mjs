import eslint from '@eslint/js';
import tseslint from '@typescript-eslint/eslint-plugin';
import tsParser from '@typescript-eslint/parser';
import importPlugin from 'eslint-plugin-import-x';
import sonarjs from 'eslint-plugin-sonarjs';
import globals from 'globals';

import {
  maxSymbolNameLengthRule,
  symbolNameFiles,
  symbolNameIgnores,
} from './eslint-rules/max-symbol-name-length.mjs';

const productFiles = ['{src,popup,options,scripts,tools}/**/*.{js,mjs,cjs,ts,mts,cts}'];
const testFiles = ['**/*.test.{js,mjs,cjs,ts,mts,cts}', '.storybook/cases/*.cases.ts', '**/test-utils/**'];
const generatedFiles = ['**/*.generated.*', '**/generated/**', '**/*.d.{ts,mts,cts}'];

// ESLint bulk suppressions only cover errors. Keep editor guidance as warnings,
// but give the strict CLI the same budgets as suppressible, blocking errors.
const strict = process.argv.some((arg, index, args) =>
  arg === '--max-warnings=0' || (arg === '--max-warnings' && args[index + 1] === '0'));
const budgetLevel = strict ? 'error' : 'warn';
const htmlMessage = 'Use the safe DOM builder (src/localized-markup.ts: localizedMarkup) or textContent instead of HTML strings.';

// Playwright takes the promise as a pass without awaiting it, so such a wait is over at once. Syntax only: a named
// function that returns a promise passes unnoticed. In source text, `void` marks a poll that starts a read on purpose.
const asyncWait = 'CallExpression:matches([callee.property.name="waitForFunction"], [callee.property.value="waitForFunction"])';
const asyncWaits = [
  '> :function.arguments:first-child[async=true]',
  '> Literal.arguments:first-child[value=/^[\\s(]*async\\b/]',
  '> Literal.arguments:first-child[value=/\\.then\\(/]:not([value=/\\bvoid\\b/])',
  '> TemplateLiteral.arguments:first-child > TemplateElement:first-child[value.raw=/^[\\s(]*async\\b/]',
  '> TemplateLiteral.arguments:first-child:not(:has(TemplateElement[value.raw=/\\bvoid\\b/])) > TemplateElement[value.raw=/\\.then\\(/]',
].map(predicate => ({
  selector: `${asyncWait} ${predicate}`,
  message: 'waitForFunction does not await a promise: use waitForAsync (src/test-utils/wait-for-async.ts).',
}));

export default [
  {
    ignores: [
      '**/node_modules/**', 'dist/**', 'build/**', 'output/**', 'outputs/**',
      'coverage/**', 'playwright-report/**', 'test-results/**', 'blob-report/**',
      '.claude/**', '.web-ext-profile/**', '.playwright/**', '.pnpm-store/**',
      // AssemblyScript, compiled by scripts/echo-dsp.ts; its f32/v128 types and @inline are not TypeScript.
      'assembly/**',
      ...generatedFiles,
    ],
  },
  eslint.configs.recommended,
  {
    files: ['**/*.{js,mjs,cjs,ts,mts,cts}'],
    languageOptions: {
      globals: { ...globals.browser, ...globals.node, chrome: 'readonly' },
    },
    plugins: { import: importPlugin },
    rules: {
      'import/order': ['error', {
        'newlines-between': 'always',
        alphabetize: { order: 'asc', caseInsensitive: true },
      }],
    },
  },
  {
    files: ['**/*.{ts,mts,cts}'],
    languageOptions: {
      parser: tsParser,
      parserOptions: { project: false, sourceType: 'module' },
    },
    plugins: { '@typescript-eslint': tseslint },
    rules: {
      '@typescript-eslint/consistent-type-imports': 'error',
      '@typescript-eslint/no-unused-vars': ['error', { argsIgnorePattern: '^_', varsIgnorePattern: '^_' }],
      'no-undef': 'off',
      'no-unused-vars': 'off',
    },
  },
  {
    files: symbolNameFiles,
    ignores: symbolNameIgnores,
    plugins: { local: { rules: { 'max-symbol-name-length': maxSymbolNameLengthRule } } },
    rules: { 'local/max-symbol-name-length': ['error', { max: 24 }] },
  },
  {
    ...sonarjs.configs.recommended,
    files: productFiles,
    ignores: testFiles,
  },
  {
    files: productFiles,
    ignores: testFiles,
    rules: {
      'max-params': [budgetLevel, 4],
      'max-lines-per-function': [budgetLevel, {
        max: 120, skipBlankLines: true, skipComments: true, IIFEs: false,
      }],
      'max-lines': [budgetLevel, { max: 600, skipBlankLines: true, skipComments: true }],
      'no-restricted-syntax': ['error',
        ...asyncWaits,
        {
          selector: 'AssignmentExpression > MemberExpression.left[computed=false][property.name=/^(innerHTML|outerHTML|insertAdjacentHTML)$/]',
          message: htmlMessage,
        },
        {
          selector: 'AssignmentExpression > MemberExpression.left[computed=true][property.value=/^(innerHTML|outerHTML|insertAdjacentHTML)$/]',
          message: htmlMessage,
        },
        {
          selector: 'CallExpression > MemberExpression.callee[computed=false][property.name="insertAdjacentHTML"]',
          message: htmlMessage,
        },
        {
          selector: 'CallExpression > MemberExpression.callee[computed=true][property.value="insertAdjacentHTML"]',
          message: htmlMessage,
        },
      ],
      'no-restricted-imports': ['error', {
        patterns: [{
          group: ['playwright', 'playwright/*', 'esbuild', 'esbuild/*'],
          message: 'Keep browser automation and bundling in tests or dedicated tooling.',
        }],
      }],
    },
  },
  {
    files: testFiles,
    rules: {
      'max-lines': [budgetLevel, { max: 800, skipBlankLines: true, skipComments: true }],
      'no-restricted-syntax': ['error', ...asyncWaits],
    },
  },
];
