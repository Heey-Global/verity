import { createRequire } from 'node:module';

const routerRequire = createRequire(require.resolve('expo-router/package.json'));

const expoRequire = createRequire(routerRequire.resolve('expo/package.json'));
const native = expoRequire('whatwg-url-minimum') as {
  URL: typeof URL;
  URLSearchParams: typeof URLSearchParams;
};

describe('Expo Router query parameters', () => {
  it.each([
    ['web', globalThis.URL, globalThis.URLSearchParams],
    ['native', native.URL, native.URLSearchParams],
  ] as const)(
    'round trips through the bundled navigation helpers on %s',
    (_, Url, SearchParams) => {
      const originalUrl = globalThis.URL;
      const originalParams = globalThis.URLSearchParams;
      try {
        globalThis.URL = Url;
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
        const legacy = getStateFromPath('/preview?text=a%20b%2Bc', config).routes[0]!;
        expect(legacy.params.text).toBe('a b+c');
      } finally {
        globalThis.URL = originalUrl;
        globalThis.URLSearchParams = originalParams;
      }
    },
  );
});
