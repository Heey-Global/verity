import { Button, Group, IconButton, Row } from '../../components/ui';
import { ignore, ShareSheet } from './parts';

/** Share with a live link: both addresses of the same preview. */
export default function ShareLink() {
  return (
    <ShareSheet
      footer={<Button label="Send link and PIN" icon="share" onPress={ignore} fullWidth />}
    >
      <Group>
        <Row
          title="k7m2p9.preview.example.com"
          subtitle="PIN 482 913"
          action={
            <IconButton icon="copy" accessibilityLabel="Copy link and PIN" onPress={ignore} />
          }
        />
        <Row
          title="Shared until 18:00"
          action={
            <Button
              label="Stop"
              accessibilityLabel="Stop sharing"
              variant="secondary"
              size="compact"
              onPress={ignore}
            />
          }
        />
      </Group>
    </ShareSheet>
  );
}
