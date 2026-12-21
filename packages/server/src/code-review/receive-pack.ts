import { Readable } from 'node:stream';

/**
 * The command list of a smart-HTTP `git-receive-pack` request: the pkt-lines
 * before the pack that name each ref update (gitprotocol-pack(5)). The proxy
 * reads only these to decide a push; the pack itself passes through unread.
 */
interface ReceivePackCommand {
  oldSha: string;
  newSha: string;
  ref: string;
}

/** More command bytes than any real push sends: past this the push is refused, not buffered. */
const COMMAND_LIMIT = 1024 * 1024;
const OBJECT_ID = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/;
const isZero = (sha: string) => /^0+$/.test(sha);

class MalformedCommands extends Error {}

interface ParsedCommands {
  commands: ReceivePackCommand[];
  capabilities: Set<string>;
}

/**
 * Reads the command pkt-lines as they arrive: `feed` takes the next bytes and
 * answers the commands once the flush has arrived, undefined before. It keeps
 * only the bytes of an unfinished line, so a push sent in tiny pieces costs
 * no more than one sent whole.
 */
function commandParser(): (bytes: Buffer) => ParsedCommands | undefined {
  const commands: ReceivePackCommand[] = [];
  let capabilities = new Set<string>();
  let pending: Buffer = Buffer.alloc(0);
  return (bytes) => {
    pending = pending.length === 0 ? bytes : Buffer.concat([pending, bytes]);
    while (pending.length >= 4) {
      const size = pending.toString('latin1', 0, 4);
      if (!/^[0-9a-f]{4}$/.test(size)) throw new MalformedCommands();
      const length = parseInt(size, 16);
      // The flush ends the commands; the pack (or push options) follows.
      if (length === 0) return { commands, capabilities };
      if (length < 5) throw new MalformedCommands();
      if (length > pending.length) return undefined;
      let line = pending.toString('latin1', 4, length);
      pending = pending.subarray(length);
      if (line.endsWith('\n')) line = line.slice(0, -1);
      const nul = line.indexOf('\0');
      if (nul !== -1) {
        if (commands.length === 0) capabilities = new Set(line.slice(nul + 1).split(' '));
        line = line.slice(0, nul);
      }
      // A shallow client announces its boundary before the commands.
      if (line.startsWith('shallow ')) continue;
      const [oldSha, newSha, ref, ...rest] = line.split(' ');
      // A signed push (`push-cert`) or anything else unknown is not read as a command.
      if (
        rest.length !== 0 ||
        !oldSha ||
        !newSha ||
        !ref ||
        !OBJECT_ID.test(oldSha) ||
        !OBJECT_ID.test(newSha) ||
        !ref.startsWith('refs/')
      )
        throw new MalformedCommands();
      commands.push({ oldSha, newSha, ref });
    }
    return undefined;
  };
}

function pktLine(payload: Buffer | string): Buffer {
  // Ref names were read as latin1, so they go back byte for byte; the messages are ASCII.
  const data = typeof payload === 'string' ? Buffer.from(payload, 'latin1') : payload;
  return Buffer.concat([Buffer.from((data.length + 4).toString(16).padStart(4, '0')), data]);
}
const FLUSH = Buffer.from('0000');

/**
 * The receive-pack answer that refuses every ref update without touching the
 * repository: `unpack ok`, then `ng <ref> <reason>` per command, inside
 * side-band 1 when the client asked for it, with the reason on band 2 so Git
 * prints it as a `remote:` line.
 */
