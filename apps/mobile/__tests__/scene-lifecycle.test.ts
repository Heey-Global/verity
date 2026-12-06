import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import mobileConfig from '../app.config';
type AppDelegateMod = {
  modResults: { language: string; contents: string };
};

jest.mock('uuid', () => ({ v4: () => 'watch-inbox-test' }));

const plugin = require('../plugins/withWatchInbox.js') as (config: unknown) => {
  mods: { ios: { appDelegate: (config: unknown) => Promise<AppDelegateMod> } };
};
// Expo SDK 58 bare-minimum template, version 58.0.37.
const template = readFileSync(resolve(__dirname, './fixtures/Expo58AppDelegate.swift'), 'utf8');

async function generate(contents = template) {
  const config = plugin({ ...mobileConfig });
  const result = await config.mods.ios.appDelegate({
    ...config,
    modRequest: { nextMod: async (value: unknown) => value },
    modResults: { language: 'swift', contents },
  });
  return { swift: result.modResults.contents };
}

describe('iOS watch inbox launch', () => {
  it('registers the watch inbox in the actual app config', () => {
    expect(mobileConfig.plugins).toContain('./plugins/withWatchInbox');
  });

  // The silent failure: iOS launches Verity without a scene to deliver a watch
  // recording, React Native never starts, and nobody receives the file.
  it('activates the watch inbox at launch, outside the scene', async () => {
    const native = readFileSync(resolve(__dirname, '../native/VerityWatchInbox.swift'), 'utf8');
    const inbox = native.match(/final class (\w+): NSObject, WCSessionDelegate/)?.[1];
    expect(inbox).toBeDefined();
    expect(native).toContain('static let shared');
    const { swift } = await generate();
    const launch = swift.slice(
      swift.indexOf('didFinishLaunchingWithOptions launchOptions'),
      swift.indexOf('return super.application(application, didFinishLaunchingWithOptions'),
    );
    expect(launch).toContain(`${inbox}.shared.activate()`);
  });

  // A killed final attempt otherwise leaves the watch waiting until retention expires.
  it('finishes an interrupted exhausted watch transcription before retention cleanup', () => {
    const native = readFileSync(resolve(__dirname, '../native/VerityWatchInbox.swift'), 'utf8');
    const exhausted = native.slice(
      native.indexOf('} else if (entry.attempts ?? 0) >= Self.maxAttempts {'),
      native.indexOf('} else if entry.lastAttemptAt'),
    );
    expect(exhausted).toMatch(/if entry.state == \.received \{\s*finish\(/);
    expect(exhausted).toContain('.failure(NSError(');
    expect(exhausted.indexOf('finish(')).toBeLessThan(exhausted.indexOf('if expired'));
    const finish = native.slice(native.indexOf('private func finish('));
    expect(finish).toMatch(/case \.failure\(let error\):\s*entry.state = \.failed/);
    expect(finish).toContain('try save(entry)');
    expect(finish).toMatch(
      /if entry.state == \.transcribed \|\| \(entry.attempts \?\? 0\) >= Self.maxAttempts \{\s*self.reply\(reply\)/,
    );
  });

  // A terminal reply deletes the watch copy, so persistence must succeed first.
  it('persists a watch transcript before releasing either audio copy', () => {
    const native = readFileSync(resolve(__dirname, '../native/VerityWatchInbox.swift'), 'utf8');
    const finish = native.slice(
      native.indexOf('private func finish('),
      native.indexOf('private static func transcribeFile('),
    );
    const saved = finish.indexOf('try save(entry)');
    expect(saved).toBeGreaterThan(-1);
    expect(saved).toBeLessThan(finish.indexOf('removeItem(at: audioURL(id))'));
    expect(saved).toBeLessThan(finish.indexOf('self.reply(reply)'));
    expect(finish.slice(saved)).toMatch(/catch \{[^}]*return\s*\}/);
  });

  it('preserves the scene-based template and inserts activation only once', async () => {
    const { swift } = await generate();
    expect(swift.replace('    VerityWatchInbox.shared.activate()\n', '')).toBe(template);
    expect((await generate(swift)).swift).toBe(swift);
    await expect(
      generate(template.replace('return super.application', 'return startup')),
    ).rejects.toThrow('AppDelegate launch changed');
  });

  it('rejects incremental prebuild over the SDK 57 delegate', async () => {
    const previousDelegate = template.replace(', ExpoReactNativeFactoryProvider', '');
    await expect(generate(previousDelegate)).rejects.toThrow('clean iOS prebuild');
  });
});
