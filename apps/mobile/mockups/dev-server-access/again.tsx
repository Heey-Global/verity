import { HintBox } from '../../components/ui';
import { UnsignedStart } from './parts';
export default function Screen() {
  return (
    <UnsignedStart
      notice={
        <HintBox
          title="Restart needs a new answer"
          message="You allowed Shop Preview once at 10:42. That covered starts until 10:47."
        />
      }
    />
  );
}
