import type { IconName } from '../Icon';
import { TileMark, type Leading, type TileMarkGlyph, type TileMarkTone } from '../ui';

/** Where a host stands with the project's network protection. */
export type FirewallVerdict =
  | 'requested'
  | 'allowed'
  | 'allowed_for_now'
  | 'allowed_not_active'
  | 'denied'
  | 'blocked'
  | 'removed'
  | 'expired'
  | 'unblocked';

const MARKS: Record<FirewallVerdict, { tone: TileMarkTone; glyph: TileMarkGlyph }> = {
  requested: { tone: 'action', glyph: '?' },
  allowed: { tone: 'success', glyph: 'check' },
  allowed_for_now: { tone: 'success', glyph: 'clock' },
  allowed_not_active: { tone: 'attention', glyph: 'clock' },
  denied: { tone: 'attention', glyph: 'x' },
  blocked: { tone: 'attention', glyph: 'slash' },
  removed: { tone: 'muted', glyph: 'minus' },
  expired: { tone: 'muted', glyph: 'clock' },
  unblocked: { tone: 'muted', glyph: 'unlock' },
};

/** The firewall's icon everywhere: the globe of the network host, with the
 * verdict as the tile's bottom mark. Every row, card and log entry about
 * network protection uses it, so the subject is recognizable at a glance. */
export const FIREWALL_ICON: IconName = 'globe';

/** An icon with a verdict as its bottom mark: the firewall's pattern, shared by
 *  every approval card (`approvalLeading`). */
export function verdictLeading(icon: IconName, verdict?: FirewallVerdict): Leading {
  if (!verdict) return { icon };
  const mark = MARKS[verdict];
  return { icon, marks: { bottom: <TileMark tone={mark.tone} glyph={mark.glyph} /> } };
}

export function firewallLeading(verdict?: FirewallVerdict): Leading {
  return verdictLeading(FIREWALL_ICON, verdict);
}
