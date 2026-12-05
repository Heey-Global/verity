import { createRequire } from 'node:module';

const routerRequire = createRequire(require.resolve('expo-router/package.json'));

const expoRequire = createRequire(routerRequire.resolve('expo/package.json'));
const native = expoRequire('whatwg-url-minimum') as { URLSearchParams: typeof URLSearchParams };

describe('Expo Router query parameters', () => {
  it.each([
    ['web', globalThis.URLSearchParams],
    ['native', native.URLSearchParams],
  ] as const)('round trips through the bundled navigation helpers on %s', (_, SearchParams) => {
    const original = globalThis.URLSearchParams;
    try {
      globalThis.URLSearchParams = SearchParams;
      const { getPathFromState } = routerRequire('./build/fork/getPathFromState.js') as {
        getPathFromState(this: void, state: unknown, options: unknown): string;
      };
      const { getStateFromPath } = routerRequire('./build/fork/getStateFromPath.js') as {
        getStateFromPath(
          this: void,
          path: string,
          options: unknown,
        ): { routes: Array<{ name: string; params: Record<string, unknown> }> };
      };
      const config = { screens: { Preview: 'preview' } };
      const params = { text: 'café 😀 +', tags: ['a b', 'c+d'] };
      const path = getPathFromState({ routes: [{ name: 'Preview', params }] }, config);
      const route = getStateFromPath(path, config).routes[0]!;
      expect(route.name).toBe('Preview');
      expect(route.params).toMatchObject({ text: params.text, tags: params.tags });
    } finally {
      globalThis.URLSearchParams = original;
    }
  });
});
