import { sessionRowRights } from './projectAccess';

const reader = {
  viewer: {
    canExecute: false,
    canCode: false,
    canManage: false,
    isAdministrator: false,
    canDelete: false,
  },
};

describe('sessionRowRights', () => {
  // A star needs only read access, so a reader keeps theirs; renaming and
  // deleting would be refused.
  it('gives a reader of the project the star alone', () => {
    expect(sessionRowRights(reader, false)).toEqual({
      canRun: false,
      canRemove: false,
      canStar: true,
    });
  });

  // The server gives sessions outside a project to administrators alone.
  it('offers a member nothing on a session outside a project', () => {
    expect(sessionRowRights(undefined, false)).toEqual({
      canRun: false,
      canRemove: false,
      canStar: false,
    });
    expect(sessionRowRights(undefined, true)).toEqual({
      canRun: true,
      canRemove: true,
      canStar: true,
    });
  });
});
