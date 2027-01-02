import { PreviewShareSheet } from '../../components/preview/PreviewShareSheet';
import { ignore, OpenedShop } from './parts';
import { sampleClient, samplePreviews, SHOP, shopLink } from './sample';

/** Share with a live link: both addresses of the same preview. */
export default function ShareLink() {
  return (
    <OpenedShop
      overlay={
        <PreviewShareSheet
          item={SHOP}
          client={sampleClient([])}
          sessionId="session"
          previews={samplePreviews([shopLink])}
          onClose={ignore}
          onAskHelp={ignore}
          onOpenSettings={ignore}
        />
      }
    />
  );
}
