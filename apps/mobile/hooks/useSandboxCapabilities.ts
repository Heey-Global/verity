import type { VerityClient } from '@verity/mobile';
import { useEffect, useState } from 'react';

const FIRST_RETRY_MS = 2_000;
const MAX_RETRY_MS = 30_000;

export type SandboxCapabilities = {
  /** The server honours `forceRebuild` (see `healthSchema.imageRebuildSupported`). */
  rebuildSupported: boolean;
  interruptionSupported: boolean;
};

const UNKNOWN: SandboxCapabilities = { rebuildSupported: false, interruptionSupported: false };

/**
 * What the server can do with a sandbox. An answer is final while the screen is
 * open: it only changes when the server is redeployed. A failed request is not
 * an answer, so it is repeated until one arrives; treating it as "unsupported"
 * would hide the actions without a word until the screen is opened again.
 */
export function useSandboxCapabilities(client: VerityClient): SandboxCapabilities {
  const [capabilities, setCapabilities] = useState(UNKNOWN);
  useEffect(() => {
    let active = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const ask = async (retryMs: number): Promise<void> => {
      try {
        const health = await client.getHealth();
        if (active)
          setCapabilities({
            rebuildSupported: health.imageRebuildSupported === true,
            interruptionSupported: health.sandboxServiceInterruptionSupported === true,
          });
      } catch {
        if (active)
          timer = setTimeout(() => void ask(Math.min(retryMs * 2, MAX_RETRY_MS)), retryMs);
      }
    };
    setCapabilities(UNKNOWN);
    void ask(FIRST_RETRY_MS);
    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [client]);
  return capabilities;
}
