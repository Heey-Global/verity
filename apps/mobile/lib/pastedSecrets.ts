import { findPastedSecrets, type PastedSecret } from '@verity/mobile';

/**
 * The first credential in a message that must not go out without asking: a known
 * format the person has not chosen to send anyway. Random-looking values only hint.
 */
export function heldPastedSecret(
  text: string,
  ignored: ReadonlySet<string> = new Set(),
): PastedSecret | undefined {
  return findPastedSecrets(text).find(
    (hit) => hit.confidence === 'certain' && !ignored.has(hit.value),
  );
}
