/** Project sessions accept subscription models and the configured OpenCode gateway. */
export function isProjectSessionModel(model: string): boolean {
  return (
    !model.includes('/') || model.startsWith('codex/') || /^verity(?:-[a-f\d-]+)?\/.+/i.test(model)
  );
}
