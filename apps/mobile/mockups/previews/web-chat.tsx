import { ShopSession } from './parts';

/** In a browser the app opens in a new tab; the card is the same as on the phone. */
export default function WebChat() {
  return <ShopSession detail="Website · Opens in a new tab" />;
}
