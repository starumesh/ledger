import js from '@eslint/js'
import hooks from 'eslint-plugin-react-hooks'
import tseslint from 'typescript-eslint'

/** Finds likely mistakes only. Formatting is left alone. */
export default tseslint.config(
  { ignores: ['dist', 'node_modules', 'supabase/functions', 'mobile/node_modules', 'mobile/android', 'mobile/www'] },
  js.configs.recommended,
  { files: ['scripts/**'], languageOptions: { globals: { process: 'readonly', fetch: 'readonly', console: 'readonly' } } },
  ...tseslint.configs.recommended,
  {
    rules: {
      // Rows arrive from the database without types, and the row mappers in src/services give them one.
      '@typescript-eslint/no-explicit-any': 'off',
      '@typescript-eslint/no-unused-vars': ['error', { argsIgnorePattern: '^_', varsIgnorePattern: '^_' }],
    },
  },
  {
    files: ['src/**/*.{ts,tsx}'],
    languageOptions: { parserOptions: { projectService: true, tsconfigRootDir: import.meta.dirname } },
    plugins: { 'react-hooks': hooks },
    rules: {
      'react-hooks/rules-of-hooks': 'error',
      // A warning, because some effects leave a value out on purpose, such as one that would make them load twice.
      'react-hooks/exhaustive-deps': 'warn',
      '@typescript-eslint/no-floating-promises': 'error',
      '@typescript-eslint/no-misused-promises': ['error', { checksVoidReturn: { attributes: false } }],
    },
  },
)
