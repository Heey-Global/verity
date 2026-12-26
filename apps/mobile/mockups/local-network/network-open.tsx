import { NetworkPage } from './parts';

/** The same page on a server whose host could not take the block. */
export default function LocalNetworkOpen() {
  return <NetworkPage enforced={false} />;
}
