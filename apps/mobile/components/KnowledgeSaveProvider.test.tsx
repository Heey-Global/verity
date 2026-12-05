import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import ts from 'typescript';
import { act, render } from '@testing-library/react-native';
import type { Row } from '@verity/mobile';
import { useContext, type ContextType } from 'react';
import { Text } from 'react-native';
import { KnowledgeSaveContext, KnowledgeSaveProvider } from './KnowledgeSaveProvider';
import { TranscriptRow } from './TranscriptRow';

it('keeps historical consumers idle on unrelated updates and saves through the current session', async () => {
  const client = { saveSessionKnowledge: jest.fn(async () => ['saved.md']) };
  const replacementClient = { saveSessionKnowledge: jest.fn(async () => ['other.md']) };
  const rendered = jest.fn();
  let knowledge: ContextType<typeof KnowledgeSaveContext> = null;
  function HistoricalMessage() {
    knowledge = useContext(KnowledgeSaveContext);
    rendered();
    return <Text>{knowledge ? 'Save available' : 'Save unavailable'}</Text>;
  }
  const item: Row = {
    kind: 'message',
    message: { kind: 'agent-text', id: 'text-1', localId: null, createdAt: 0, text: 'History' },
  };
  const renderContent = () => <HistoricalMessage />;
  const tree = (sessionId = 'session-1', projectId: string | null = 'project-1', api = client) => (
    <KnowledgeSaveProvider client={api} sessionId={sessionId} projectId={projectId}>
      <TranscriptRow item={item} isLatest={false} renderContent={renderContent} />
    </KnowledgeSaveProvider>
  );
  const screen = await render(tree());
  const initialRenderCount = rendered.mock.calls.length;
  const initialKnowledge = knowledge;
  // Context propagation bypasses TranscriptRow's memo boundary, so fresh parent
  // renders used to rebuild historical messages even when all row props matched.
  await screen.rerender(tree());
  expect(rendered).toHaveBeenCalledTimes(initialRenderCount);
  expect(knowledge).toBe(initialKnowledge);
  const save = async () => {
    expect(knowledge).not.toBeNull();
    await act(async () => {
      await knowledge?.save('text-1', 'History');
    });
  };
  await save();
  expect(client.saveSessionKnowledge).toHaveBeenLastCalledWith('session-1', {
    messageId: 'text-1',
    text: 'History',
  });

  await screen.rerender(tree('session-2'));
  await save();
  expect(client.saveSessionKnowledge).toHaveBeenLastCalledWith('session-2', {
    messageId: 'text-1',
    text: 'History',
  });
  await screen.rerender(tree('session-2', 'project-2', replacementClient));
  await save();
  expect(replacementClient.saveSessionKnowledge).toHaveBeenCalledWith('session-2', {
    messageId: 'text-1',
    text: 'History',
  });
  await screen.rerender(tree('session-2', null, replacementClient));
  expect(screen.getByText('Save unavailable')).toBeTruthy();
  expect(knowledge).toBeNull();
  await screen.rerender(tree('session-2', 'project-2', replacementClient));
  expect(screen.getByText('Save available')).toBeTruthy();
});

it('uses the stable provider around the chat list instead of recreating its context inline', () => {
  const source = readFileSync(join(__dirname, '../app/session/[id].tsx'), 'utf8');
  // An isolated provider test would stay green if the chat switched back to its
  // own inline value, silently restoring the expensive context propagation.
  const ast = ts.createSourceFile(
    'session.tsx',
    source,
    ts.ScriptTarget.Latest,
    true,
    ts.ScriptKind.TSX,
  );
  const descendants = (node: ts.Node): ts.Node[] => {
    const result: ts.Node[] = [];
    node.forEachChild((child) => {
      result.push(child, ...descendants(child));
    });
    return result;
  };
  const nodes = descendants(ast);
  const isList = (node: ts.Node) =>
    ts.isJsxSelfClosingElement(node) && node.tagName.getText(ast) === 'FlashList';
  const listVariables = nodes
    .filter(ts.isVariableDeclaration)
    .filter(
      (node) =>
        node.initializer &&
        ts.isIdentifier(node.name) &&
        ts.isCallExpression(node.initializer) &&
        node.initializer.expression.getText(ast) === 'useMemo' &&
        descendants(node.initializer).some(isList),
    )
    .map((node) => node.name.getText(ast));
  const providers = nodes
    .filter(ts.isJsxElement)
    .filter((node) => node.openingElement.tagName.getText(ast) === 'KnowledgeSaveProvider');
  // Follow the memoized element into its actual JSX parent: its declaration sits
  // outside the provider, but context is determined where the element is rendered.
  expect(
    providers.some((provider) =>
      descendants(provider).some(
        (node) =>
          isList(node) ||
          (ts.isJsxExpression(node) &&
            node.expression &&
            ts.isIdentifier(node.expression) &&
            listVariables.includes(node.expression.text)),
      ),
    ),
  ).toBe(true);
  expect(source).not.toMatch(/<KnowledgeSaveContext\.Provider\b/);
  expect(source).not.toMatch(/const KnowledgeSaveContext\s*=/);
});
