import { SettingsScaffold } from '../../components/settings/SettingsChrome';
import { Button, HintBox } from '../../components/ui';
import { ignore } from '../secret-safe/parts';

export default function Mockup() {
  return (
    <SettingsScaffold title="Approval devices" detail state={{ error: undefined, saving: false }}>
      <HintBox
        title="Register the first approval device"
        message="Set up this iPhone with Face ID. Verity notifies every device on this server when the first approval device is registered."
      >
        <Button label="Register with Face ID" onPress={ignore} />
      </HintBox>
    </SettingsScaffold>
  );
}
