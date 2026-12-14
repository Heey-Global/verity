import type { MockupSpec } from '../types';
import Advanced from './advanced';
import Browser from './browser';
import List from './list';
import TurnOff from './turn-off';

export const safeAutoCanarySpec: MockupSpec = {
  id: 'safe-auto-canary',
  title: 'Automatic canary',
  screens: {
    list: { title: 'Secrets with the canary', Component: List },
    advanced: { title: 'Advanced: Canary', Component: Advanced },
    'turn-off': { title: 'Turn off the canary', Component: TurnOff },
    browser: { title: 'In a browser', Component: Browser },
  },
};
