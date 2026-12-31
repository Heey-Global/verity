import {
  PREVIEW_CREATE_FAILURE_CODES,
  type PreviewCreateDiagnostic,
} from './preview-share-manager.js';

export interface MeetingStartDiagnostic {
  requestId?: string;
  meetingId: string;
  phase:
    PreviewCreateDiagnostic['phase'] | 'connector_connect' | 'connector_ready' | 'provider_setup';
  code: string;
  shareCreateSent: boolean;
  bindingPresent: boolean;
  botCreateAttempted: boolean;
  event: 'progress' | 'failed';
}
const UPLINK_SHARE_REFUSALS: Record<string, string> = {
  webhook_unsupported: 'The Uplink refused a webhook share for this server.',
  limit_reached: 'The Uplink share limit is reached. End another online meeting or preview first.',
  not_entitled: 'Online sharing is not included in the Uplink plan of this server.',
  unavailable: 'The Uplink cannot create a share right now.',
  invalid_request: 'The Uplink rejected the share request as invalid.',
};

/**
 * Names the Uplink step that failed before the bot was created. Phases and codes come from
 * the bounded diagnostic vocabulary, so the text never carries raw upstream errors.
 */
export function uplinkStartFailure(phase: MeetingStartDiagnostic['phase'], code: string) {
  const hint = 'Check Uplink / Online Sharing and retry.';
  // Only codes this server knows reach the message; anything else is reported as `unknown`.
  const shown = PREVIEW_CREATE_FAILURE_CODES.has(code) ? code : 'unknown';
  const step = `(Uplink step: ${phase}${code === 'pending' || code === 'ready' ? '' : ` · ${shown}`})`;
  const reason = ((): string => {
    switch (phase) {
      case 'ensure_sharing':
        return 'Could not enable online sharing on the Uplink.';
      case 'capability_check':
        return code === 'webhook_not_negotiated'
          ? 'The current Uplink connection has not confirmed webhook support. Reconnecting Uplink renegotiates it.'
          : 'Online sharing is not available on the Uplink connection.';
      case 'share_create':
        return code === 'pending'
          ? 'The Uplink share request did not complete: no answer or an unusable reply.'
          : (Object.hasOwn(UPLINK_SHARE_REFUSALS, shown) && UPLINK_SHARE_REFUSALS[shown]) ||
              'The Uplink refused the webhook share.';
      case 'connector_connect':
        return 'The webhook share was created, but its connector could not connect to the Uplink.';
      case 'share_ready':
        return 'Online sharing stopped while the webhook share was being created.';
      case 'connector_ready':
      case 'provider_setup':
        // The Uplink steps finished; the failure lies in local setup before the bot request.
        return 'The webhook share is ready, but preparing the meeting failed before Verity contacted the provider.';
      default: {
        const unhandled: never = phase;
        return `Online meeting start failed at ${String(unhandled)}.`;
      }
    }
  })();
  return `${reason} ${hint} ${step}`;
}
