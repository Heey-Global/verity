import { execFile } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import { promisify } from 'node:util';
import { afterEach, describe, expect, it } from 'vitest';
import { gateReceivePack } from './receive-pack.js';

const run = promisify(execFile);
const zero = '0'.repeat(40);
const a = 'a'.repeat(40);
const b = 'b'.repeat(40);

const pkt = (line: string) => `${(line.length + 4).toString(16).padStart(4, '0')}${line}`;
const pack = Buffer.from('PACK\0\0\0\x02\0\0\0\0rest-of-pack');
/** A receive-pack request body: commands, flush, then the pack. */
const request = (commands: string[], caps = 'report-status side-band-64k') =>
  Buffer.concat([
    Buffer.from(
      commands
        .map((command, i) => pkt(i === 0 ? `${command}\0${caps}\n` : `${command}\n`))
        .join(''),
    ),
    Buffer.from('0000'),
    pack,
  ]);
/** Delivers the body in small pieces, as a socket does. */
const chunked = (body: Buffer, size = 7) =>
  Readable.from(
    Array.from({ length: Math.ceil(body.length / size) }, (_, i) =>
      body.subarray(i * size, (i + 1) * size),
    ),
  );
const collect = async (stream: Readable) => {
  const chunks: Buffer[] = [];
  for await (const chunk of stream) chunks.push(chunk as Buffer);
  return Buffer.concat(chunks);
};

describe('gateReceivePack', () => {
  it('forwards the untouched body when every new head is reviewed', async () => {
    const body = request([`${zero} ${a} refs/heads/feat/x`, `${a} ${b} refs/tags/v1`]);
    const asked: (readonly string[])[] = [];
    const gate = await gateReceivePack(chunked(body), async (heads) => {
      asked.push(heads);
      return [];
    });
    expect('forward' in gate && (await collect(gate.forward))).toEqual(body);
    // Tags are code too: a tag can carry a commit no branch had.
    expect(asked).toEqual([[a, b]]);
  });

  it('reads commands sent one byte at a time', async () => {
    const body = request([`${zero} ${a} refs/heads/feat/x`, `${zero} ${b} refs/heads/feat/y`]);
    const gate = await gateReceivePack(chunked(body, 1), async () => []);
    expect('forward' in gate && (await collect(gate.forward))).toEqual(body);
  });

  it('tells an annotated tag apart in its refusal, since no receipt names a tag object', async () => {
    const gate = await gateReceivePack(
      chunked(request([`${zero} ${b} refs/tags/v1`], 'report-status')),
      async () => [b],
    );
    if (!('refuse' in gate)) throw new Error('forwarded an unreviewed tag');
    expect(gate.refuse.body.toString()).toContain('tag a reviewed commit, with a lightweight tag');
  });

  it('answers a push with an unreviewed head itself and forwards nothing', async () => {
    const body = request(
      [`${zero} ${a} refs/heads/feat/x`, `${zero} ${b} refs/heads/feat/y`],
      'report-status',
    );
    const gate = await gateReceivePack(chunked(body), async () => [b]);
    if (!('refuse' in gate)) throw new Error('forwarded an unreviewed push');
    expect(gate.refuse.status).toBe(200);
    expect(gate.refuse.contentType).toBe('application/x-git-receive-pack-result');
    // Without side-band: plain report-status, every ref refused so no partial push lands.
    expect(gate.refuse.body.toString()).toBe(
      pkt('unpack ok\n') +
        pkt('ng refs/heads/feat/x refused with the other refs of this push\n') +
        pkt(`ng refs/heads/feat/y no passed Verity review for ${b.slice(0, 12)}\n`) +
        '0000',
    );
  });

  it('lets deletions and the empty probe pass without asking', async () => {
    let asked = false;
    const unreviewed = async () => {
      asked = true;
      return ['anything'];
    };
    const deletion = Buffer.concat([
      Buffer.from(pkt(`${a} ${zero} refs/heads/old\0report-status\n`) + '0000'),
    ]);
    const gate = await gateReceivePack(chunked(deletion), unreviewed);
    expect('forward' in gate && (await collect(gate.forward))).toEqual(deletion);
    const probe = await gateReceivePack(Readable.from([]), unreviewed);
    expect('forward' in probe && (await collect(probe.forward))).toEqual(Buffer.alloc(0));
    expect(asked).toBe(false);
  });

  it('refuses what it cannot read instead of forwarding it unchecked', async () => {
    for (const body of [
      Buffer.from('zzzz'),
      Buffer.from(pkt(`push-cert\0report-status\n`) + '0000'),
      // Commands that never end in a flush.
      Buffer.from(pkt(`${zero} ${a} refs/heads/x\0report-status\n`)),
    ]) {
      const gate = await gateReceivePack(chunked(body), async () => []);
      expect('refuse' in gate && gate.refuse.status).toBe(403);
    }
  });
});

describe('gateReceivePack with a real git push', () => {
  let server: Server | undefined;
  let dir: string | undefined;
  afterEach(() => {
    server?.close();
    if (dir) rmSync(dir, { recursive: true, force: true });
  });

  it('makes git report the refused ref and the reason', async (test) => {
    let forwarded = false;
    server = createServer((req, res) => {
      if (req.method === 'GET') {
        // An empty repository that accepts report-status over side-band-64k.
        res.writeHead(200, {
          'content-type': 'application/x-git-receive-pack-advertisement',
          'cache-control': 'no-cache',
        });
        res.end(
          pkt('# service=git-receive-pack\n') +
            '0000' +
            pkt(`${zero} capabilities^{}\0report-status side-band-64k delete-refs ofs-delta\n`) +
            '0000',
        );
        return;
      }
      void gateReceivePack(req, async (heads) => heads).then((gate) => {
        if ('forward' in gate) {
          forwarded = true;
          res.writeHead(500).end();
          return;
        }
        res.writeHead(gate.refuse.status, { 'content-type': gate.refuse.contentType });
        res.end(gate.refuse.body);
      });
    });
    await new Promise<void>((resolve) => server!.listen(0, '127.0.0.1', resolve));
    const { port } = server.address() as AddressInfo;
    dir = mkdtempSync(join(tmpdir(), 'receive-pack-'));
    const git = (...args: string[]) =>
      run('git', [
        '-C',
        dir!,
        '-c',
        'user.name=t',
        '-c',
        'user.email=t@example.com',
        // The machine's own push hooks are not what this test exercises.
        '-c',
        `core.hooksPath=${join(dir!, 'no-hooks')}`,
        ...args,
      ]);
    await git('init', '-q', '-b', 'feat/x');
    await git('commit', '-q', '--allow-empty', '-m', 'change');
    const head = (await git('rev-parse', 'HEAD')).stdout.trim();
    const pushed = await git('push', `http://127.0.0.1:${String(port)}/o/r.git`, 'feat/x').then(
      () => undefined,
      (error: { stderr: string }) => error.stderr,
    );
    // A Verity sandbox's own git guard refuses any push with its hooks replaced;
    // CI runs plain git.
    if (pushed?.includes('verity git guard')) test.skip();
    expect(forwarded).toBe(false);
    expect(pushed).toContain('remote: Verity pushes only commits its review passed.');
    expect(pushed).toContain(
      `! [remote rejected] feat/x -> feat/x (no passed Verity review for ${head.slice(0, 12)})`,
    );
  });
});
