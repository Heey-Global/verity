import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import type { SmbTarget } from './network-share-smb.js';

const LOCKED_DELETE = String.raw`
import hashlib
import json
import sys
import tempfile

def main():
    from samba.credentials import Credentials, DONT_USE_KERBEROS, SMB_ENCRYPTION_REQUIRED
    from samba.ntstatus import NT_STATUS_END_OF_FILE
    from samba import NTSTATUSError
    from samba.samba3 import libsmb_samba_internal, param

    request = json.loads(sys.stdin.readline())
    with tempfile.NamedTemporaryFile(mode="w", encoding="utf-8") as configuration:
        configuration.write("[global]\nclient min protocol = SMB3\n")
        configuration.flush()
        settings = param.get_context()
        settings.load(configuration.name)

    credentials = Credentials()
    credentials.guess(settings)
    credentials.parse_string(request["username"])
    credentials.set_password(request["password"])
    credentials.set_kerberos_state(DONT_USE_KERBEROS)
    credentials.set_smb_encryption(SMB_ENCRYPTION_REQUIRED)
    share = libsmb_samba_internal.Conn(request["host"], request["share"], settings, credentials)

    folder = request["digest"] is None
    if folder:
        # DELETE | FILE_READ_ATTRIBUTES, FILE_OPEN, FILE_DIRECTORY_FILE | FILE_OPEN_REPARSE_POINT.
        # FILE_SHARE_READ still lets the caller read the folder's metadata by
        # path, while every other open that could rename, replace or delete it
        # is refused until close. The server refuses deleting a non-empty folder.
        handle = share.create(
            request["path"], DesiredAccess=0x10080, ShareAccess=1,
            CreateDisposition=1, CreateOptions=0x200001,
        )
    else:
        # FILE_READ_DATA | DELETE, FILE_OPEN, FILE_NON_DIRECTORY_FILE | FILE_OPEN_REPARSE_POINT.
        # ShareAccess=0 refuses existing incompatible handles and excludes other opens
        # until close, including any pathname replacement via another SMB handle.
        handle = share.create(
            request["path"], DesiredAccess=0x10001, ShareAccess=0,
            CreateDisposition=1, CreateOptions=0x200040,
        )
    try:
        digest = hashlib.sha256()
        length = 0
        while not folder and length <= request["size"]:
            try:
                block = share.read(handle, length, min(65536, request["size"] + 1 - length))
            except NTSTATUSError as error:
                if error.args[0] != NT_STATUS_END_OF_FILE:
                    raise
                break
            if not block:
                break
            digest.update(block)
            length += len(block)
        if not folder and (length != request["size"] or digest.hexdigest() != request["digest"]):
            return "conflict"
        print("verified", flush=True)
        if sys.stdin.readline() != "delete\n":
            return "cancelled"
        share.delete_on_close(handle, 1)
    finally:
        share.close(handle)
    return "deleted"

try:
    print(main(), flush=True)
except ImportError:
    print("unavailable", flush=True)
except Exception:
    # Do not expose server responses, account details, paths or stack traces.
    print("failed", flush=True)
`;

/**
 * Deletes a file or empty folder through one handle that other SMB clients
 * cannot use to rename, replace or delete it. A `null` digest names a folder;
 * `authorize` then runs while the folder is pinned, so a path-based identity
 * check inside it refers to the folder that will be deleted.
 */
export const LOCKED_DELETE_CONFLICT = 'The approved file contents changed.';

export type LockedSmbDelete = (
  target: SmbTarget,
  path: string,
  size: number,
  digest: string | null,
  authorize: () => Promise<void>,
  signal?: AbortSignal,
) => Promise<void>;

export const lockedSmbDelete: LockedSmbDelete = async (
  target,
  path,
  size,
  digest,
  authorize,
  signal,
) => {
  if (target.port !== null && target.port !== 445)
    throw new Error('Locked SMB deletion requires port 445.');
  const lifetime = signal
    ? AbortSignal.any([signal, AbortSignal.timeout(240_000)])
    : AbortSignal.timeout(240_000);
  lifetime.throwIfAborted();
  const child = spawn('/usr/bin/python3', ['-I', '-u', '-c', LOCKED_DELETE], {
    stdio: ['pipe', 'pipe', 'ignore'],
    env: { PATH: '/usr/bin:/bin', LC_ALL: 'C.UTF-8' },
  });
  const closed = new Promise<number | null>((resolve) => {
    child.once('error', () => resolve(null));
    child.once('close', resolve);
  });
  child.stdin.on('error', () => undefined);
  const terminate = () => child.kill('SIGKILL');
  lifetime.addEventListener('abort', terminate, { once: true });
  const lines = createInterface({ input: child.stdout });
  let verified = false;
  let committed = false;
  try {
    child.stdin.write(
      JSON.stringify({
        host: target.host,
        share: target.share,
        username: target.username,
        password: target.password.toString('utf8'),
        path: path.replaceAll('/', '\\'),
        size,
        digest,
      }) + '\n',
    );
    for await (const line of lines) {
      if (line === 'verified' && !verified) {
        verified = true;
        await authorize();
        lifetime.throwIfAborted();
        child.stdin.end('delete\n');
      } else if (line === 'deleted' && verified) {
        committed = true;
      } else if (line === 'conflict') {
        throw new Error(LOCKED_DELETE_CONFLICT);
      } else if (line === 'unavailable') {
        throw new Error('Locked SMB deletion requires the Samba Python bindings.');
      } else {
        throw new Error('The file may be in use or the NAS stopped responding.');
      }
    }
    const exit = await closed;
    if (!committed || exit !== 0) throw new Error('The NAS did not confirm the locked deletion.');
  } finally {
    lifetime.removeEventListener('abort', terminate);
    lines.close();
    if (child.exitCode === null) terminate();
    await closed;
  }
};
