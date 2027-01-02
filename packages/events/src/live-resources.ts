/** Only repeatable, bounded reads may be observed. Downloads, arbitrary URLs,
 * callback routes and streaming handlers must never be executed by a watcher. */
export function liveResourceInterval(path: string): number | undefined {
  if (path.length > 1000 || /[\\\r\n#]/u.test(path)) return undefined;
  if (!path.startsWith('/') || path.startsWith('//')) return undefined;
  const p = path.split('?')[0]!;
  if (
    /^\/(projects|sessions)\/[^/]+\/vulnerability-scan$/u.test(p) ||
    p === '/settings/vulnerability-scan'
  )
    return 3_000;
  if (p.split('/').some((part) => part === '.' || part === '..' || /%2e|%2f|%5c/iu.test(part)))
    return undefined;
  // The share manager announces every change to a project's public shares, so
  // re-reading them is only a fallback for an announcement that was missed.
  if (/^\/projects\/[^/]+\/public-shares$/u.test(p)) return 120_000;
  // Announced whenever an agent shows a preview; reading is the fallback.
  if (/^\/sessions\/[^/]+\/previews$/u.test(p)) return 30_000;
  if (/^\/projects(?:\/[^/]+(?:\/local-shares)?)?$/u.test(p)) return 15_000;
  if (
    /^\/sessions\/[^/]+\/(?:google-status|branches|code-review|links|collaboration|linked-message-approvals|dev-servers|managed-dev-servers(?:\/[^/]+\/logs)?|local-shares|public-static-entries|public-static-directories)$/u.test(
      p,
    )
  )
    return p.endsWith('/google-status') ? 15_000 : p.endsWith('/branches') ? 30_000 : 3_000;
  if (/^\/sessions\/[^/]+\/live-meetings(?:\/[^/]+\/(?:commands|insights|result))?$/u.test(p))
    return 2_000;
  if (/^\/server\/(?:updates|update-channel)$/u.test(p)) return 2_000;
  if (p === '/live-meetings/active') return 10_000;
  if (p === '/live-meetings/upcoming') return 30_000;
  if (/^\/settings\/agent-logins\/[^/]+$/u.test(p)) return 2_500;
  if (p === '/sessions' || p === '/provider-limits') return 30_000;
  if (/^\/sessions\/[^/]+\/activity$/u.test(p)) return 10_000;
  // Writes through the task store announce themselves; plan acceptance, session
  // ends and moves change tasks inside their own transactions and are only
  // seen by this sample.
  if (p === '/tasks') return 15_000;
  if (p === '/secret/status') return 15_000;
  if (p === '/onboarding/status') return 3_000;
  return undefined;
}
