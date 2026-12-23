import type { TurnOptions } from './conductor.js';

/** A turn is dispatchable when it has prompt text OR at least one attachment — a
 * bare screenshot with no caption is valid, an empty turn with neither is not. */
export function turnHasContent(prompt: string, opts: TurnOptions): boolean {
  return prompt.trim().length > 0 || (opts.attachments?.length ?? 0) > 0;
}
