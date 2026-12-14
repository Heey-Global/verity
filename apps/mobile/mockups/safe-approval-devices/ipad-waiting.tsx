import { Button, Sheet, Text } from '../../components/ui';
import { ignore } from '../secret-safe/parts';
import { ApprovalCard, Digits } from './parts';

/** iPad, not set up yet: "Allow once" asks the iPhone to confirm it. */
export default function IpadWaiting() {
  return (
    <ApprovalCard>
      <Sheet
        visible
        title="Confirm this iPad on your iPhone"
        onClose={ignore}
        footer={<Button label="Cancel" variant="secondary" fullWidth onPress={ignore} />}
      >
        <Text tone="muted">
          Open Verity on Holger's iPhone. Confirm only if it shows the same numbers.
        </Text>
        <Digits />
        <Text variant="footnote" tone="muted">
          Waiting for Holger's iPhone · valid for 5 minutes
        </Text>
      </Sheet>
    </ApprovalCard>
  );
}
