import { sessionAccess } from './sessionAccess';

const viewer = (rights: { execute: boolean; manage: boolean; administrator?: boolean }) => ({
  canExecute: rights.execute,
  canCode: false,
  canManage: rights.manage,
  isAdministrator: rights.administrator ?? false,
  canDelete: false,
});

describe('sessionAccess', () => {
  // A reader who saw Send, Allow or Delete would press them and be refused.
  it('leaves a reader nothing that changes the session', () => {
    expect(sessionAccess(viewer({ execute: false, manage: false }), false)).toEqual({
      run: false,
      remove: false,
      administrator: false,
    });
  });

  it('lets a member run the session but delete it only with Manage', () => {
    expect(sessionAccess(viewer({ execute: true, manage: false }), false)).toMatchObject({
      run: true,
      remove: false,
    });
    expect(sessionAccess(viewer({ execute: true, manage: true }), false)).toMatchObject({
      remove: true,
    });
  });

  // Managing a project is not administering the instance: its Google account,
  // Drive and calendars, and moving sessions out of the project, stay closed.
  it('keeps administrator controls from a member who manages the project', () => {
    expect(sessionAccess(viewer({ execute: true, manage: true }), false).administrator).toBe(false);
    expect(
      sessionAccess(viewer({ execute: true, manage: true, administrator: true }), true)
        .administrator,
    ).toBe(true);
  });

  it('keeps offering everything on a server that sends no viewer, unless the profile says member', () => {
    expect(sessionAccess(undefined, undefined)).toEqual({
      run: true,
      remove: true,
      administrator: true,
    });
    expect(sessionAccess(undefined, false).administrator).toBe(false);
  });
});
