import { SettingsScaffold } from '../../components/settings/SettingsChrome';
import { Button, HintBox } from '../../components/ui';
import { ignore } from '../secret-safe/parts';

export default function Mockup() {
  return (
    <SettingsScaffold title="Secrets" detail state={{ error: undefined, saving: false }}>
      <HintBox
        title="Canary triggered in Shop"
        message="Secret use stopped after an attempt to use STRIPE_BACKUP_KEY."
      >
        <Button label="View incident" onPress={ignore} />
      </HintBox>
    </SettingsScaffold>
  );
}
