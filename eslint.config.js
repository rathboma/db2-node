import js from '@eslint/js'
import prettier from 'eslint-config-prettier'
import globals from 'globals'
import tseslint from 'typescript-eslint'
import local from './eslint/plugin.js'

const lines = (max) => ({ max, skipBlankLines: true, skipComments: true })

// File size rules from README.md#code-guidelines-and-file-sizes.
// Generated files (*.generated.ts) are exempt.
export default tseslint.config(
  { ignores: ['dist/', 'coverage/', 'node_modules/', 'test/lint-fixtures/', 'docs/api/'] },
  js.configs.recommended,
  ...tseslint.configs.recommended,
  {
    plugins: { local },
    languageOptions: { globals: globals.node },
    rules: {
      '@typescript-eslint/consistent-type-imports': 'error',
      '@typescript-eslint/no-unused-vars': ['error', { argsIgnorePattern: '^_' }],
    },
  },
  {
    files: ['src/**/*.ts'],
    ignores: ['src/**/*.generated.ts'],
    rules: {
      '@typescript-eslint/no-explicit-any': 'error',
      'local/layer-imports': 'error',
      'max-lines': ['error', lines(500)],
      'local/max-lines-soft': ['warn', lines(300)],
      'max-lines-per-function': ['error', lines(100)],
      'local/max-lines-per-function-soft': ['warn', lines(50)],
    },
  },
  {
    files: ['src/**/*.generated.ts'],
    rules: { 'local/layer-imports': 'error' },
  },
  {
    files: ['test/**/*.ts'],
    rules: {
      'max-lines': ['error', lines(800)],
      '@typescript-eslint/no-non-null-assertion': 'off',
    },
  },
  {
    files: ['**/*.cjs'],
    languageOptions: { sourceType: 'commonjs' },
    rules: { '@typescript-eslint/no-require-imports': 'off' },
  },
  prettier,
)
