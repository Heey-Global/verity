import { fireEvent, render, screen } from '@testing-library/react-native';

import { MarkdownText } from './MarkdownText';

jest.mock('../../hooks/useAttachmentImageSource', () => ({ usePinnedImageSource: jest.fn() }));

it('opens an explicit target directly and sends legacy file names to lookup', async () => {
  const openFile = jest.fn();
  await render(
    <MarkdownText
      content={[
        '[Brief](verity-file:/knowledge/insights/Workshop%20brief.pdf)',
        'File: **`Agenda.md`**',
        'Command: `npm run build`',
        '| Image |',
        '| --- |',
        '| [Layout](assets/layout.png) |',
      ].join('\n')}
      onOpenLocalFile={openFile}
      onOpenAppLink={null}
      sessionFileImageSource={null}
      onOpenImage={jest.fn()}
    />,
  );
  for (const label of ['Brief', 'Agenda.md', 'Layout']) {
    fireEvent.press(screen.getByRole('link', { name: label }));
  }
  fireEvent.press(screen.getByText('npm run build'));
  expect(openFile.mock.calls).toEqual([
    ['insights/Workshop brief.pdf', 'knowledge'],
    ['Agenda.md', 'by-name'],
    ['assets/layout.png', 'worktree'],
  ]);
});
