import { redactProcessStderr } from '@verity/store';

/** Projection helpers shared by `verity_docker`'s read and change operations. */

const MAX_OUTPUT_CHARS = 64 * 1024;

export type Json = Record<string, unknown>;

export function object(value: unknown): Json {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Json)
    : {};
}
export function list(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [];
}
export function text(value: unknown): string | null {
  return typeof value === 'string' ? value : null;
}
export function count(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}
export function seconds(value: unknown): string | null {
  return typeof value === 'number' && Number.isFinite(value) && value > 0
    ? new Date(value * 1000).toISOString()
    : null;
}
/** One value from daemon output, with recognised credentials removed. */
export function redact(value: string): string {
  return redactProcessStderr(value, {}, { startsAtLineBoundary: true });
}
export const KEPT_LABEL = /^(?:com\.docker\.compose\.(?:project|service)|verity\.[a-z0-9.-]+)$/u;
/** Values only of labels that name a container's role; others can carry credentials
 *  (basic-auth hashes, webhook URLs) that no pattern recognises, so only their name stays. */
export function keptLabels(value: unknown): Record<string, string> {
  return Object.fromEntries(
    Object.entries(object(value)).map(([key, entry]) => [
      key,
      KEPT_LABEL.test(key) ? redact(String(entry)) : '[value omitted]',
    ]),
  );
}

/** Daemon output arrives as multiplexed frames unless the container has a TTY. */
export function demultiplexDockerLogs(bytes: Buffer): string {
  const framed =
    bytes.length >= 8 && bytes[0]! <= 2 && bytes[1] === 0 && bytes[2] === 0 && bytes[3] === 0;
  if (!framed) return bytes.toString('utf8');
  const parts: Buffer[] = [];
  let offset = 0;
  while (offset + 8 <= bytes.length) {
    const size = bytes.readUInt32BE(offset + 4);
    parts.push(bytes.subarray(offset + 8, Math.min(bytes.length, offset + 8 + size)));
    offset += 8 + size;
  }
  return Buffer.concat(parts).toString('utf8');
}

/** A flag whose next argument is a credential, as in `--password value`. */
const SECRET_FLAG =
  /^-{1,2}(?:[a-z0-9-]*(?:pass(?:word)?|secret|token|api-?key|auth|credential)[a-z0-9-]*)$/iu;

/** An argument list with each credential replaced, including the value that follows a
 *  credential flag, which no pattern recognises on its own. */
export function redactArgv(argv: readonly string[]): string[] {
  return argv.map((part, index) =>
    // Flags are short; bounding the length keeps the pattern linear on agent input.
    index > 0 && argv[index - 1]!.length <= 64 && SECRET_FLAG.test(argv[index - 1]!)
      ? '[REDACTED]'
      : redact(part),
  );
}

/** Redacted text cut to its newest whole lines: a cut inside a line could leave a credential
 *  without the prefix that identifies it, so redaction runs first and a partial line goes. */
export function newestWholeLines(output: string): string {
  if (output.length <= MAX_OUTPUT_CHARS) return output;
  const tail = output.slice(-MAX_OUTPUT_CHARS);
  const start = tail.indexOf('\n');
  return start === -1 ? '' : tail.slice(start + 1);
}
