import { Alert } from 'react-native';
import type { ManagedDevServer } from '@verity/mobile';
import {
  confirmAndApproveManagedServer,
  confirmManagedServerApproval,
  networkApproval,
  managedServerApproval,
  managedServerSecretDescription,
} from '../components/project/managedServerApproval';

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

it.each(['Allow API locally?', 'Allow API on your network?'])(
  'confirms the captured provider in %s',
  async (title) => {
    const seen = managedServerApproval(server());
    const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
    const result = confirmManagedServerApproval(seen, {
      title,
      action: 'Allow',
      warning: 'Anyone on your network can open it while it runs.',
    });
    expect(alert.mock.calls[0]?.[0]).toBe(title);
    expect(alert.mock.calls[0]?.[1]).toContain('Doppler · demo / staging');
    alert.mock.calls[0]?.[2]?.find((button) => button.text === 'Allow')?.onPress?.();
    expect(await result).toBe(true);
    alert.mockRestore();
  },
);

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
  const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
  try {
    const confirmed = confirmManagedServerApproval(seen, {
      title: 'Allow API locally?',
      action: 'Allow',
      warning: 'The API will run locally.',
    });
    expect(alert.mock.calls[0]?.[1]).toContain('demo / staging · Platform (platform)');
    expect(alert.mock.calls[0]?.[1]).toContain('billing / dev · Connection (workplace payments)');
    alert.mock.calls[0]?.[2]?.find((button) => button.text === 'Allow')?.onPress?.();
    await expect(confirmed).resolves.toBe(true);
    expect(seen.providerSnapshot).toMatchObject({
      authority: 'approved-sources',
      sources: [{ config: 'staging' }, { config: 'dev' }],
    });
  } finally {
    alert.mockRestore();
  }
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

/** Runs the dialog, presses its confirming button and returns the approval body. */
async function approveThroughDialog(secretDelivery: unknown) {
  const current = { ...server(), secretDelivery };
  const approve = jest.fn().mockResolvedValue([]);
  const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
  try {
    const approved = confirmAndApproveManagedServer(
      { approveManagedDevServer: approve },
      'session',
      current,
      managedServerApproval(current),
      networkApproval(current.name),
    );
    const [, message, buttons] = alert.mock.calls[0]!;
    const confirm = buttons?.find((button) => button.style !== 'cancel');
    confirm?.onPress?.();
    await approved;
    return { message, label: confirm?.text, options: approve.mock.calls[0]?.[3] };
  } finally {
    alert.mockRestore();
  }
}

// The acknowledgement is the Server's proof that the warning was on screen; sent without
// one, an older Server refuses the whole approval for the unknown field.
it('acknowledges plaintext only after the dialog warned about it', async () => {
  const warned = await approveThroughDialog([plaintextEntry]);
  expect(warned.message).toContain('Plaintext · This secret has no destinations.');
  expect(warned.message).toContain(
    'The program can read, copy, and save the actual value of ATTENDEE_API_KEY.',
  );
  expect(warned.label).toBe('Allow plaintext');
  expect(warned.options).toEqual({ plaintextAcknowledged: true });

  const placeholder = await approveThroughDialog([placeholderEntry]);
  expect(placeholder.message).toContain(
    'ATTENDEE_API_KEY → API_KEY\nPlaceholder → api.attendee.dev',
  );
  expect(placeholder.message).not.toContain('read, copy, and save');
  expect(placeholder.label).toBe('Allow');
  expect(placeholder.options).toEqual({});

  // An older Server reports no delivery: the dialog and the answer stay as before.
  const older = await approveThroughDialog(undefined);
  expect(older.message).toContain('Secrets: ATTENDEE_API_KEY → API_KEY');
  expect(older.options).toEqual({});
});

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
