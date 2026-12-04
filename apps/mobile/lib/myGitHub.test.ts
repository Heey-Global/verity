// GitHub's return from a person's own sign-in carries a one-time code. Only the
// exact callback on verity.build may hand it to the server; a look-alike URL
// that passed would complete a sign-in someone else started.
jest.mock('expo-web-browser', () => ({ openAuthSessionAsync: jest.fn() }));

import { myGitHubCallback } from './myGitHub';

it('reads code and state from the callback', () => {
  expect(myGitHubCallback('https://verity.build/github/user/callback?code=c1&state=s1')).toEqual({
    code: 'c1',
    state: 's1',
  });
});

it.each([
  'https://verity.build.example/github/user/callback?code=c1&state=s1',
  'https://verity.build/github/app/callback?code=c1&state=s1',
  'https://verity.build/github/user/callback?code=c1',
  'https://verity.build/github/user/callback?state=s1',
  'not a url',
])('refuses %s', (value) => {
  expect(myGitHubCallback(value)).toBeUndefined();
});
