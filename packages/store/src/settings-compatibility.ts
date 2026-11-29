import { SessionAutomationCompatibility } from './session-automation-compatibility.js';
import type {
  VeritySettingsStore,
  VeritySettingsRecord,
  VeritySettingsPatch,
} from './verity-settings.js';
import type {
  ProjectSettingsStore,
  ProjectSettingsRecord,
  ProjectSettingsPatch,
} from './project-settings.js';

/** Legacy settings entry points remain regular, overridable prototype methods. */
export abstract class SettingsCompatibility extends SessionAutomationCompatibility {
  protected abstract readonly veritySettings: Pick<
    VeritySettingsStore,
    | 'getVeritySettings'
    | 'getVeritySettingsRaw'
    | 'updateVeritySettings'
    | 'updateTranscribeBackendMode'
  >;
  protected abstract readonly projectSettings: Pick<
    ProjectSettingsStore,
    'getProjectSettings' | 'getProjectSettingsRaw' | 'updateProjectSettings' | 'appendProjectMemory'
  >;

  async getVeritySettings(): Promise<VeritySettingsRecord | undefined> {
    return this.veritySettings.getVeritySettings();
  }

  /**
   * Read settings WITHOUT decrypting the secret columns — for public read paths
   * (GET /settings, first-run seeding) that only strip or `configured`-check
   * secrets. Works while the store is sealed; the returned record's secret
   * fields hold the STORED (possibly encrypted) form, so they must NOT be used
   * as plaintext.
   */
  async getVeritySettingsRaw(): Promise<VeritySettingsRecord | undefined> {
    return this.veritySettings.getVeritySettingsRaw();
  }

  async updateVeritySettings(patch: VeritySettingsPatch): Promise<VeritySettingsRecord> {
    return this.veritySettings.updateVeritySettings(patch);
  }

  async updateTranscribeBackendMode(mode: 'local' | 'external'): Promise<void> {
    return this.veritySettings.updateTranscribeBackendMode(mode);
  }

  async getProjectSettings(projectId: string): Promise<ProjectSettingsRecord | undefined> {
    return this.projectSettings.getProjectSettings(projectId);
  }

  async getProjectSettingsRaw(projectId: string): Promise<ProjectSettingsRecord | undefined> {
    return this.projectSettings.getProjectSettingsRaw(projectId);
  }

  async updateProjectSettings(
    projectId: string,
    patch: ProjectSettingsPatch,
  ): Promise<ProjectSettingsRecord | undefined> {
    return this.projectSettings.updateProjectSettings(projectId, patch);
  }

  async appendProjectMemory(
    projectId: string,
    text: string,
  ): Promise<ProjectSettingsRecord | undefined> {
    return this.projectSettings.appendProjectMemory(projectId, text);
  }
}
