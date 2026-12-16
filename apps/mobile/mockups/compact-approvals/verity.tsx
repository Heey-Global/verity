import { Chat, builtin } from './parts';
export default function Screen() {
  return <Chat mode="pending" credentials={builtin} />;
}
