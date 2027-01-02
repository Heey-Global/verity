jest.mock('../lib/approvalDevices', () => ({}));
jest.mock('../lib/client', () => ({ createVerityClient: jest.fn(() => null) }));
import { act, fireEvent, render, screen } from '@testing-library/react-native';
import {
  subscribeDevServerApprovals,
  currentDevServerApproval,
  submitDevServerApproval,
} from '../lib/devServerApprovals';
import { createElement } from 'react';
import { DevServerApprovalHost } from '../components/project/DevServerApprovalHost';
import { Alert } from 'react-native';
import type { ManagedDevServer } from '@verity/mobile';
import {
  confirmAndApproveManagedServer,
  managedServerSources,
  managedServerApproval,
  managedServerSecretDescription,
} from '../components/project/managedServerApproval';

/** What a caller outside a preview asks; only the wording differs. */
const networkApproval = (name: string) => ({
  title: `Start ${name}?`,
  action: 'Allow',
  warning: 'Visible on your local network.',
});

const server = (): ManagedDevServer => ({
  id: 'server',
  name: 'API',
  command: 'node server.mjs',
  workdir: '.',
  approved: false,
  secretBindings: [{ secretAlias: 'ATTENDEE_API_KEY', env: 'API_KEY' }],
  providerSnapshot: { provider: 'doppler', project: 'demo', config: 'staging' },
  instance: null,
  elsewhere: [],
});

it('keeps the displayed command, aliases and provider unchanged while either dialog is open', () => {
  const current = server();
  const seen = managedServerApproval(current);
  const description = managedServerSecretDescription(seen);
  current.command = 'node changed.mjs';
  current.secretBindings[0]!.env = 'OTHER';
  current.providerSnapshot!.config = 'production';
  expect(seen).toEqual({
    command: 'node server.mjs',
    workdir: '.',
    secretBindings: [{ secretAlias: 'ATTENDEE_API_KEY', env: 'API_KEY' }],
    providerSnapshot: { provider: 'doppler', project: 'demo', config: 'staging' },
  });
  expect(managedServerSecretDescription(seen)).toBe(description);
  expect(description).toContain('Doppler · demo / staging');
  expect(description).toContain('ATTENDEE_API_KEY → API_KEY');
});

it.each([null, undefined])(
  'refuses secret approvals without provider metadata: %s',
  (providerSnapshot) => {
    expect(() => managedServerApproval({ ...server(), providerSnapshot })).toThrow(
      'cannot be verified',
    );
  },
);

it('keeps secret-free servers compatible with older Cores', () => {
  const seen = managedServerApproval({
    ...server(),
    secretBindings: [],
    providerSnapshot: undefined,
  });
  expect(seen).toEqual({ command: 'node server.mjs', workdir: '.' });
  expect(managedServerSecretDescription(seen)).toBe('');
});

it('carries both displayed sources and the captured authority into approval', async () => {
  const current = server();
  current.providerSnapshot = {
    ...current.providerSnapshot!,
    authority: 'approved-sources',
    sources: [
      { connectionId: 'platform', connectionLabel: 'Platform', project: 'demo', config: 'staging' },
      { connectionId: 'payments', workplaceSlug: 'payments', project: 'billing', config: 'dev' },
    ],
  };
  const seen = managedServerApproval(current);
  current.providerSnapshot.authority = 'changed';
  current.providerSnapshot.sources![1]!.config = 'prd';
  const sources = managedServerSources(seen);
  expect(sources).toContain('demo / staging · Platform (platform)');
  expect(sources).toContain('billing / dev · Connection (workplace payments)');
  expect(seen.providerSnapshot).toMatchObject({
    authority: 'approved-sources',
    sources: [{ config: 'staging' }, { config: 'dev' }],
  });
});

