import { expect, it, vi } from 'vitest';
import { SettingsCompatibility } from './settings-compatibility.js';
import { EventStore } from './store.js';

it('keeps inherited settings methods callable, observable and overridable', async () => {
  const calls = {
    getVeritySettings: vi.fn().mockResolvedValue({ id: 'global' }),
    getVeritySettingsRaw: vi.fn().mockResolvedValue({ id: 'raw' }),
    updateVeritySettings: vi.fn().mockResolvedValue({ id: 'updated' }),
    updateTranscribeBackendMode: vi.fn().mockResolvedValue(undefined),
    getProjectSettings: vi.fn().mockResolvedValue({ project_id: 'p' }),
    getProjectSettingsRaw: vi.fn().mockResolvedValue({ project_id: 'raw' }),
    updateProjectSettings: vi.fn().mockResolvedValue(undefined),
    appendProjectMemory: vi.fn().mockResolvedValue(undefined),
  };
  const store = Object.assign(Object.create(EventStore.prototype) as EventStore, {
    veritySettings: {
      getVeritySettings: calls.getVeritySettings,
      getVeritySettingsRaw: calls.getVeritySettingsRaw,
      updateVeritySettings: calls.updateVeritySettings,
      updateTranscribeBackendMode: calls.updateTranscribeBackendMode,
    },
    projectSettings: {
      getProjectSettings: calls.getProjectSettings,
      getProjectSettingsRaw: calls.getProjectSettingsRaw,
      updateProjectSettings: calls.updateProjectSettings,
      appendProjectMemory: calls.appendProjectMemory,
    },
  });
  const spy = vi.spyOn(SettingsCompatibility.prototype, 'getVeritySettings');
  try {
    expect(await store.getVeritySettings()).toEqual({ id: 'global' });
    expect(spy).toHaveBeenCalledOnce();
    expect(await store.getVeritySettingsRaw()).toEqual({ id: 'raw' });
    await store.updateVeritySettings({});
    await store.updateTranscribeBackendMode('local');
    expect(await store.getProjectSettings('p')).toEqual({ project_id: 'p' });
    await store.getProjectSettingsRaw('p');
    await store.updateProjectSettings('p', {});
    await store.appendProjectMemory('p', 'memory');
    expect(calls.updateVeritySettings).toHaveBeenCalledWith({});
    expect(calls.updateTranscribeBackendMode).toHaveBeenCalledWith('local');
    expect(calls.getProjectSettingsRaw).toHaveBeenCalledWith('p');
    expect(calls.updateProjectSettings).toHaveBeenCalledWith('p', {});
    expect(calls.appendProjectMemory).toHaveBeenCalledWith('p', 'memory');
    class CustomStore extends EventStore {
      override async getVeritySettings() {
        return undefined;
      }
    }
    expect(
      await (Object.create(CustomStore.prototype) as CustomStore).getVeritySettings(),
    ).toBeUndefined();
    for (const name of Object.keys(calls)) {
      expect(Object.hasOwn(EventStore.prototype, name)).toBe(false);
      expect(
        Object.getOwnPropertyDescriptor(SettingsCompatibility.prototype, name)?.value,
      ).toBeTypeOf('function');
    }
  } finally {
    spy.mockRestore();
  }
});
