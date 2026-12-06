const { withAppDelegate } = require('expo/config-plugins');

const launchCall =
  '    return super.application(application, didFinishLaunchingWithOptions: launchOptions)';
const activateInbox = '    VerityWatchInbox.shared.activate()';

module.exports = function withWatchInbox(config) {
  return withAppDelegate(config, (mod) => {
    const { language, contents } = mod.modResults;
    if (language !== 'swift' || contents.split(launchCall).length !== 2) {
      throw new Error('Expo AppDelegate launch changed; recheck WatchConnectivity activation');
    }
    if (!contents.includes('class AppDelegate: ExpoAppDelegate, ExpoReactNativeFactoryProvider')) {
      throw new Error('SDK 58 requires a clean iOS prebuild to install the Expo scene delegate');
    }
    if (!contents.includes(activateInbox)) {
      mod.modResults.contents = contents.replace(launchCall, `${activateInbox}\n${launchCall}`);
    }
    return mod;
  });
};
