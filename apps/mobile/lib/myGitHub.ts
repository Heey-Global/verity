// A person's own GitHub account (ADR 0023 §3): pushes and pull requests of
// their turns use it, never another member's. GitHub returns to the website
// path below, which iOS hands to the app as a Universal Link.
import type { VerityClient } from '@verity/mobile';
import * as WebBrowser from 'expo-web-browser';

export const GITHUB_USER_CALLBACK_URL = 'https://verity.build/github/user/callback';

/** `code` and `state` of GitHub's return, or `undefined` for any other URL. */
export function myGitHubCallback(value: string): { code: string; state: string } | undefined {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return undefined;
  }
  const code = url.searchParams.get('code');
  const state = url.searchParams.get('state');
  if (
    url.origin !== 'https://verity.build' ||
    url.pathname !== '/github/user/callback' ||
    code === null ||
    code.length === 0 ||
    state === null ||
    state.length === 0
  )
    return undefined;
  return { code, state };
}

let connecting = false;

/** Whether `connectMyGitHub` is waiting for GitHub. iOS may then open the app
 *  at the callback route as well as hand the URL to the sign-in sheet; the
 *  route must leave the one-time code to the sheet, or the second use fails. */
export function isConnectingMyGitHub(): boolean {
  return connecting;
}

/**
 * Runs GitHub's sign-in for the signed-in person. Resolves with the connected
 * login, or `undefined` when the person closed the sheet.
 */
export async function connectMyGitHub(client: VerityClient): Promise<string | undefined> {
  connecting = true;
  try {
    const { authorizeUrl } = await client.people.authorizeMyGitHub();
    const result = await WebBrowser.openAuthSessionAsync(authorizeUrl, GITHUB_USER_CALLBACK_URL, {
      preferUniversalLinks: true,
    });
    if (result.type !== 'success') return undefined;
    const callback = myGitHubCallback(result.url);
    if (callback === undefined) throw new Error('GitHub returned an invalid sign-in response.');
    return (await client.people.completeMyGitHub(callback)).login;
  } finally {
    connecting = false;
  }
}
