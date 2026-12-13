import type { MockupSpec } from '../types';
import AddSecret from './add-secret';
import ChatHint from './chat-hint';
import Replaced from './replaced';
import Sent from './sent';
import SendSheet from './send-sheet';
import SendSheetMember from './send-sheet-member';

export const chatSecretPasteSpec: MockupSpec = {
  id: 'chat-secret-paste',
  title: 'Pasted secrets in the chat',
  screens: {
    'chat-hint': { title: 'Session', Component: ChatHint },
    'send-sheet': { title: 'Session', Component: SendSheet },
    'send-sheet-member': { title: 'Session', Component: SendSheetMember },
    'add-secret': { title: 'Session', Component: AddSecret },
    replaced: { title: 'Session', Component: Replaced },
    sent: { title: 'Session', Component: Sent },
  },
};
