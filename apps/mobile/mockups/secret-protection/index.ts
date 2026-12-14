import type { MockupSpec } from '../types';
import Browser from './browser';
import ProtectConfirm from './protect-confirm';
import ProtectionOff from './protection-off';
import ProtectionOn from './protection-on';
import UnprotectConfirm from './unprotect-confirm';

export const secretProtectionSpec: MockupSpec = {
  id: 'secret-protection',
  title: 'Secret protection',
  screens: {
    'protection-off': { title: 'Protection off', Component: ProtectionOff },
    'protection-on': { title: 'Protection on', Component: ProtectionOn },
    'protect-confirm': { title: 'Turn on', Component: ProtectConfirm },
    'unprotect-confirm': { title: 'Turn off', Component: UnprotectConfirm },
    browser: { title: 'In a browser', Component: Browser },
  },
};