// The Server keeps the Doppler shape for built-in secrets so older apps can show them;
// read naively, this app would call a secret stored in Verity a Doppler config.
it('names a secret stored in Verity as such, next to a Doppler source', () => {
  const current = server();
  current.providerSnapshot = {
    provider: 'doppler',
    project: 'demo',
    config: 'staging',
    sources: [
      { project: 'Verity', config: 'ATTENDEE_API_KEY', connectionId: 'verity-safe' },
      { project: 'demo', config: 'staging', connectionId: 'conn-1', connectionLabel: 'Team' },
    ],
  };
  const description = managedServerSecretDescription(managedServerApproval(current));
  expect(description).toContain('ATTENDEE_API_KEY · Stored in Verity');
  expect(description).toContain('Doppler · demo / staging · Team (conn-1)');
  expect(description).not.toContain('Doppler · Verity');
});

it('lists a credential only once even with two injection variables', async () => {
  const current = server();
  current.secretBindings.push({ secretAlias: 'ATTENDEE_API_KEY', env: 'SECOND' });
  current.providerSnapshot!.sources = [
    { project: 'Verity', config: 'ATTENDEE_API_KEY', connectionId: 'verity-safe' },
  ];
  const approve = jest.fn();
  await render(createElement(DevServerApprovalHost));
  let response!: ReturnType<typeof confirmAndApproveManagedServer>;
  await act(async () => {
    response = confirmAndApproveManagedServer(
      { approveManagedDevServer: approve },
      'session',
      current,
      managedServerApproval(current),
      networkApproval(current.name),
    );
  });
  expect(screen.getByText('ATTENDEE_API_KEY → API_KEY, SECOND')).toBeTruthy();
  expect(screen.getByText('Stored in Verity')).toBeTruthy();
  await fireEvent.press(screen.getByRole('button', { name: 'Cancel' }));
  await expect(response).resolves.toBeNull();
  expect(approve).not.toHaveBeenCalled();
});

const placeholderEntry = {
  reference: 'ATTENDEE_API_KEY',
  delivery: 'placeholder',
  destinations: ['api.attendee.dev'],
};
const plaintextEntry = {
  reference: 'ATTENDEE_API_KEY',
  delivery: 'plaintext',
  reason: 'no_destinations',
};

it.each([
  {
    secretDelivery: [plaintextEntry],
    plaintext: true,
    detail: 'Direct access · This secret has no destinations.',
  },
  {
    secretDelivery: [placeholderEntry],
    plaintext: false,
    detail: 'Placeholder → api.attendee.dev',
  },
  { secretDelivery: undefined, plaintext: false, detail: undefined },
])(
  'acknowledges direct access only after warning about it ($detail)',
  async ({ secretDelivery, plaintext, detail }) => {
    const current = { ...server(), secretDelivery, command: 'node  "my script.mjs"' };
    const approve = jest.fn().mockResolvedValue([]);
    await render(createElement(DevServerApprovalHost));
    let response!: ReturnType<typeof confirmAndApproveManagedServer>;
    await act(async () => {
      response = confirmAndApproveManagedServer(
        { approveManagedDevServer: approve },
        'session',
        current,
        managedServerApproval(current),
        networkApproval(current.name),
      );
    });
    expect(
      screen.getByText(`Runs “${current.command}” in the session folder`, {
        normalizer: (text) => text,
      }),
    ).toBeTruthy();
    expect(screen.getByText('ATTENDEE_API_KEY → API_KEY')).toBeTruthy();
    if (detail) expect(screen.getByText(detail)).toBeTruthy();
    expect(!!screen.queryByText(/read, copy, and save/)).toBe(plaintext);
    expect(approve).not.toHaveBeenCalled();
    await fireEvent.press(
      screen.getByRole('button', { name: plaintext ? 'Allow and share credentials' : 'Allow' }),
    );
    await expect(response).resolves.toEqual([]);
    expect(approve.mock.calls[0]?.[3]).toEqual(plaintext ? { plaintextAcknowledged: true } : {});
  },
);

