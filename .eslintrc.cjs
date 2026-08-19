/**
 * Layer rules are lint-enforced, not documented and hoped for.
 *
 * PROJECT_GUIDE.md §6 defines which layer may import what. A rule nobody checks
 * is a suggestion, so every row of that table appears below as an override that
 * fails the build.
 */
module.exports = {
  root: true,
  env: { node: true, es2022: true },
  parser: '@typescript-eslint/parser',
  parserOptions: {
    ecmaVersion: 2022,
    sourceType: 'module',
    project: ['./tsconfig.json'],
  },
  plugins: ['@typescript-eslint', 'import'],
  extends: [
    'eslint:recommended',
    'plugin:@typescript-eslint/recommended',
    'plugin:@typescript-eslint/recommended-requiring-type-checking',
    'plugin:import/recommended',
    'plugin:import/typescript',
  ],
  settings: {
    'import/resolver': {
      typescript: { project: './tsconfig.json' },
      node: { extensions: ['.ts', '.js'] },
    },
  },
  ignorePatterns: ['dist/', 'node_modules/', 'coverage/', '*.cjs', '*.js'],
  rules: {
    '@typescript-eslint/no-explicit-any': 'error',
    '@typescript-eslint/no-non-null-assertion': 'error',
    '@typescript-eslint/explicit-module-boundary-types': 'off',
    '@typescript-eslint/no-unused-vars': [
      'error',
      { argsIgnorePattern: '^_', varsIgnorePattern: '^_' },
    ],
    '@typescript-eslint/consistent-type-imports': [
      'error',
      { prefer: 'type-imports', fixStyle: 'inline-type-imports' },
    ],
    '@typescript-eslint/require-await': 'error',
    '@typescript-eslint/no-floating-promises': 'error',
    '@typescript-eslint/no-misused-promises': 'error',
    'no-restricted-syntax': [
      'error',
      {
        // Invariant 1: money is an integer in minor units. A float literal in a
        // money context is how paise silently becomes rupees.
        selector: "CallExpression[callee.name='parseFloat']",
        message:
          'parseFloat on a monetary value is prohibited (PROJECT_GUIDE.md §5.1). Parse the decimal string on the point and keep integer maths.',
      },
    ],
    'import/no-default-export': 'error',
    // CommonJS interop noise: express, pino and jsonwebtoken all ship a default
    // export that also carries named members. The warning fires on correct code.
    'import/no-named-as-default': 'off',
    'import/no-named-as-default-member': 'off',
    'import/order': [
      'error',
      {
        groups: ['builtin', 'external', 'internal', 'parent', 'sibling', 'index'],
        'newlines-between': 'never',
      },
    ],
    eqeqeq: ['error', 'always', { null: 'ignore' }],
    'no-console': 'error',
  },
  overrides: [
    {
      // Application code must not reach into the frontend's source. The
      // contract tests may, and only they: `@frontend/*` resolves outside this
      // repository and is deliberately absent from the build config, so a
      // src/ file importing it would compile locally and fail in Docker.
      files: ['src/**/*.ts'],
      rules: {
        'no-restricted-imports': [
          'error',
          {
            patterns: [
              {
                group: ['@frontend/*'],
                message: '@frontend/* is for contract tests only; it is not in the build.',
              },
            ],
          },
        ],
      },
    },
    {
      // domain/ is pure. Zod and nothing else.
      files: ['src/domain/**/*.ts'],
      rules: {
        'no-restricted-imports': [
          'error',
          {
            patterns: [
              { group: ['@platform/*', '@modules/*', '@config/*', '@/*'], message: 'domain/ may import zod only (PROJECT_GUIDE.md §6).' },
              { group: ['express', '@prisma/client', 'ioredis'], message: 'domain/ is pure TypeScript — no framework, no persistence.' },
            ],
          },
        ],
      },
    },
    {
      // platform/ is cross-cutting and knows nothing about business modules.
      files: ['src/platform/**/*.ts'],
      rules: {
        'no-restricted-imports': [
          'error',
          {
            patterns: [
              { group: ['@modules/*'], message: 'platform/ must not import modules/ (PROJECT_GUIDE.md §6).' },
            ],
          },
        ],
      },
    },
    {
      // Services hold business rules and must not know they are behind HTTP,
      // nor reach past their own repository into the database.
      files: ['src/modules/**/*.service.ts'],
      rules: {
        'no-restricted-imports': [
          'error',
          {
            paths: [
              { name: 'express', message: 'Services must not import express — throw a typed error and let the controller respond (PROJECT_GUIDE.md §6).' },
              { name: '@prisma/client', message: 'Services reach the database through their own repository (PROJECT_GUIDE.md §6).' },
            ],
          },
        ],
      },
    },
    {
      files: ['src/modules/**/*.repository.ts'],
      rules: {
        'no-restricted-imports': [
          'error',
          {
            paths: [{ name: 'express', message: 'Repositories must not import express (PROJECT_GUIDE.md §6).' }],
          },
        ],
      },
    },
    {
      files: ['src/modules/**/*.controller.ts', 'src/modules/**/*.routes.ts'],
      rules: {
        'no-restricted-imports': [
          'error',
          {
            paths: [{ name: '@prisma/client', message: 'Controllers must not import prisma — call the service (PROJECT_GUIDE.md §6).' }],
          },
        ],
      },
    },
    {
      // A gateway adapter knows its provider, the platform and the domain.
      // It must never know about another gateway or another module.
      files: ['src/modules/payments/gateways/**/*.ts'],
      rules: {
        'no-restricted-imports': [
          'error',
          {
            patterns: [
              { group: ['@modules/catalogue/*', '@modules/cart/*', '@modules/checkout/*', '@modules/identity/*', '@modules/entitlements/*', '@modules/receipts/*'], message: 'Gateway adapters must not import other modules (PROJECT_GUIDE.md §6).' },
            ],
          },
        ],
      },
    },
    {
      files: ['tests/**/*.ts', 'prisma/**/*.ts', 'scripts/**/*.ts', 'vitest.config.ts'],
      rules: {
        '@typescript-eslint/no-unsafe-assignment': 'off',
        '@typescript-eslint/no-unsafe-member-access': 'off',
        '@typescript-eslint/no-unsafe-call': 'off',
        '@typescript-eslint/no-unsafe-return': 'off',
        // A test asserts on a value it created three lines earlier; a non-null
        // assertion there fails loudly at exactly the point a maintainer is
        // already looking.
        '@typescript-eslint/no-non-null-assertion': 'off',
        'no-console': 'off',
        'import/no-default-export': 'off',
      },
    },
  ],
};
