import js from '@eslint/js';
import tseslint from 'typescript-eslint';
import reactPlugin from 'eslint-plugin-react';
import reactHooks from 'eslint-plugin-react-hooks';
import reactRefresh from 'eslint-plugin-react-refresh';
import prettierConfig from 'eslint-config-prettier';
import globals from 'globals';
import { join } from 'node:path';
import { readFileSync } from 'node:fs';
import noSleepInTests from './tools/eslint/no-sleep-in-tests.mjs';
import noSelfNullish from './tools/eslint/no-self-nullish.mjs';
import requireEslintDisableReason from './tools/eslint/require-eslint-disable-reason.mjs';
import antiSlopPlugin from './tools/eslint/anti-slop.mjs';
import designTokensRule, {
  EXEMPT_FILES as designTokenExemptFiles,
} from './tools/eslint/design-tokens.mjs';

const SLEEP_MESSAGE = 'No sleeps in tests. Use controlled promises or mocked timers.';
const TEST_FILES = ['**/*.{test,spec}.{js,jsx,cjs,mjs,ts,tsx,cts,mts}'];

// The app draws every icon from packages/icons, so each one has a single
// meaning and the same line (packages/icons/README.md). The test-file block
// repeats these, since its own no-restricted-imports replaces this one.
const ICON_IMPORT_PATHS = ['lucide-react', 'react-icons'].map((name) => ({
  name,
  message: 'Import icons from @droidex/icons. Add a missing glyph to packages/icons.',
}));
const ICON_IMPORT_PATTERNS = [
  { group: ['react-icons/*'], message: 'Import icons from @droidex/icons.' },
];

// Committed per-file violation counts for the design-token rule; the rule
// reports only the excess over them, so lint fails the moment a count rises.
// npm run quality:design-tokens keeps the baseline itself honest.
const designTokenBaseline = JSON.parse(
  readFileSync(join(import.meta.dirname, 'tools/design-token-baseline.json'), 'utf8'),
);

const electronRestrictedSyntax = [
  {
    selector: "MemberExpression[property.name='enableDeviceEmulation']",
    message: 'Chromium device emulation crashed the Browser pane.',
  },
  {
    selector: "Literal[value='Emulation.setDeviceMetricsOverride']",
    message: 'Chromium device emulation crashed the Browser pane.',
  },
];

