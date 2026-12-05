jest.mock('expo-router', () => require('../../__tests__/support/settingsHarness').expoRouterMock());
import type { VerityClient } from '@verity/mobile';
import { act, fireEvent, render, screen } from '@testing-library/react-native';

import { ProjectInquiryGrants } from './ProjectInquiryGrants';

async function renderGrants(canRevoke: boolean) {
  const client = {
    listProjects: jest.fn().mockResolvedValue([{ id: 'docs', owner: 'team', repo: 'docs' }]),
    listInquiryGrants: jest
      .fn()
      .mockResolvedValue([
        { targetProjectId: 'docs', enabled: true, createdAt: '2026-11-01T00:00:00.000Z' },
      ]),
    revokeInquiryGrant: jest.fn().mockResolvedValue(undefined),
  };
  await render(
    <ProjectInquiryGrants
      client={client as unknown as VerityClient}
      projectId="site"
      canRevoke={canRevoke}
    />,
  );
  return client;
}

it('lets a manager revoke an allowed project', async () => {
  const client = await renderGrants(true);
  const revoke = await screen.findByRole('button', { name: /Revoke questions to/ });
  await act(async () => await fireEvent.press(revoke));
  expect(client.revokeInquiryGrant).toHaveBeenCalledWith('site', 'docs');
});

it('shows anyone else which projects are allowed, without Revoke', async () => {
  // Revoking is `PUT /projects/:id/inquiry-grants`, which needs manage (ADR 0023 §1).
  await renderGrants(false);
  expect(await screen.findByText(/Always allowed since/)).toBeTruthy();
  expect(screen.queryByRole('button', { name: /Revoke/ })).toBeNull();
});