it('refuses to approve a server whose delivery it cannot read', async () => {
  // The report leaves the server's ATTENDEE_API_KEY out.
  const current = { ...server(), secretDelivery: [{ ...plaintextEntry, reference: 'OTHER' }] };
  const approve = jest.fn();
  const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
  try {
    await expect(
      confirmAndApproveManagedServer(
        { approveManagedDevServer: approve },
        'session',
        current,
        managedServerApproval(current),
        networkApproval(current.name),
      ),
    ).rejects.toThrow('Update the app');
    expect(alert).not.toHaveBeenCalled();
    expect(approve).not.toHaveBeenCalled();
  } finally {
    alert.mockRestore();
  }
});

it('cancels a preview request when its host closes and releases the next request', async () => {
  const current = server();
  const approveManagedDevServer = jest.fn();
  for (const preview of [true, false]) {
    const host = await render(createElement(DevServerApprovalHost, { preview }));
    let response!: ReturnType<typeof confirmAndApproveManagedServer>;
    await act(async () => {
      response = confirmAndApproveManagedServer(
        { approveManagedDevServer },
        'session',
        current,
        managedServerApproval(current),
        { ...networkApproval(current.name), preview },
      );
    });
    await host.unmount();
    await expect(response).resolves.toBeNull();
  }
  expect(approveManagedDevServer).not.toHaveBeenCalled();
});

it('waits for a dispatched approval after the preview closes', async () => {
  const current = server();
  const close = subscribeDevServerApprovals(() => {}, true);
  const open = () =>
    confirmAndApproveManagedServer(
      { approveManagedDevServer: jest.fn() },
      'session',
      current,
      managedServerApproval(current),
      { ...networkApproval(current.name), preview: true },
    );
  const result = open();
  let finish!: (servers: ManagedDevServer[]) => void;
  const original = currentDevServerApproval()!;
  const sending = submitDevServerApproval(
    original,
    () =>
      new Promise((resolve) => {
        finish = resolve;
      }),
  );
  original.resolve(null);
  expect(currentDevServerApproval()?.submitting).toBe(true);
  close();
  await expect(open()).rejects.toThrow('Another server approval is open');
  finish([current]);
  await sending;
  await expect(result).resolves.toEqual([current]);
  expect(currentDevServerApproval()).toBeUndefined();
});

it('reports a failed submission only to its original preview after replacement', async () => {
  const current = server();
  const close = subscribeDevServerApprovals(() => {}, true);
  const result = confirmAndApproveManagedServer(
    { approveManagedDevServer: jest.fn() },
    'session',
    current,
    managedServerApproval(current),
    { ...networkApproval(current.name), preview: true },
  );
  const sending = submitDevServerApproval(currentDevServerApproval()!, async () => {
    throw new Error('Rejected by server');
  });
  close();
  const replacement = subscribeDevServerApprovals(() => {}, true);
  try {
    expect(currentDevServerApproval()).toBeUndefined();
    await sending;
    await expect(result).rejects.toThrow('Rejected by server');
    expect(currentDevServerApproval()).toBeUndefined();
  } finally {
    replacement();
  }
});

it('reserves the slot until the unsigned approval reaches the server', async () => {
  const current = server();
  let finish!: (servers: ManagedDevServer[]) => void;
  const approveManagedDevServer = jest.fn(
    () =>
      new Promise<ManagedDevServer[]>((resolve) => {
        finish = resolve;
      }),
  );
  const host = await render(createElement(DevServerApprovalHost));
  const open = () =>
    confirmAndApproveManagedServer(
      { approveManagedDevServer },
      'session',
      current,
      managedServerApproval(current),
      networkApproval(current.name),
    );
  let result!: ReturnType<typeof open>;
  await act(async () => {
    result = open();
  });
  await fireEvent.press(screen.getByRole('button', { name: 'Allow' }));
  await host.unmount();
  await expect(open()).rejects.toThrow('Another server approval is open');
  finish([current]);
  await expect(result).resolves.toEqual([current]);
});
