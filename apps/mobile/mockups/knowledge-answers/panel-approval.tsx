import { approvalLeading } from '../../components/approval/approvalLeading';
import { GmailSendPreview } from '../../components/session/GmailSendPreview';
import { ApprovalCard, ApprovalNote } from '../../components/ui';
import { Mine, Reply, VeritySheet } from '../assistant-handoff-results/parts';

const ignore = () => undefined;

/** A mail prepared after the turn read project knowledge: the card names the project. */
export default function PanelApprovalMockup() {
  return (
    <VeritySheet>
      <Mine text="Schick dem Team eine kurze Zusammenfassung davon." />
      <Reply text="Ich habe eine Mail vorbereitet. Sie geht erst raus, wenn du sie freigibst." />
      <ApprovalCard
        leading={approvalLeading('verity_gmail')}
        title="Send email to team@example.com?"
        subtitle="Subject: Neues Koppeln in Verity"
        actions={[
          { label: 'Deny', variant: 'secondary', onPress: ignore },
          { label: 'Send', variant: 'primary', onPress: ignore },
        ]}
      >
        <GmailSendPreview
          summary={{
            draftId: 'd1',
            to: ['team@example.com'],
            cc: [],
            bcc: [],
            subject: 'Neues Koppeln in Verity',
            body: 'Hallo zusammen,\n\nein erneut gekoppeltes Gerät ersetzt jetzt seinen alten Eintrag, sobald es benutzt wird.\n\nViele Grüße',
            from: null,
            replyTo: null,
            htmlBody: null,
            externalUrls: [],
            attachments: [],
          }}
        />
        <ApprovalNote>
          May contain project knowledge from verity, read in this conversation. Check what leaves
          the project before sending.
        </ApprovalNote>
      </ApprovalCard>
    </VeritySheet>
  );
}
