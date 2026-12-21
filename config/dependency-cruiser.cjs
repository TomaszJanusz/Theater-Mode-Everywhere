const runtime = { pathNot: '(?:\\.test\\.|/test-utils/|^scripts/|^tools/|^\\.storybook/)' };

module.exports = {
  forbidden: [
    {
      name: 'shared-ui-does-not-import-service-implementations', severity: 'error',
      from: { path: '^src/(?:ui|core|media-features|platform)/', ...runtime },
      to: { path: '^src/providers/[^/]+/' },
    },
    {
      name: 'providers-do-not-import-other-providers', severity: 'error',
      from: { path: '^src/providers/([^/]+)/', ...runtime },
      to: { path: '^src/providers/[^/]+/', pathNot: '^src/providers/$1/' },
    },
    {
      name: 'settings-ui-uses-public-settings-and-i18n', severity: 'error',
      from: { path: '^(?:popup|options)/', ...runtime },
      to: {
        path: '^src/',
        pathNot: '^src/(?:accentTheme|appearance-preferences|appearance-runtime|audio-settings|auto-theater-preferences|dialog|first-run-setup|i18n(?:-runtime)?|installed-version|language|message-catalog|themeHelper|update-notice|protocol/options-page|providers/(?:capabilities|registry|catalog|settings(?:-values)?)|media-features/provider-flags|ui/(?:shortcuts|shortcut-display|kbd-text|video-activator-settings|volume-boost-settings|theater-volume-settings|picture-align-settings|keep-controls-visible-settings)|platform/(?:domain-policy|pause-other-tabs-settings))\\.ts$',
      },
    },
    {
      name: 'no-runtime-cycles', severity: 'error',
      from: { path: '^src/', ...runtime }, to: { circular: true, viaOnly: { dependencyTypesNot: ['type-only'] } },
    },
    {
      name: 'production-does-not-import-test-tools', severity: 'error',
      from: { path: '^(?:src|popup|options)/', ...runtime },
      to: { path: '^(?:src/test-utils/|test/|tools/)|/node_modules/(?:playwright|esbuild)(?:/|$)' },
    },
  ],
  options: {
    tsConfig: { fileName: 'tsconfig.json' },
    doNotFollow: { path: 'node_modules' },
    exclude: { path: '\\.test\\.|\\.stories\\.' },
  },
};
