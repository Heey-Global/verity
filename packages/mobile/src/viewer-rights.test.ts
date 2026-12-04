import { expect, it } from 'vitest';
import { projectRecordSchema, sessionDetailSchema } from './api.js';

// Zod drops keys a schema does not name, so a project row or a session without
// `viewer` here would reach the app without it, and every screen would fall
// back to offering all actions — with no error anywhere.
it('keeps the viewer rights on a project row and on session detail', () => {
  const viewer = {
    canExecute: true,
    canCode: false,
    canManage: false,
    isAdministrator: false,
    canDelete: false,
  };
  for (const schema of [projectRecordSchema, sessionDetailSchema])
    expect(schema.shape.viewer.parse(viewer)).toEqual(viewer);
});
