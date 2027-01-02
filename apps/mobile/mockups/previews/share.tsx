import { PreviewShareSheet } from '../../components/preview/PreviewShareSheet';
import { ignore, OpenedShop } from './parts';
import { sampleClient, samplePreviews, SHOP } from './sample';

/** Share before there is a link: the local address works, the internet one can be created. */
export default function Share() {
  return (
    <OpenedShop
      overlay={
        <PreviewShareSheet
          item={SHOP}
          client={sampleClient([])}
          sessionId="session"
          previews={samplePreviews()}
          onClose={ignore}
          onAskHelp={ignore}
          onOpenSettings={ignore}
        />
      }
    />
  );
}
