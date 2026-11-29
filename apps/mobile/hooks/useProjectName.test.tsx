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
function withListedProjects(projects: ProjectRecord[]) {
  const view = renderHook(() => useOverviewStore(BASE));
  act(() => {
    view.result.current.applyProjects(view.result.current.beginRead(), projects, {
      covers: () => true,
    });
  });
  return view;
}

describe('useProjectName', () => {
  it('takes the name from the shared store without reading the projects again', () => {
    const shared = withListedProjects([project('p-held', 'Northwind Shop')]);
    const { client, listProjects } = clientListing([]);
    const { result, unmount } = renderHook(() => useProjectName(client, 'p-held'));
    expect(result.current).toBe('Northwind Shop');
    expect(listProjects).not.toHaveBeenCalled();

    // A rename elsewhere reaches the header through the store.
    act(() => {
      shared.result.current.applyProjects(
        shared.result.current.beginRead(),
        [project('p-held', 'Northwind Storefront')],
        { covers: () => true },
      );
    });
    expect(result.current).toBe('Northwind Storefront');
    unmount();
    shared.unmount();
  });

  it('reads the projects once when the session opened before anything listed them', async () => {
    const { client, listProjects } = clientListing([project('p-linked', 'Customer Research')]);
    const { result, unmount } = renderHook(() => useProjectName(client, 'p-linked'));
    await waitFor(() => expect(result.current).toBe('Customer Research'));
    expect(listProjects).toHaveBeenCalledTimes(1);
    unmount();
  });

  it('has no name and reads nothing outside a project', () => {
    const { client, listProjects } = clientListing([project('p-other', 'Other')]);
    const { result } = renderHook(() => useProjectName(client, undefined));
    expect(result.current).toBeNull();
    expect(listProjects).not.toHaveBeenCalled();
  });
});
