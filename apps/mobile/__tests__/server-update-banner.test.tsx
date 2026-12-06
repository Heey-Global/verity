import { fireEvent, render, screen } from '@testing-library/react-native';

const mockNavigate = jest.fn();
const mockPush = jest.fn();
jest.mock('expo-router', () => ({
  router: {
    navigate: (href: string) => mockNavigate(href),
    push: (href: string) => mockPush(href),
  },
}));

import { SERVER_UPDATE_ROUTE, ServerUpdateBanner } from '../components/ServerUpdateBanner';

// The route the banner opens must be a real screen; a renamed file would leave
// the banner tapping into "unmatched route" while every type still checks.
// eslint-disable-next-line @typescript-eslint/no-require-imports
const screenModule = require(`../app${String(SERVER_UPDATE_ROUTE)}`) as { default: unknown };

describe('ServerUpdateBanner', () => {
  beforeEach(() => {
    mockNavigate.mockClear();
    mockPush.mockClear();
  });

  it('opens the install screen in one tap', async () => {
    await render(<ServerUpdateBanner version="4.1.1" />);

    expect(screen.getByText('Verity 4.1.1 available')).toBeOnTheScreen();
    await fireEvent.press(screen.getByLabelText(/Open updates$/));

    expect(mockNavigate).toHaveBeenCalledWith(SERVER_UPDATE_ROUTE);
    // The banner outlives the tap; a second one must not stack another copy.
    expect(mockPush).not.toHaveBeenCalled();
    expect(typeof screenModule.default).toBe('function');
  });

  it('puts itself away on request', async () => {
    const onDismiss = jest.fn();
    await render(<ServerUpdateBanner version="4.1.1" onDismiss={onDismiss} />);

    await fireEvent.press(screen.getByLabelText('Hide until the version after 4.1.1'));
    expect(onDismiss).toHaveBeenCalledTimes(1);
    expect(mockNavigate).not.toHaveBeenCalled();
  });

  // Next to a failed or stuck update the banner is the way to the problem.
  it('names a problem and offers no way to hide it', async () => {
    await render(<ServerUpdateBanner version="4.1.1" problem />);

    expect(screen.getByText('The last update did not finish')).toBeOnTheScreen();
    expect(screen.queryByLabelText(/^Hide until/)).toBeNull();
  });
});
