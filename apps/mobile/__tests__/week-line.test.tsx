// What a WeekLine draws. The QA tiles' data tests pass a week between gaps on
// to the chart; without a mark of its own that week would vanish from the
// drawing while every data assertion stays green.
import { fireEvent, render, screen } from '@testing-library/react-native';

import { WeekLine } from '../components/ui';

const hidden = { includeHiddenElements: true } as const;

async function draw(weeks: (number | null)[]) {
  await render(<WeekLine weeks={weeks} accessibilityLabel="CI duration, recent weeks" />);
  await fireEvent(screen.getByLabelText('CI duration, recent weeks'), 'layout', {
    nativeEvent: { layout: { width: 200, height: 40, x: 0, y: 0 } },
  });
  return {
    alone: screen.queryAllByTestId('week-line-alone', hidden).length,
    current: screen.queryAllByTestId('week-line-current', hidden).length,
  };
}

describe('WeekLine', () => {
  it('marks a week alone between gaps, and the current week once', async () => {
    expect(await draw([null, null, null, null, null, null, 0.7, null])).toEqual({
      alone: 1,
      current: 0,
    });
  });

  it('lets a line carry its weeks and the current week its own dot', async () => {
    expect(await draw([null, null, null, null, null, 0.5, 0.6, 0.7])).toEqual({
      alone: 0,
      current: 1,
    });
    expect(await draw([null, null, null, null, null, null, null, 0.7])).toEqual({
      alone: 0,
      current: 1,
    });
  });
});
