'use strict';

/**
 * ESLint flat config (ESLint 9). CommonJS project, Node 22, no TypeScript.
 * Rules are deliberately limited to correctness issues plus a few style
 * guardrails — not a full style debate.
 */

const js = require('@eslint/js');
const globals = require('globals');

module.exports = [
  {
    ignores: ['node_modules/**', 'coverage/**', 'dist/**'],
  },
  js.configs.recommended,
  {
    files: ['**/*.js'],
    languageOptions: {
      ecmaVersion: 2023,
      sourceType: 'commonjs',
      globals: {
        ...globals.node,
      },
    },
    rules: {
      // Correctness
      eqeqeq: ['error', 'smart'],
      'no-var': 'error',
      'prefer-const': ['error', { destructuring: 'all' }],
      'no-throw-literal': 'error',
      'no-return-await': 'error',
      'require-atomic-updates': 'error',
      'no-unused-vars': ['error', { argsIgnorePattern: '^_', caughtErrors: 'none' }],

      // Async pitfalls: a floating promise in a request handler hides errors
      'no-async-promise-executor': 'error',
      'no-promise-executor-return': 'error',

      // Style guardrails that catch real mistakes
      'no-console': ['warn', { allow: ['error'] }],
      'no-process-exit': 'off',
      curly: ['error', 'multi-line'],
    },
  },
  {
    // The healthcheck and any operator script may legitimately use console.
    files: ['docker/**/*.js'],
    rules: { 'no-console': 'off' },
  },
  {
    // Tests use `new Promise((resolve) => server.close(resolve))`-style
    // fixtures, where the implicit return value of the executor is harmless.
    files: ['test/**/*.js'],
    rules: { 'no-promise-executor-return': 'off', 'no-console': 'off' },
  },
];
