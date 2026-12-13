import { SettingsScaffold } from '../../components/settings/SettingsChrome';
import { Button } from '../../components/ui';
import { ConnectionSection, ignore, ModelsSection } from './parts';

/** The administrator's shared provider: the same connection and model sections, plus access and usage. */
export default function Shared() {
  return (
    <SettingsScaffold
      title="Shared OpenCode"
      detail
      footer={<Button label="Stop sharing" variant="destructive" onPress={ignore} fullWidth />}
    >
      <ConnectionSection
        intro="One provider key for the members you choose. Verity keeps each member's work apart and counts their tokens. A member's own key takes precedence."
        name="Experiential Labs"
        baseUrl="https://api.experientiallabs.ai/v1"
        saved
        action
      />
      <ModelsSection intro="Members see only the models you enable. Models the provider adds later are enabled automatically." />
    </SettingsScaffold>
  );
}