function refusalBody(
  commands: readonly ReceivePackCommand[],
  reasons: ReadonlyMap<string, string>,
  capabilities: ReadonlySet<string>,
  message: string,
): Buffer {
  const status = Buffer.concat([
    pktLine('unpack ok\n'),
    ...commands.map(({ ref }) =>
      pktLine(`ng ${ref} ${reasons.get(ref) ?? 'refused with the other refs of this push'}\n`),
    ),
    FLUSH,
  ]);
  if (!capabilities.has('side-band-64k') && !capabilities.has('side-band')) return status;
  // side-band allows 1000 bytes per packet, side-band-64k 65520.
  const max = (capabilities.has('side-band-64k') ? 65520 : 1000) - 5;
  const band = (channel: number, data: Buffer) => {
    const packets: Buffer[] = [];
    for (let at = 0; at < data.length; at += max)
      packets.push(pktLine(Buffer.concat([Buffer.from([channel]), data.subarray(at, at + max)])));
    return packets;
  };
  return Buffer.concat([
    ...band(2, Buffer.from(`${message}\n`, 'utf8')),
    ...band(1, status),
    FLUSH,
  ]);
}

export type ReceivePackGate =
  { forward: Readable } | { refuse: { status: number; contentType: string; body: Buffer } };

/**
 * Holds a push back until every branch or tag it creates or moves points at a
 * head the Server's review cleared. Reads the command pkt-lines, asks
 * `unreviewed` which new heads lack a cleared receipt and either forwards the
 * untouched request body or answers the push itself. A deletion carries no
 * code and passes; a body that is not a readable command list is refused,
 * never forwarded unchecked.
 */
export async function gateReceivePack(
  body: AsyncIterable<Buffer>,
  unreviewed: (heads: readonly string[]) => Promise<readonly string[]>,
): Promise<ReceivePackGate> {
  const iterator = body[Symbol.asyncIterator]();
  const chunks: Buffer[] = [];
  let read = 0;
  let parsed: ParsedCommands | undefined;
  let ended = false;
  const feed = commandParser();
  const drain = async () => {
    // The client is still sending its pack; take it so it reads the answer.
    if (!ended) while (!(await iterator.next()).done);
  };
  try {
    while (parsed === undefined) {
      if (read > COMMAND_LIMIT) throw new MalformedCommands();
      const next = await iterator.next();
      if (next.done) {
        ended = true;
        // An empty body is Git's probe of the connection: nothing to decide.
        if (read === 0) return { forward: Readable.from([]) };
        throw new MalformedCommands();
      }
      chunks.push(next.value);
      read += next.value.length;
      parsed = feed(next.value);
    }
  } catch (error) {
    if (!(error instanceof MalformedCommands)) throw error;
    await drain();
    return {
      refuse: {
        status: 403,
        contentType: 'text/plain; charset=utf-8',
        body: Buffer.from('Verity could not read the ref updates of this push.\n'),
      },
    };
  }
  const head = Buffer.concat(chunks);
  const forward = () => ({
    forward: Readable.from(
      (async function* () {
        yield head;
        if (ended) return;
        for (let next = await iterator.next(); !next.done; next = await iterator.next())
          yield next.value;
      })(),
    ),
  });
  const updates = parsed.commands.filter(({ newSha }) => !isZero(newSha));
  if (updates.length === 0) return forward();
  const missing = new Set(await unreviewed([...new Set(updates.map(({ newSha }) => newSha))]));
  if (missing.size === 0) return forward();
  const reasons = new Map(
    updates
      .filter(({ newSha }) => missing.has(newSha))
      .map(({ ref, newSha }) => [
        ref,
        // An annotated tag names its tag object, which no receipt covers.
        ref.startsWith('refs/tags/')
          ? `no passed Verity review for ${newSha.slice(0, 12)}; tag a reviewed commit, with a lightweight tag`
          : `no passed Verity review for ${newSha.slice(0, 12)}`,
      ]),
  );
  await drain();
  return {
    refuse: {
      status: 200,
      contentType: 'application/x-git-receive-pack-result',
      body: refusalBody(
        parsed.commands,
        reasons,
        parsed.capabilities,
        'Verity pushes only commits its review passed. Run `verity review run`, then push again.',
      ),
    },
  };
}
