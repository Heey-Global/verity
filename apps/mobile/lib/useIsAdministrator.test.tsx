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
  const { result } = await renderHook(() => useIsAdministrator());
  await waitFor(() => expect(result.current).toBe(expected));
});

it('keeps the last answer while it asks again, so the header does not flicker', async () => {
  mockMyProfile.mockResolvedValue({ role: 'administrator' });
  const first = await renderHook(() => useIsAdministrator());
  await waitFor(() => expect(first.result.current).toBe(true));
  mockMyProfile.mockReturnValue(new Promise(() => undefined));
  const again = await renderHook(() => useIsAdministrator());
  expect(again.result.current).toBe(true);
});

it('asks nothing while disabled', async () => {
  mockMyProfile.mockClear();
  const { result } = await renderHook(() => useIsAdministrator(false));
  expect(result.current).toBeUndefined();
  expect(mockMyProfile).not.toHaveBeenCalled();
});