export default tseslint.config(
  {
    ignores: [
      'dist/',
      'sidecar/dist/',
      'packages/icons/dist/',
      'remote-web/dist/',
      'relay/.wrangler/',
      'electron/vendor/',
      'node_modules/',
      'sidecar/node_modules/',
      '.worktrees/',
      'src-tauri/',
      'benchmark-runs/',
      'benchmarks/',
      'public/',
      'reports/',
      'playwright-report/',
      'test-results/',
      'tools/**/*',
      '!tools/**/',
      ...TEST_FILES.map((pattern) => `!tools/${pattern}`),
      '**/*.png',
      'package-lock.json',
      'sidecar/package-lock.json',
    ],
  },

  js.configs.recommended,
  { files: ['remote-web/public/sw.js'], languageOptions: { globals: globals.serviceworker } },

  {
    files: [
      'src/**/*.{ts,tsx}',
      'sidecar/src/**/*.ts',
      'packages/icons/src/**/*.{ts,tsx}',
      'packages/protocol/src/**/*.ts',
      'packages/remote/src/**/*.ts',
      'remote-web/src/**/*.{ts,tsx}',
      'relay/src/**/*.ts',
    ],
    ignores: TEST_FILES,
    extends: [...tseslint.configs.strictTypeChecked, ...tseslint.configs.stylisticTypeChecked],
    plugins: {
      'local-policy': { rules: { 'no-self-nullish': noSelfNullish } },
      'comment-policy': { rules: { 'require-reason': requireEslintDisableReason } },
    },
    languageOptions: {
      parserOptions: {
        projectService: true,
        tsconfigRootDir: import.meta.dirname,
      },
      globals: {
        ...globals.browser,
      },
    },
    rules: {
      '@typescript-eslint/naming-convention': [
        'warn',
        {
          selector: 'variable',
          format: ['camelCase', 'PascalCase', 'UPPER_CASE'],
          leadingUnderscore: 'allow',
        },
        { selector: 'function', format: ['camelCase', 'PascalCase'] },
        { selector: 'typeLike', format: ['PascalCase'] },
        {
          selector: 'parameter',
          format: ['camelCase'],
          leadingUnderscore: 'allow',
        },
        { selector: 'objectLiteralProperty', format: null },
        { selector: 'enumMember', format: ['PascalCase', 'UPPER_CASE'] },
      ],
      complexity: ['warn', 15],
      'max-depth': ['warn', 4],
      'max-params': ['warn', 5],
      'no-nested-ternary': 'warn',
      'local-policy/no-self-nullish': 'error',
      'comment-policy/require-reason': 'error',
      'no-useless-catch': 'error',
      '@typescript-eslint/consistent-type-imports': ['warn', { prefer: 'type-imports' }],
    },
  },

  {
    files: ['src/**/*.tsx', 'packages/icons/src/**/*.tsx', 'remote-web/src/**/*.tsx'],
    plugins: {
      react: reactPlugin,
      'react-hooks': reactHooks,
      'react-refresh': reactRefresh,
    },
    settings: {
      react: { version: 'detect' },
    },
    rules: {
      ...reactPlugin.configs.flat.recommended.rules,
      ...reactPlugin.configs.flat['jsx-runtime'].rules,
      'react-hooks/rules-of-hooks': 'error',
      'react-hooks/exhaustive-deps': 'warn',
      'react-refresh/only-export-components': ['warn', { allowConstantExport: true }],
    },
  },

  {
    // Design-token ratchet: className values may only use design-system
    // tokens (docs/design-system/rules.md). The rule reports only the excess
    // over tools/design-token-baseline.json, so existing violations keep lint
    // green while any new one fails it. ModelIcon and GithubIcons carry SVG
    // art colours and stay exempt by config, not inline disables.
    files: ['src/**/*.tsx'],
    ignores: [...designTokenExemptFiles, ...TEST_FILES],
    plugins: {
      'design-policy': { rules: { 'design-tokens': designTokensRule } },
    },
    rules: {
      'design-policy/design-tokens': [
        'error',
        { baseline: designTokenBaseline, rootDir: import.meta.dirname },
      ],
    },
  },

  {
    files: ['src/**/*.{ts,tsx}'],
    rules: {
      'no-restricted-imports': [
        'error',
        { paths: ICON_IMPORT_PATHS, patterns: ICON_IMPORT_PATTERNS },
      ],
    },
  },

  {
    files: ['**/*.{test,spec}.{ts,tsx,cts,mts}', 'vite.config.ts', 'remote-web/vite.config.ts'],
    extends: [tseslint.configs.recommended],
    languageOptions: {
      globals: {
        ...globals.browser,
        ...globals.node,
      },
    },
  },

  {
    files: ['packages/icons/**/*.mjs'],
    languageOptions: { globals: globals.node },
  },

  {
    files: [
      'packages/protocol/src/**/*.ts',
      'src/lib/bridgeWireValidation.ts',
      'src/hooks/persistedUiPreferences.ts',
      'src/components/chatFeed.ts',
      'src/hooks/storeLookup.ts',
      'src/hooks/storeChildSession.ts',
      'src/hooks/storeSessionChildren.ts',
      'src/features/pull-requests/lib/prReviewState.ts',
      'src/features/providers/wireValidation.ts',
      'src/features/automations/wireValidation.ts',
      'src/features/projects/validation.ts',
      'src/features/canvas/wireChecks.ts',
      'src/features/canvas/annotationValidation.ts',
      'src/features/canvas/buildValidation.ts',
      'src/features/canvas/designSystemDocumentValidation.ts',
      'src/features/canvas/wireValidation.ts',
      'sidecar/src/sessionRuntimeRetirement.ts',
      'sidecar/src/values.ts',
      'sidecar/src/normalizeNotifications.ts',
      'sidecar/src/historySearchReader.ts',
      'sidecar/src/historySchema.ts',
    ],
    ignores: TEST_FILES,
    plugins: {
      'anti-slop': antiSlopPlugin,
    },
    rules: {
      complexity: ['error', 10],
      'max-depth': ['error', 3],
      'max-params': ['error', 4],
      'no-nested-ternary': 'error',
      'no-else-return': 'error',
      '@typescript-eslint/consistent-type-assertions': ['error', { assertionStyle: 'never' }],
      '@typescript-eslint/switch-exhaustiveness-check': [
        'error',
        { considerDefaultExhaustiveForUnions: false },
      ],
      '@typescript-eslint/dot-notation': ['error', { allowIndexSignaturePropertyAccess: true }],
      'anti-slop/no-chained-type-assertions': 'error',
      'anti-slop/no-conditional-empty-object-spread': 'error',
      'anti-slop/no-silent-empty-catch': 'error',
    },
  },

  {
    files: [
      'src/features/automations/**/*.{ts,tsx}',
      'sidecar/src/automations/**/*.ts',
      'sidecar/src/sessionAutomationDelivery.ts',
      'sidecar/src/SessionManager.scheduledDelivery.test.ts',
      'src/components/PromptInput.{tsx,test.ts}',
      'src/components/composer/**/*.{ts,tsx}',
      'src/lib/composePrompt.ts',
      'tests/integration/automations.spec.ts',
    ],
    rules: {
      '@typescript-eslint/consistent-type-assertions': ['error', { assertionStyle: 'never' }],
    },
  },

  {
    files: ['packages/icons/gallery/*.js'],
    languageOptions: { globals: globals.browser },
  },

  {
    files: ['electron/**/*.cjs'],
    languageOptions: {
      globals: { ...globals.node },
      sourceType: 'commonjs',
    },
    rules: {
      'no-restricted-syntax': ['error', ...electronRestrictedSyntax],
    },
  },

  {
    files: ['electron/nativeBrowserPreload.cjs', 'electron/browserElementInspection.cjs'],
    languageOptions: { globals: globals.browser },
  },

  {
    // Test budget; see "Verification and tests" in AGENTS.md.
    files: TEST_FILES,
    plugins: {
      'test-policy': { rules: { 'no-sleep': noSleepInTests } },
      'comment-policy': { rules: { 'require-reason': requireEslintDisableReason } },
    },
    languageOptions: { globals: { ...globals.browser, ...globals.node } },
    rules: {
      'max-lines': ['error', { max: 800, skipBlankLines: true, skipComments: true }],
      'test-policy/no-sleep': 'error',
      'comment-policy/require-reason': 'error',
      'no-useless-catch': 'error',
      'no-restricted-imports': [
        'error',
        {
          paths: [
            ...ICON_IMPORT_PATHS,
            ...['timers/promises', 'node:timers/promises'].map((name) => ({
              name,
              message: SLEEP_MESSAGE,
            })),
          ],
          patterns: ICON_IMPORT_PATTERNS,
        },
      ],
      'no-restricted-modules': ['error', { paths: ['timers/promises', 'node:timers/promises'] }],
    },
  },

  prettierConfig,
);
