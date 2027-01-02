import { PreviewViewer } from '../../components/preview/PreviewViewer';
import { ignore } from './parts';
import { sampleClient, samplePreviews, SHOP, shopServer } from './sample';

const client = sampleClient([
  {
    ...shopServer,
    approved: true,
    accessSwitches: false,
    instance: { ...shopServer.instance!, state: 'starting', url: null },
  },
]);
// The first answer says it is starting, the next one that it crashed.
let asked = 0;
client.listManagedDevServers = () =>
  Promise.resolve([
    {
      ...shopServer,
      approved: true,
      instance: {
        ...shopServer.instance!,
        url: null,
        state: asked++ === 0 ? 'starting' : 'crashed',
      },
    },
  ]);

/** Shown in place of the app when it does not start or stops answering. */
export default function Problem() {
  return (
    <PreviewViewer
      item={SHOP}
      client={client}
      sessionId="session"
      previews={samplePreviews()}
      onClose={ignore}
      onAskAgent={ignore}
      onAskHelp={ignore}
      onOpenSettings={ignore}
    />
  );
}
