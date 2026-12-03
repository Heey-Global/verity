jest.mock('expo-router', () => require('../../__tests__/support/settingsHarness').expoRouterMock());
import type { VerityClient } from '@verity/mobile';
import { act, fireEvent, render, screen } from '@testing-library/react-native';

import { ProjectInquiryGrants } from './ProjectInquiryGrants';

function renderGrants(canRevoke: boolean) {
  const client = {
    listProjects: jest.fn().mockResolvedValue([{ id: 'docs', owner: 'team', repo: 'docs' }]),
    listInquiryGrants: jest
      .fn()
      .mockResolvedValue([
        { targetProjectId: 'docs', enabled: true, createdAt: '2026-11-01T00:00:00.000Z' },
      ]),
    revokeInquiryGrant: jest.fn().mockResolvedValue(undefined),
  };
  render(
    <ProjectInquiryGrants
      client={client as unknown as VerityClient}
      projectId="site"
      canRevoke={canRevoke}
    />,
  );
  return client;
}

it('lets a manager revoke an allowed project', async () => {
  const client = renderGrants(true);
  const revoke = await screen.findByRole('button', { name: /Revoke questions to/ });
  await act(async () => fireEvent.press(revoke));
  expect(client.revokeInquiryGrant).toHaveBeenCalledWith('site', 'docs');
});

it('shows anyone else which projects are allowed, without Revoke', async () => {
  // Revoking is `PUT /projects/:id/inquiry-grants`, which needs manage (ADR 0023 §1).
  renderGrants(false);
  expect(await screen.findByText(/Always allowed since/)).toBeTruthy();
  expect(screen.queryByRole('button', { name: /Revoke/ })).toBeNull();
});
