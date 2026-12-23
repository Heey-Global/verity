// Jest config for the Expo app (apps/mobile) ONLY. The TS data-core in
// packages/mobile uses vitest and has its own CI job; the two runners are kept
// strictly separate — `roots` + `testMatch` below scope jest to this directory,
// and packages/mobile is never picked up here (nor is this file picked up by the
// root vitest run, which globs `packages/*/src/**/*.test.ts`).
//
// `jest-expo` is pinned exactly within the Expo SDK major (SDK 58 → jest-expo
// 58.x). An exact pin, not `~`: a newer patch can require a newer
// `@react-native/jest-preset` than the React Native release Expo selected, and
// lock-file maintenance then fails to resolve the root lockfile. `jest-expo`
// wires the babel-preset-expo transform, the RN/Expo module mocks, and the
// platform haste map. We only extend its `transformIgnorePatterns` so the RN / Expo /
// unistyles ESM packages under node_modules are transformed rather than left as
// untranspiled ESM (which Node's jest CJS runtime can't `require`).
const browserTests = [
  '<rootDir>/lib/flashListMeasureLayout.web.test.ts',
  '<rootDir>/lib/invertedWheel.test.ts',
];

/** @type {import('jest').Config} */
const native = {
  displayName: 'native',
  rootDir: __dirname,
  preset: 'jest-expo',
  // Pin jest's cache under .cache so CI can persist it across runs via
  // actions/cache (default is an OS tmpdir, wiped between runners). .cache/ is
  // gitignored.
  cacheDirectory: '<rootDir>/.cache/jest',
  // Scope discovery to this app dir so packages/mobile's vitest specs are invisible.
  roots: ['<rootDir>'],
  testMatch: ['<rootDir>/**/*.test.tsx', '<rootDir>/**/*.test.ts'],
  testPathIgnorePatterns: ['/node_modules/', ...browserTests],
  setupFilesAfterEnv: ['<rootDir>/jest.setup.ts'],
  // Resolve `@verity/mobile` to its BUILT output rather than the TS source. The
  // source uses NodeNext `.js`-extension ESM imports (`export … from './wire.js'`)
  // that jest's resolver can't map back to the `.ts` files; the compiled `dist/`
  // is plain resolvable JS. This mirrors CI: the `mobile-app` job runs
  // `npm run -w @verity/mobile build` before this test job, so `dist/` always
  // exists. Locally, run that build once first (it's a prerequisite of the test).
  moduleNameMapper: {
    '^@verity/mobile$': '<rootDir>/../../packages/mobile/dist/index.js',
  },
  // jest-expo's default resolver plus the react-native-worklets `.native` shim
  // reanimated needs under jest — see the comments in jest.resolver.js.
  resolver: '<rootDir>/jest.resolver.js',
  // react-native-svg reaches css-select 7 and its ESM dependencies through its CSS entry.
  transformIgnorePatterns: [
    'node_modules/(?!((jest-)?react-native|@react-native(-community)?|expo(nent)?|@expo(nent)?/.*|@expo-google-fonts/.*|react-navigation|@react-navigation/.*|@unimodules/.*|unimodules|sentry-expo|native-base|react-native-svg|(?:css-select|css-what|domutils|domhandler|domelementtype|dom-serializer|entities|nth-check|boolbase)/|react-native-unistyles|react-native-nitro-modules|react-native-edge-to-edge|@shopify/flash-list|react-native-safe-area-context|react-native-gesture-handler|react-native-reanimated|react-native-worklets|react-native-keyboard-controller|react-native-screens|react-native-uitextview|@noble/.*))',
  ],
};

// The RN 0.88 preset defines a Node window shim that conflicts with jsdom's
// non-configurable window. The two DOM-only suites use Expo's transform without
// the RN environment or native mocks.
/** @type {import('jest').Config} */
module.exports = {
  testTimeout: 15_000,
  projects: [
    native,
    {
      displayName: 'browser',
      rootDir: __dirname,
      testEnvironment: 'jsdom',
      testMatch: browserTests,
      cacheDirectory: '<rootDir>/.cache/jest/browser',
      transform: require('jest-expo/jest-preset').transform,
      transformIgnorePatterns: ['node_modules/(?!@shopify/flash-list/)'],
    },
  ],
};
