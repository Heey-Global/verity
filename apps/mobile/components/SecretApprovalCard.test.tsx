import { fireEvent, render, screen, within } from '@testing-library/react-native';
import { ScrollView } from 'react-native';

import { darkTheme } from '../theme/tokens';
import { SecretApprovalCard } from './SecretApprovalCard';

const request = {
  tool: 'verity_http_request',
  input: {
    secretAlias: 'HEALTH_TOKEN',
    url: 'https://staging.example.com/health',
    auth: { header: 'Authorization', scheme: 'Bearer' },
  },
  secretSource: { project: 'example', config: 'stg' },
};

it('shows all allowed choices alongside the exact request details', () => {
  const allow = jest.fn();
  const deny = jest.fn();
  render(
    <SecretApprovalCard
      request={request}
      actions={{ allow, deny, deciding: false, disabled: false }}
    />,
  );

  expect(screen.getByText('staging.example.com')).toBeTruthy();
  expect(screen.getByText('Doppler · example / stg')).toBeTruthy();
  expect(screen.getByText('Verity does not pass the secret value to the agent.')).toBeTruthy();
  fireEvent.press(screen.getByRole('button', { name: 'Allow once' }));
  fireEvent.press(screen.getByRole('button', { name: 'Allow this session' }));
  fireEvent.press(screen.getByRole('button', { name: 'Allow in project for 30 days' }));
  fireEvent.press(screen.getByRole('button', { name: 'Deny' }));
  expect(allow.mock.calls).toEqual([[], ['session'], ['project']]);
  expect(deny).toHaveBeenCalledTimes(1);
  expect(screen.getByText('GET staging.example.com/health')).toBeTruthy();
});

it('renders the answered card with the original binding and without approval controls', () => {
  render(<SecretApprovalCard request={request} decision="once" />);

  expect(screen.getByText('Allowed once')).toBeTruthy();
  expect(screen.getByText('HEALTH_TOKEN')).toBeTruthy();
  expect(screen.getByText('Doppler · example / stg')).toBeTruthy();
  expect(screen.queryByText('Verity does not pass the secret value to the agent.')).toBeNull();
  expect(screen.queryByRole('button', { name: 'Allow once' })).toBeNull();
  expect(screen.getByRole('button', { name: 'View request' })).toBeTruthy();
});

it('shows the full command and injection warning before approval', () => {
  render(
    <SecretApprovalCard
      request={{
        tool: 'verity_secret_run',
        input: {
          command: ['gh', 'api', 'rate_limit'],
          secrets: [{ secretAlias: 'GITHUB_TOKEN', env: 'GH_TOKEN' }],
        },
        secretSource: request.secretSource,
      }}
    />,
  );

  expect(screen.getByText('"gh" "api" "rate_limit"')).toBeTruthy();
  expect(screen.getByText('GITHUB_TOKEN')).toBeTruthy();
  expect(screen.getByText('GITHUB_TOKEN as GH_TOKEN')).toBeTruthy();
  expect(screen.getByText('The command can read and share the full secret.')).toBeTruthy();
});

it.each([undefined, 'once'] as const)(
  'uses compact text for the approval card (%s)',
  (decision) => {
    render(<SecretApprovalCard request={request} decision={decision} />);

    const { bodySmall, footnote, subtitle } = darkTheme.typography;
    expect(screen.getByText('HTTP request')).toHaveStyle({ fontSize: bodySmall.fontSize });
    expect(screen.getByText('HEALTH_TOKEN')).toHaveStyle({ fontSize: bodySmall.fontSize });
    expect(screen.getByText('Doppler · example / stg')).toHaveStyle({
      fontSize: footnote.fontSize,
    });
    if (decision) {
      expect(screen.getByText('View request')).toHaveStyle({ fontSize: subtitle.fontSize });
      fireEvent.press(screen.getByRole('button', { name: 'View request' }));
    }
    expect(screen.getByText('GET staging.example.com/health')).toHaveStyle({
      fontSize: subtitle.fontSize,
    });
  },
);

// Pinned above the composer, the card grows with its request. If the buttons sat inside
// the scrolling body (or the body did not scroll), a long request would push "Allow once"
// below the screen edge, unreachable, while every other assertion here stays green.
it('keeps the decision buttons outside the scrolling request body', () => {
  render(
    <SecretApprovalCard
      request={{ ...request, input: { ...request.input, body: 'x'.repeat(20_000) } }}
      actions={{ allow: jest.fn(), deny: jest.fn(), deciding: false, disabled: false }}
    />,
  );

  const body = screen.getByTestId('secret-approval-body');
  expect(within(body).getByText('GET staging.example.com/health')).toBeTruthy();
  expect(within(body).queryByRole('button', { name: 'Allow once' })).toBeNull();
  expect(screen.getByRole('button', { name: 'Allow once' })).toBeTruthy();
});

it('leaves the answered transcript card unbounded', () => {
  render(<SecretApprovalCard request={request} decision="once" />);

  expect(screen.queryByTestId('secret-approval-body')).toBeNull();
});

it('does not nest a second scroll box inside the pinned body', () => {
  const view = render(
    <SecretApprovalCard
      request={request}
      actions={{ allow: jest.fn(), deny: jest.fn(), deciding: false, disabled: false }}
    />,
  );

  expect(view.UNSAFE_getAllByType(ScrollView)).toHaveLength(1);
});

// A line limit ends a long alias or host in "…", so the operator would approve a
// binding they cannot read in full; nothing else on screen would show it is cut.
it('never shortens the secret, its source or the destination', () => {
  const alias = 'STAGING_GOOGLE_AUTH_ID_FOR_THE_MOBILE_RELEASE_PIPELINE';
  const host = 'very-long-subdomain.api.appstoreconnect.apple.example.com';
  render(
    <SecretApprovalCard
      request={{
        ...request,
        input: { ...request.input, secretAlias: alias, url: `https://${host}/v1/apps` },
        secretSource: { project: 'example-project', config: 'stg_mobile_release' },
      }}
      decision="once"
    />,
  );

  for (const text of [alias, 'Doppler · example-project / stg_mobile_release', host]) {
    expect(screen.getByText(text).props.numberOfLines).toBeUndefined();
  }
});

// Without a line limit, a newline in an agent-supplied alias would start a line of its
// own that reads like another source or destination of the approval.
it('spells out line breaks inside a command binding instead of drawing extra lines', () => {
  render(
    <SecretApprovalCard
      request={{
        tool: 'verity_secret_run',
        input: {
          command: ['/usr/local/bin/release-tool-with-a-long-name', 'publish'],
          secrets: [{ secretAlias: 'TOKEN\nDoppler · other / prd', env: 'TOKEN' }],
        },
        secretSource: request.secretSource,
      }}
      decision="once"
    />,
  );

  const alias = screen.getByText('TOKEN<U+000A>Doppler · other / prd');
  expect(alias.props.numberOfLines).toBeUndefined();
  expect(screen.getByText('release-tool-with-a-long-name').props.numberOfLines).toBeUndefined();
});
