// Keep React Native's platform resolver. Reanimated's Jest mock imports its
// own entry point, so both Reanimated and Worklets must resolve their JS
// implementations instead of starting the native runtime.
const rnResolver = require('@react-native/jest-preset/jest/resolver');

/** @type {import('jest-resolve').SyncResolver} */
module.exports = (request, options) => {
  if (
    options.basedir.includes('react-native-worklets') ||
    request.includes('react-native-worklets') ||
    (request === './initializers' && options.basedir.includes('react-native-reanimated'))
  ) {
    options = {
      ...options,
      extensions: options.extensions?.filter((ext) => !ext.includes('native')),
    };
  }
  return rnResolver(request, options);
};
