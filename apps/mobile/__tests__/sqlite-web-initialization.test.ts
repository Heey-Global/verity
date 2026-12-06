import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { runInNewContext } from 'node:vm';
import ts from 'typescript';

const mobileRequire = createRequire(__filename);
const filename = mobileRequire
  .resolve('expo-sqlite/package.json')
  .replace('package.json', 'web/worker.ts');
const original = readFileSync(filename, 'utf8');

function fixture(source: string) {
  const declaration = source.match(/^let vfsPromise:[\s\S]+?= null;/m)?.[0];
  const start = source.indexOf('async function maybeInitAsync');
  const end = source.indexOf('async function loadWaSQLiteModuleAsync', start);
  if (!declaration || start < 0 || end < 0) throw new Error('Expo SQLite worker initializer moved');
  const compiled = ts.transpile(declaration + source.slice(start, end), {
    target: ts.ScriptTarget.ES2022,
    module: ts.ModuleKind.None,
  });
  let release!: () => void;
  const persistentVfs = {};
  const persistent = new Promise<object>((resolve) => {
    release = () => resolve(persistentVfs);
  });
  const createPersistentVfs = jest.fn(() => persistent);
  const initialize = runInNewContext(
    `
    let _wasmModule = null, _vfs = null, _vfsMemory = null;
    const VFS_NAME_PERSISTENT = 'persistent', VFS_NAME_MEMORY = 'memory';
    const loadWasmAsync = async () => ({ vfs_register() {} });
    const MemoryVFS = { create: async () => ({}) };
    ${compiled}
    maybeInitAsync;
  `,
    { AccessHandlePoolVFS: { create: createPersistentVfs } },
  ) as () => Promise<unknown>;
  return { initialize, release, createPersistentVfs, persistentVfs };
}

it('waits for persistent VFS initialization when another database opens concurrently', async () => {
  const { initialize, release, createPersistentVfs, persistentVfs } = fixture(original);
  const first = initialize();
  await Promise.resolve();
  await Promise.resolve();
  const secondSettled = jest.fn();
  const second = initialize().then(secondSettled);
  await Promise.resolve();
  await Promise.resolve();
  expect(createPersistentVfs).toHaveBeenCalledTimes(1);
  expect(secondSettled).not.toHaveBeenCalled();
  release();
  const initialized = await first;
  await second;
  expect(initialized).toEqual(expect.objectContaining({ vfs: persistentVfs }));
  expect(secondSettled).toHaveBeenCalledWith(initialized);
});
