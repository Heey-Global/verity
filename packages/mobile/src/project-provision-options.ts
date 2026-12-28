export interface ProjectProvisionOptions {
  confirmWarnings?: boolean;
}

export interface RecreateProjectContainerOptions extends ProjectProvisionOptions {
  overrideAttempt?: string;
  confirmation?: string;
  /** Rebuild the derived devcontainer image instead of reusing its cached tag. */
  forceRebuild?: boolean;
  interruptServices?: boolean;
  cancelTurns?: boolean;
  /** Keep the request while activity cannot be verified. Only for callers that
   *  show the wait: the answer then does not mean the sandbox was replaced. */
  waitForActivity?: boolean;
}

export function recreateBody(opts: RecreateProjectContainerOptions) {
  const body: RecreateProjectContainerOptions = {};
  if (opts.confirmWarnings === true) body.confirmWarnings = true;
  if (opts.overrideAttempt) body.overrideAttempt = opts.overrideAttempt;
  if (opts.confirmation) body.confirmation = opts.confirmation;
  if (opts.forceRebuild === true) body.forceRebuild = true;
  if (opts.interruptServices === true) body.interruptServices = true;
  if (opts.cancelTurns === true) body.cancelTurns = true;
  if (opts.waitForActivity === true) body.waitForActivity = true;
  return body;
}

export function overrideHeaders(opts: { overrideAttempt?: string; confirmation?: string }) {
  if (!opts.overrideAttempt) return {};
  return {
    headers: {
      'x-verity-update-attempt': opts.overrideAttempt,
      ...(opts.confirmation ? { 'x-verity-update-confirmation': opts.confirmation } : {}),
    },
  };
}
