import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const dockerfile = readFileSync('deploy/Dockerfile', 'utf8');
const depsStage = dockerfile.match(/^FROM \S+ AS deps\n([\s\S]*?)^FROM /mu)?.[1] ?? '';
// Include continuation lines, so a flag on a wrapped line is still seen.
const install = depsStage.match(/^RUN npm ci\b(?:.*\\\n)*.*$/mu)?.[0] ?? '';
const root = JSON.parse(readFileSync('package.json', 'utf8')) as {
  dependencies?: Record<string, string>;
  optionalDependencies?: Record<string, string>;
};

describe('Server image runtime dependencies', () => {
  it('installs only the server workspace tree', () => {
    expect(install).toContain('--omit=dev');
    expect(install).toContain('--workspace=@verity/server');
    // npm counts every workspace as a dependency of the root package, so this
    // flag quietly brings back the mobile app's React Native tree (about 230 MB
    // per image) while every runtime check stays green.
    expect(install).not.toContain('--include-workspace-root');
  });

  it('keeps the root package free of runtime dependencies the image would omit', () => {
    // Without --include-workspace-root, a runtime dependency declared at the root
    // is missing from the image and only fails once the server imports it.
    expect(root.dependencies ?? {}).toEqual({});
    expect(root.optionalDependencies ?? {}).toEqual({});
  });
});
