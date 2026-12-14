import { SettingsScaffold } from '../../components/settings/SettingsChrome';
import { Button, HintBox } from '../../components/ui';
import { ignore } from '../secret-safe/parts';

export default function Mockup() {
  return (
    <SettingsScaffold title="Secret approval" detail state={{ error: undefined, saving: false }}>
      <HintBox
        title="Approve in the Verity app"
        message="GET events.example.com/v1/attendees needs a signature for ATTENDEE_API_KEY. Open this request on a registered device."
      >
        <Button label="Open in Verity" onPress={ignore} />
        <Button label="Deny request" variant="secondary" onPress={ignore} />
      </HintBox>
    </SettingsScaffold>
  );
}
