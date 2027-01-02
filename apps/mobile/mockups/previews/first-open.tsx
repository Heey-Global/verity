import { useEffect } from 'react';

import { DevServerApprovalHost } from '../../components/project/DevServerApprovalHost';
import {
  confirmAndApproveManagedServer,
  managedServerApproval,
  previewStartOptions,
} from '../../components/project/managedServerApproval';
import { ShopSession } from './parts';
import { sampleClient, shopServer } from './sample';

/** The first Open of an app: what happens in plain words, the command as small print. */
export default function FirstOpen() {
  useEffect(() => {
    const server = { ...shopServer, instance: null };
    void confirmAndApproveManagedServer(
      sampleClient([server]),
      'session',
      server,
      managedServerApproval(server),
      previewStartOptions(server),
    ).catch(() => undefined);
  }, []);
  return (
    <>
      <ShopSession />
      <DevServerApprovalHost preview />
    </>
  );
}
