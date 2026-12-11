import { ApprovalCard } from './parts';

/** Web browser: it cannot approve a protected secret, it points to the app. */
export default function Browser() {
  return <ApprovalCard browser />;
}
