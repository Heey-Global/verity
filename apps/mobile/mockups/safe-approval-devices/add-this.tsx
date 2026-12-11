import { Button } from '../../components/ui';
import { ignore } from '../secret-safe/parts';
import { ApprovalsScreen, iphone } from './parts';

/** iPad, not set up yet: the same step as from a card, without waiting for one. */
export default function AddThis() {
  return (
    <ApprovalsScreen
      devices={[iphone]}
      removable={false}
      footnote="This iPad does not approve yet. You confirm it on Holger’s iPhone."
      footer={<Button label="Add this iPad" fullWidth onPress={ignore} />}
    />
  );
}
