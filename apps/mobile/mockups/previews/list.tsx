import { PreviewListSheet } from '../../components/preview/PreviewRow';
import { ignore, ShopSession } from './parts';
import { SHOP, SHOP_API } from './sample';

/** Only when this session has more than one preview; a single one opens directly. */
export default function List() {
  return (
    <>
      <ShopSession />
      <PreviewListSheet
        items={[SHOP, SHOP_API]}
        onOpen={ignore}
        onShare={ignore}
        onAskAgent={ignore}
        onClose={ignore}
      />
    </>
  );
}
