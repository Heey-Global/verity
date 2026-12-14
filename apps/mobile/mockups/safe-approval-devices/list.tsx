import { ApprovalsScreen, ipad, iphone } from './parts';

export default function List() {
  return (
    <ApprovalsScreen
      devices={[{ ...iphone, current: true }, ipad]}
      removable
      footnote="Lost a device? Remove it here. The last device cannot be removed."
    />
  );
}
