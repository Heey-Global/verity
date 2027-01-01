import type { MockupSpec } from '../types';
import Api from './api';
import ChatCard from './chat-card';
import FirstOpen from './first-open';
import List from './list';
import Opened from './opened';
import Problem from './problem';
import Share from './share';
import ShareLink from './share-link';
import WebChat from './web-chat';

/** Previews open with one tap; Share is the only control of an opened one. */
export const previewsSpec: MockupSpec = {
  id: 'previews',
  title: 'Previews',
  screens: {
    'chat-card': { title: 'Shop', Component: ChatCard },
    'first-open': { title: 'Shop', Component: FirstOpen },
    opened: { title: 'Shop', Component: Opened },
    api: { title: 'Shop API', Component: Api },
    share: { title: 'Shop', Component: Share },
    'share-link': { title: 'Shop', Component: ShareLink },
    problem: { title: 'Shop', Component: Problem },
    'web-chat': { title: 'Shop', Component: WebChat },
    list: { title: 'Shop', Component: List },
  },
};
