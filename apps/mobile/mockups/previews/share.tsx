import { Button, Group, Row } from '../../components/ui';
import { ignore, ShareSheet } from './parts';

/** Share before there is a link: the local address works, the internet one can be created. */
export default function Share() {
  return (
    <ShareSheet footer={<Button label="Create link" icon="link" onPress={ignore} fullWidth />}>
      <Group>
        <Row
          title="Available for"
          subtitle="Opens with a link and PIN"
          trailing="1 hour"
          navigates
          onPress={ignore}
        />
      </Group>
    </ShareSheet>
  );
}
