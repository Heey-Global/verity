import { ApprovalsScreen, iphone } from './parts';

/** One device: nothing to remove, and the reason to add a second one. */
export default function OnlyOne() {
  return (
    <ApprovalsScreen
      devices={[{ ...iphone, current: true }]}
      removable={false}
      footnote="Only this iPhone approves. Add your iPad too, so you can still approve if you lose the iPhone. To add it, tap “Allow once” on a request there."
    />
  );
}
