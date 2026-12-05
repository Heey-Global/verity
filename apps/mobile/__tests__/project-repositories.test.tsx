import { fireEvent, render, waitFor } from '@testing-library/react-native';
import type { VerityClient } from '@verity/mobile';
import { ProjectRepositories } from '../components/project/ProjectRepositories';

jest.mock('expo-router', () => require('./support/settingsHarness').expoRouterMock());

jest.mock('../lib/useScanResource', () => ({
  useScanResource: (load: () => Promise<unknown>) => {
    const React = jest.requireActual<typeof import('react')>('react');
    const [data, setData] = React.useState<unknown>();
    const [error, setError] = React.useState<string>();
    const [version, setVersion] = React.useState(0);
    const reload = React.useCallback(() => setVersion((value) => value + 1), []);
    React.useEffect(() => {
      let active = true;
      void load().then((result) => {
        if (active) setData(result);
      });
      return () => {
        active = false;
      };
    }, [load, version]);
    return { data, error, setError, reload };
  },
}));

const connected = (name: string, repo: string, isDefault: boolean) => ({
  id: name,
  projectId: 'campaign',
  name,
  kind: 'github',
  owner: 'northwind',
  repo,
  forgeConnectionId: null,
  defaultBranch: null,
  isDefault,
  removedAt: null,
});

// `shop` is the default repository of some other project. It must stay on
// offer here; only the repositories this project already has are left out.
const available = ['api', 'campaign', 'shop', 'shipping'].map((repo) => ({
  id: `repository:northwind/${repo}`,
  owner: 'northwind',
  repo,
}));

async function setup(
  repositories = [connected('campaign', 'campaign', true), connected('api', 'api', false)],
  catalog = available,
  offered: unknown = null,
) {
  const addProjectRepository = jest.fn().mockResolvedValue(undefined);
  const client = {
    // A server from before the project's own list: the instance-wide ones serve.
    listProjectAvailableRepositories: jest.fn().mockResolvedValue(offered),
    listProjectRepositories: jest.fn().mockResolvedValue(repositories),
    getVeritySettings: jest.fn().mockResolvedValue({ githubAppInstallationId: 1 }),
    listConnections: jest.fn().mockResolvedValue(null),
    listAvailableRepositories: jest.fn().mockResolvedValue(catalog),
    addProjectRepository,
    removeProjectRepository: jest.fn(),
  } as unknown as VerityClient;
  const view = await render(<ProjectRepositories client={client} projectId="campaign" />);
  return { view, addProjectRepository, client };
}

it('lists connected repositories compactly and removes only additional ones', async () => {
  const { view } = await setup();
  await waitFor(() => expect(view.getByText('northwind/api')).toBeTruthy());

  expect(view.getByText('Default')).toBeTruthy();
  expect(view.getByLabelText('Remove api')).toBeTruthy();
  expect(view.queryByLabelText('Remove campaign')).toBeNull();
  // The picker stays closed until the operator asks to add something.
  expect(view.queryByText('northwind/shop')).toBeNull();
});

it('bounds generated names and avoids collisions after truncation', async () => {
  const repo = 'r'.repeat(100);
  const base = `northwind-${repo}`.slice(0, 100);
  const { view, addProjectRepository } = await setup(
    [connected(repo, 'existing', true), connected(base, 'another', false)],
    [{ id: `repository:northwind/${repo}`, owner: 'northwind', repo }],
  );
  await waitFor(() => expect(view.getByText('Add repository')).toBeEnabled());
  await fireEvent.press(view.getByText('Add repository'));
  await waitFor(() => expect(view.getByLabelText(`Add northwind/${repo}`)).toBeTruthy());
  await fireEvent.press(view.getByLabelText(`Add northwind/${repo}`));
  await waitFor(() =>
    expect(addProjectRepository).toHaveBeenCalledWith('campaign', {
      name: `${base.slice(0, 98)}-2`,
      kind: 'github',
      owner: 'northwind',
      repo,
    }),
  );
});

it('adds a repository another project uses with one tap, named after it', async () => {
  const { view, addProjectRepository } = await setup();
  await waitFor(() => expect(view.getByText('Add repository')).toBeTruthy());
  await waitFor(() => expect(view.getByText('Add repository')).toBeEnabled());

  await fireEvent.press(view.getByText('Add repository'));
  await waitFor(() => expect(view.getByText('northwind/shop')).toBeTruthy());
  // Repositories already in this project are not offered a second time.
  expect(view.getAllByText('northwind/api')).toHaveLength(1);
  expect(view.queryByLabelText('Add northwind/campaign')).toBeNull();

  await fireEvent.changeText(view.getByPlaceholderText('Search GitHub repositories'), 'sh');
  expect(view.queryByText('northwind/shop')).toBeTruthy();
  expect(view.queryByLabelText('Add northwind/api')).toBeNull();

  await fireEvent.press(view.getByLabelText('Add northwind/shop'));
  await waitFor(() =>
    expect(addProjectRepository).toHaveBeenCalledWith('campaign', {
      name: 'shop',
      kind: 'github',
      owner: 'northwind',
      repo: 'shop',
    }),
  );
});

it('offers a manager what the project lists, without the administrator routes', async () => {
  // `/settings`, `/connections` and `/github/repositories` refuse a manager;
  // `GET /projects/:id/available-repositories` is theirs (ADR 0023 §1).
  const github = { id: 'legacy-github', provider: 'github', title: 'GitHub', host: 'github.com' };
  const { view, addProjectRepository, client } = await setup(undefined, [], {
    hosts: [{ ...github, baseUrl: 'https://github.com' }],
    repositories: new Map([['legacy-github', [{ owner: 'northwind', repo: 'shipping' }]]]),
    unavailable: new Set(),
  });
  await waitFor(() => expect(view.getByText('Add repository')).toBeEnabled());
  await fireEvent.press(view.getByText('Add repository'));
  await fireEvent.press(await view.findByLabelText('Add northwind/shipping'));
  await waitFor(() =>
    expect(addProjectRepository).toHaveBeenCalledWith('campaign', {
      name: 'shipping',
      kind: 'github',
      owner: 'northwind',
      repo: 'shipping',
    }),
  );
  expect(client.listProjectAvailableRepositories).toHaveBeenCalledWith('campaign');
  for (const route of [
    'getVeritySettings',
    'listConnections',
    'listAvailableRepositories',
  ] as const)
    expect(client[route]).not.toHaveBeenCalled();
});
