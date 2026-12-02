// Who sees "New project" on Home. A member's tap is refused by the server; an
// administrator who loses the button because their profile failed to load could
// not create projects at all, so every failure but a member's answer keeps it.
import { VerityApiError } from '@verity/mobile';
import { renderHook, waitFor } from '@testing-library/react-native';

const mockMyProfile = jest.fn();
jest.mock('./client', () => ({
  createVerityClient: () => ({ people: { myProfile: () => mockMyProfile() } }),
}));

jest.mock('./demoMode', () => ({ useDemoRevision: () => 0 }));
jest.mock('./serverSwitch', () => ({ useServerRevision: () => 0 }));

import { useIsAdministrator } from './useIsAdministrator';

it.each([
  ['an administrator', () => Promise.resolve({ role: 'administrator' }), true],
  ['an invited member', () => Promise.resolve({ role: 'member' }), false],
  ['a server without accounts', () => Promise.reject(new VerityApiError(401, 'no account')), true],
  ['an unreachable profile', () => Promise.reject(new Error('offline')), true],
])('reads %s', async (_case, answer, expected) => {
  mockMyProfile.mockImplementation(answer);
  const { result } = renderHook(() => useIsAdministrator());
  expect(result.current).toBeUndefined();
  await waitFor(() => expect(result.current).toBe(expected));
});

it('asks nothing while disabled', () => {
  mockMyProfile.mockClear();
  const { result } = renderHook(() => useIsAdministrator(false));
  expect(result.current).toBeUndefined();
  expect(mockMyProfile).not.toHaveBeenCalled();
});
