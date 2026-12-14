// Expo Metro config for the npm-workspace monorepo: watch the repo root and add
// both the app's and the root's node_modules so Metro resolves @verity/* from
// packages/.
const { getDefaultConfig } = require('expo/metro-config');
const path = require('node:path');

const projectRoot = __dirname;
const workspaceRoot = path.resolve(projectRoot, '../..');

const config = getDefaultConfig(projectRoot);
// Expo SQLite's browser worker loads its database engine as a WebAssembly asset.
config.resolver.assetExts.push('wasm');
config.watchFolders = [workspaceRoot];
config.resolver.nodeModulesPaths = [
  path.resolve(projectRoot, 'node_modules'),
  path.resolve(workspaceRoot, 'node_modules'),
];

const escapeRegExp = (value) => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const separator = String.raw`[/\\]`;
const workspaceRootPattern = workspaceRoot.split(path.sep).map(escapeRegExp).join(separator);
const upstreamBlockList = config.resolver.blockList;
config.resolver.blockList = [
  ...[upstreamBlockList].flat().filter(Boolean),
  new RegExp(`${workspaceRootPattern}${separator}\\.verity-sessions${separator}.*`),
  new RegExp(`${workspaceRootPattern}${separator}\\.wt-[^/\\\\]+${separator}.*`),
];

// Resolve the @verity/* workspace packages from their TypeScript SOURCE rather
// than their built `dist`. This makes data-layer edits (reducer, api, ui/*)
// hot-reload via Fast Refresh instead of triggering a full bundle reload, and
// removes the need for a `tsc` build/watch to keep `dist` current for the app at
// runtime (the dist is still built for type-checking + CI). Two pieces:
//   1. the bare specifier `@verity/mobile` → `packages/mobile/src/index.ts`
//   2. the NodeNext `.js` extension on relative imports INSIDE that source
//      (e.g. `./reducer.js`) → resolved to the real `.ts` file
// `secret-contracts` is runtime-neutral (zod only); the Secret Safe client in
// `@verity/mobile` builds its device statements with it.
const VERITY_PACKAGES = ['mobile', 'events', 'secret-contracts'];
const veritySrcIndex = Object.fromEntries(
  VERITY_PACKAGES.map((pkg) => [
    `@verity/${pkg}`,
    path.resolve(workspaceRoot, `packages/${pkg}/src/index.ts`),
  ]),
);
const veritySrcRoots = VERITY_PACKAGES.map(
  (pkg) => path.resolve(workspaceRoot, `packages/${pkg}/src`) + path.sep,
);

const upstreamResolveRequest = config.resolver.resolveRequest;
const resolveDefault = (context, moduleName, platform) =>
  (upstreamResolveRequest ?? context.resolveRequest)(context, moduleName, platform);

config.resolver.resolveRequest = (context, moduleName, platform) => {
  // FlashList's web measurement uses visual rectangles for layout offsets.
  // Inverted transcripts need the offset before their scaleY(-1) transform.
  if (
    platform === 'web' &&
    moduleName === './utils/measureLayout' &&
    /[/\\]@shopify[/\\]flash-list[/\\](src|dist)[/\\]recyclerview[/\\]RecyclerView\.[jt]sx?$/.test(
      context.originModulePath,
    )
  ) {
    return {
      type: 'sourceFile',
      filePath: path.resolve(projectRoot, 'lib/flashListMeasureLayout.web.ts'),
    };
  }
  // 1. A bare @verity/* import → that package's TS source entry.
  const srcIndex = veritySrcIndex[moduleName];
  if (srcIndex !== undefined) {
    return { type: 'sourceFile', filePath: srcIndex };
  }
  // 2. A relative `./x.js` import FROM inside a @verity source file → drop the
  //    `.js` so Metro's sourceExts (ts/tsx) resolution finds the `.ts`.
  if (
    moduleName.startsWith('.') &&
    moduleName.endsWith('.js') &&
    veritySrcRoots.some((root) => context.originModulePath.startsWith(root))
  ) {
    return resolveDefault(context, moduleName.slice(0, -'.js'.length), platform);
  }
  return resolveDefault(context, moduleName, platform);
};

module.exports = config;
