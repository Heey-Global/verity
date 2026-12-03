import { sessionAccess } from './sessionAccess';

const viewer = (rights: {
  execute: boolean;
  manage: boolean;
  code?: boolean;
  administrator?: boolean;
}) => ({
  canExecute: rights.execute,
  canCode: rights.code ?? false,
  canManage: rights.manage,
  isAdministrator: rights.administrator ?? false,
  canDelete: false,
});

describe('sessionAccess', () => {
  // A reader who saw Send, Allow or Delete would press them and be refused.
  it('leaves a reader nothing that changes the session', () => {
    expect(sessionAccess(viewer({ execute: false, manage: false }), false, true)).toEqual({
      known: true,
      run: false,
      code: false,
      remove: false,
      administrator: false,
    });
  });

  it('lets a member run the session but delete it only with Manage', () => {
    expect(sessionAccess(viewer({ execute: true, manage: false }), false, true)).toMatchObject({
      run: true,
      remove: false,
    });
    expect(sessionAccess(viewer({ execute: true, manage: true }), false, true)).toMatchObject({
      remove: true,
    });
  });

  // Executing is not adding code: without Code a member hands changes over
  // instead of merging them or switching the branch.
  it('lets only a member with Code take the session’s changes into the project', () => {
    expect(sessionAccess(viewer({ execute: true, manage: true }), false, true).code).toBe(false);
    expect(
      sessionAccess(viewer({ execute: true, manage: false, code: true }), false, true).code,
    ).toBe(true);
  });

  // Managing a project is not administering the instance: its Google account,
  // Drive and calendars, and moving sessions out of the project, stay closed.
  it('keeps administrator controls from a member who manages the project', () => {
    expect(sessionAccess(viewer({ execute: true, manage: true }), false, true).administrator).toBe(
      false,
    );
    expect(
      sessionAccess(viewer({ execute: true, manage: true, administrator: true }), true, true)
        .administrator,
    ).toBe(true);
  });

  // Until the detail answers, a reader would otherwise see every control for a
  // moment and could press one the server then refuses.
  it('offers nothing before the rights are read, without calling the person a reader', () => {
    expect(sessionAccess(undefined, true, false)).toEqual({
      known: false,
      run: false,
      code: false,
      remove: false,
      administrator: false,
    });
  });

  it('keeps offering everything on a server that sends no viewer, unless the profile says member', () => {
    expect(sessionAccess(undefined, undefined, true)).toEqual({
      known: true,
      run: true,
      code: true,
      remove: true,
      administrator: true,
    });
    expect(sessionAccess(undefined, false, true).administrator).toBe(false);
  });
});
