import { SettingsScaffold } from '../../components/settings/SettingsChrome';
import { HintBox } from '../../components/ui';

export default function Mockup() {
  return (
    <SettingsScaffold title="Approval devices" detail state={{ error: undefined, saving: false }}>
      <HintBox
        title="This device can’t sign approvals"
        message="A hardware-backed biometric key is unavailable. Use Verity on a supported iPhone or Android device."
      />
    </SettingsScaffold>
  );
}
