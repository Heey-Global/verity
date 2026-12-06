import { act, renderHook, waitFor } from '@testing-library/react-native';
import type { ProjectRecord, VerityClient } from '@verity/mobile';

import { useOverviewStore } from '../lib/overviewTopics';
import { useProjectName } from './useProjectName';

const BASE = 'https://core.example';
jest.mock('../lib/client', () => ({ getVerityBaseUrl: () => 'https://core.example' }));

const project = (id: string, name: string): ProjectRecord =>
  ({ id, repo: `${id}-repo`, name, state: 'ready' }) as unknown as ProjectRecord;

function clientListing(projects: ProjectRecord[]) {
  const listProjects = jest.fn().mockResolvedValue(projects);
  return { client: { listProjects } as unknown as VerityClient, listProjects };
}

/** Home has read the projects into the shared store, as when a session opens from it. */
async function withListedProjects(projects: ProjectRecord[]) {
  const view = await renderHook(() => useOverviewStore(BASE));
  await act(() => {
    view.result.current.applyProjects(view.result.current.beginRead(), projects, {
      covers: () => true,
    });
  });
  return view;
}

describe('useProjectName', () => {
  it('takes the name from the shared store without reading the projects again', async () => {
    const shared = await withListedProjects([project('p-held', 'Northwind Shop')]);
    const { client, listProjects } = clientListing([]);
    const { result, unmount } = await renderHook(() => useProjectName(client, 'p-held'));
    expect(result.current).toBe('Northwind Shop');
    expect(listProjects).not.toHaveBeenCalled();

    // A rename elsewhere reaches the header through the store.
    await act(() => {
      shared.result.current.applyProjects(
        shared.result.current.beginRead(),
        [project('p-held', 'Northwind Storefront')],
        { covers: () => true },
      );
    });
    expect(result.current).toBe('Northwind Storefront');
    await unmount();
    await shared.unmount();
  });

  it('reads the projects once when the session opened before anything listed them', async () => {
    const { client, listProjects } = clientListing([project('p-linked', 'Customer Research')]);
    const { result, unmount } = await renderHook(() => useProjectName(client, 'p-linked'));
    await waitFor(() => expect(result.current).toBe('Customer Research'));
    expect(listProjects).toHaveBeenCalledTimes(1);
    await unmount();
  });

  it('has no name and reads nothing outside a project', async () => {
    const { client, listProjects } = clientListing([project('p-other', 'Other')]);
    const { result } = await renderHook(() => useProjectName(client, undefined));
    expect(result.current).toBeNull();
    expect(listProjects).not.toHaveBeenCalled();
  });
});
