import { Button, HintBox, Sheet } from '../../components/ui';
import { ignore } from '../secret-safe/parts';
import { ApprovalCard } from './parts';

/** iPad: nobody confirmed within five minutes. */
export default function Expired() {
  return (
    <ApprovalCard>
      <Sheet
        visible
        title="Confirm this iPad on your iPhone"
        onClose={ignore}
        footer={<Button label="Cancel" variant="secondary" fullWidth onPress={ignore} />}
      >
        <HintBox
          title="The numbers expired"
          message="Nobody confirmed them on your iPhone within 5 minutes."
        >
          <Button label="Show new numbers" size="compact" onPress={ignore} />
        </HintBox>
      </Sheet>
    </ApprovalCard>
  );
}
