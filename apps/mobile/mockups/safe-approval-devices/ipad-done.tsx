import { Button, Sheet, SuccessHero } from '../../components/ui';
import { ignore } from '../secret-safe/parts';
import { ApprovalCard } from './parts';

/** iPad, after the iPhone confirmed: set up, and the waiting approval went through. */
export default function IpadDone() {
  return (
    <ApprovalCard decided>
      <Sheet
        visible
        title="Secret approvals"
        onClose={ignore}
        footer={<Button label="Done" variant="secondary" fullWidth onPress={ignore} />}
      >
        <SuccessHero title="This iPad approves secrets" lead="ATTENDEE_API_KEY was allowed once." />
      </Sheet>
    </ApprovalCard>
  );
}
