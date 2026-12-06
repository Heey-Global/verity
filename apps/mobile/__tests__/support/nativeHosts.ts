import type { TestInstance } from 'test-renderer';

type RenderedTree = { container: TestInstance } | TestInstance;

/** React Native's Jest preset renders these native components as named hosts. */
export function queryNativeHosts(tree: RenderedTree, type: string): TestInstance[] {
  const root = 'container' in tree ? tree.container : tree;
  return root.queryAll((node) => node.type === type, { includeSelf: true });
}

export function getNativeHost(tree: RenderedTree, type: string): TestInstance {
  const matches = queryNativeHosts(tree, type);
  if (matches.length !== 1) {
    throw new Error(`Expected one ${type} host, found ${matches.length}`);
  }
  return matches[0]!;
}
