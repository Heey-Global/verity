// The card reads the approver's rights only when it offers a destination to remember.
jest.mock('../lib/client', () => ({ createVerityClient: jest.fn(() => null) }));
import { queryNativeHosts } from '../__tests__/support/nativeHosts';
import { fireEvent, render, screen, within } from '@testing-library/react-native';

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

it('shows all allowed choices with the exact request one tap away', async () => {
  const allow = jest.fn();
  const deny = jest.fn();
  await render(
    <SecretApprovalCard
      request={request}
      actions={{ allow, deny, deciding: false, disabled: false }}
    />,
  );

  expect(screen.getByText('staging.example.com')).toBeTruthy();
  expect(screen.getByText('From Doppler · example, stg')).toBeTruthy();
  expect(
    screen.getByText(
      'Verity signs in to staging.example.com for the agent. The agent sees the answer, never the secret.',
    ),
  ).toBeTruthy();
  // The three answers of every access card; a project-wide grant lives in settings now.
  expect(screen.queryByRole('button', { name: 'Allow in project for 30 days' })).toBeNull();
  await fireEvent.press(screen.getByRole('button', { name: 'Allow for this session' }));
  expect(allow.mock.calls).toEqual([['session']]);
  expect(deny).not.toHaveBeenCalled();
  // The exact request stays one tap away before the decision.
  expect(screen.queryByText('GET staging.example.com/health')).toBeNull();
  await fireEvent.press(screen.getByRole('button', { name: /^Show technical details/ }));
  expect(screen.getByText('GET staging.example.com/health')).toBeTruthy();
});

it('renders the answered card with the original binding and without approval controls', async () => {
  await render(<SecretApprovalCard request={request} decision="once" />);

  expect(screen.getByText('Allowed once')).toBeTruthy();
  // Folded, the card still names the secret it shared.
  expect(screen.getByText('HEALTH_TOKEN')).toBeTruthy();
  expect(screen.queryByText('From Doppler · example, stg')).toBeNull();
  await fireEvent.press(screen.getByRole('button', { name: /^Expand request/ }));
  expect(screen.getByText('HEALTH_TOKEN')).toBeTruthy();
  expect(screen.getByText('From Doppler · example, stg')).toBeTruthy();
  expect(screen.queryByText(/The agent sees the answer/)).toBeNull();
  expect(screen.queryByRole('button', { name: 'Allow once' })).toBeNull();
  expect(screen.getByText('GET staging.example.com/health')).toBeTruthy();
});

it('names the shared secrets when folded and the approval id when unfolded', async () => {
  await render(
    <SecretApprovalCard
      approvalId="065b7642-0000-4000-8000-000000000000"
      request={{
        tool: 'verity_secret_run',
        input: {
          command: ['/usr/local/bin/cluster-inspect', 'namespace', 'web'],
          secrets: [
            { secretAlias: 'KUBECONFIG', env: 'KUBECONFIG_FILE', injection: 'file' },
            { secretAlias: 'TAILNET_KEY', env: 'TAILNET_FILE', injection: 'file' },
          ],
        },
      }}
      decision="session"
    />,
  );

  expect(screen.getByText('/usr/local/bin/cluster-inspect namespace web')).toBeTruthy();
  expect(screen.getByText('KUBECONFIG, TAILNET_KEY')).toBeTruthy();
  expect(screen.queryByText(/Approval ID/)).toBeNull();
  await fireEvent.press(screen.getByRole('button', { name: /^Expand request/ }));
  expect(screen.getByText('Approval ID 065b7642-0000-4000-8000-000000000000')).toBeTruthy();
});

it('shows the full command and the plaintext hint before approval', async () => {
  await render(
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

  expect(screen.getByText('gh api rate_limit')).toBeTruthy();
  // Renamed in the environment, so the mapping is spelled out.
  expect(screen.getByText('GITHUB_TOKEN as GH_TOKEN')).toBeTruthy();
  expect(screen.getByText('The program gets the secret itself, not just the result.')).toBeTruthy();
  await fireEvent.press(screen.getByRole('button', { name: /^Show technical details/ }));
  expect(screen.getByText('GITHUB_TOKEN as GH_TOKEN')).toBeTruthy();
  expect(screen.getByText('"gh" "api" "rate_limit"')).toBeTruthy();
});

// Plain words would hide where one argument ends: `rm "a b"` must not read as `rm a b`.
it('keeps quotes when an argument could blur into the next', async () => {
  await render(
    <SecretApprovalCard
      request={{
        tool: 'verity_secret_run',
        input: {
          command: ['deploy', 'release notes'],
          secrets: [{ secretAlias: 'API_KEY', env: 'API_KEY' }],
        },
      }}
    />,
  );

  expect(screen.getByText('"deploy" "release notes"')).toBeTruthy();
  await render(
    <SecretApprovalCard
      request={{
        tool: 'verity_secret_run',
        input: {
          command: ['deploy', 'release\u3164notes'],
          secrets: [{ secretAlias: 'API_KEY', env: 'API_KEY' }],
        },
      }}
    />,
  );
  expect(screen.getByText('"deploy" "release\u3164notes"')).toBeTruthy();
});

// The command is the line the person approves; a reordering control in an argument
// must not make it read as a different command.
it('spells out reordering controls in a quoted command', async () => {
  await render(
    <SecretApprovalCard
      request={{
        tool: 'verity_secret_run',
        input: {
          command: ['deploy', 'safe\u202Etxt.sh'],
          secrets: [{ secretAlias: 'API_KEY', env: 'API_KEY' }],
        },
      }}
    />,
  );

  expect(screen.queryByText(/\u202E/)).toBeNull();
  expect(screen.getByText(/deploy/).props.children).toContain('U+202E');
  // Same name in the environment: an "API_KEY as API_KEY" line would say nothing.
  expect(screen.queryByText('API_KEY as API_KEY')).toBeNull();
});

it.each([
  [{ project: '', config: '', builtin: true as const }, 'Stored in Verity'],
  [
    { project: 'events', config: 'prd', builtin: true as const },
    'Stored in Verity and from Doppler · events, prd',
  ],
  [{ project: 'a/dev, b/prd', config: '' }, 'From Doppler · a/dev, b/prd'],
])('names where the secret comes from before the decision (%j)', async (secretSource, label) => {
  await render(
    <SecretApprovalCard
      request={{ ...request, secretSource }}
      actions={{ allow: jest.fn(), deny: jest.fn(), deciding: false, disabled: false }}
    />,
  );

  expect(screen.getByText(label)).toBeTruthy();
});

// Doppler used to be the only source, so an unknown one read as Doppler. With secrets
// stored in Verity that guess can be wrong; an unknown source is left unnamed.
it('does not guess a source it was not told', async () => {
  const { secretSource: _omitted, ...withoutSource } = request;
  await render(<SecretApprovalCard request={withoutSource} />);

  expect(screen.queryByText(/Doppler|Stored in Verity/)).toBeNull();
});

it.each([undefined, 'once'] as const)(
  'uses compact text for the approval card (%s)',
  async (decision) => {
    await render(<SecretApprovalCard request={request} decision={decision} />);

    if (decision) await fireEvent.press(screen.getByRole('button', { name: /^Expand request/ }));
    const { bodySmall, footnote, subtitle } = darkTheme.typography;
    // The shared approval head: the question as its title, the kind and host under it.
    expect(screen.getByRole('header', { name: 'Use secret HEALTH_TOKEN?' })).toBeTruthy();
    expect(screen.getByText('Web request · staging.example.com')).toBeTruthy();
    expect(screen.getByText('HEALTH_TOKEN')).toHaveStyle({ fontSize: bodySmall.fontSize });
    expect(screen.getByText('From Doppler · example, stg')).toHaveStyle({
      fontSize: footnote.fontSize,
    });
    if (!decision)
      expect(screen.getByText('Show technical details')).toHaveStyle({
        fontSize: subtitle.fontSize,
      });
    if (!decision)
      await fireEvent.press(screen.getByRole('button', { name: /^Show technical details/ }));
    expect(screen.getByText('GET staging.example.com/health')).toHaveStyle({
      fontSize: subtitle.fontSize,
    });
  },
);

// Pinned above the composer, the card grows with its request. If the buttons sat inside
// the scrolling body (or the body did not scroll), a long request would push "Allow once"
// below the screen edge, unreachable, while every other assertion here stays green.
it('keeps the decision buttons outside the scrolling request body', async () => {
  await render(
    <SecretApprovalCard
      request={{ ...request, input: { ...request.input, body: 'x'.repeat(20_000) } }}
      actions={{ allow: jest.fn(), deny: jest.fn(), deciding: false, disabled: false }}
    />,
  );

  await fireEvent.press(screen.getByRole('button', { name: /^Show technical details/ }));
  const body = screen.getByTestId('secret-approval-body');
  expect(within(body).getByText('GET staging.example.com/health')).toBeTruthy();
  expect(within(body).queryByRole('button', { name: 'Allow once' })).toBeNull();
  expect(screen.getByRole('button', { name: 'Allow once' })).toBeTruthy();
});

it('leaves the answered transcript card unbounded', async () => {
  await render(<SecretApprovalCard request={request} decision="once" />);

  expect(screen.queryByTestId('secret-approval-body')).toBeNull();
});

it('does not nest a second scroll box inside the pinned body', async () => {
  const view = await render(
    <SecretApprovalCard
      request={request}
      actions={{ allow: jest.fn(), deny: jest.fn(), deciding: false, disabled: false }}
    />,
  );

  expect(queryNativeHosts(view, 'RCTScrollView')).toHaveLength(1);
});

// A line limit ends a long alias or host in "…", so the operator would approve a
// binding they cannot read in full; nothing else on screen would show it is cut.
it('never shortens the secret, its source or the destination', async () => {
  const alias = 'STAGING_GOOGLE_AUTH_ID_FOR_THE_MOBILE_RELEASE_PIPELINE';
  const host = 'very-long-subdomain.api.appstoreconnect.apple.example.com';
  await render(
    <SecretApprovalCard
      request={{
        ...request,
        input: { ...request.input, secretAlias: alias, url: `https://${host}/v1/apps` },
        secretSource: { project: 'example-project', config: 'stg_mobile_release' },
      }}
      decision="once"
    />,
  );

  await fireEvent.press(screen.getByRole('button', { name: /^Expand request/ }));
  for (const text of [alias, 'From Doppler · example-project, stg_mobile_release', host]) {
    expect(screen.getByText(text).props.numberOfLines).toBeUndefined();
  }
});

// Without a line limit, a newline in an agent-supplied alias would start a line of its
// own that reads like another source or destination of the approval.
it('spells out line breaks inside a command binding instead of drawing extra lines', async () => {
  await render(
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

  await fireEvent.press(screen.getByRole('button', { name: /^Expand request/ }));
  const alias = screen.getByText('TOKEN<U+000A>Doppler · other / prd as TOKEN');
  expect(alias.props.numberOfLines).toBeUndefined();
  expect(
    screen.getByText('/usr/local/bin/release-tool-with-a-long-name publish').props.numberOfLines,
  ).toBeUndefined();
});

const run = (secretDelivery: unknown) => ({
  tool: 'verity_secret_run',
  input: {
    command: ['npm', 'run', 'sync'],
    secrets: [
      { secretAlias: 'STRIPE_SECRET_KEY', env: 'STRIPE_SECRET_KEY' },
      { secretAlias: 'DATABASE_PASSWORD', env: 'PGPASSWORD' },
    ],
    secretDelivery,
  },
});
const stripePlaceholder = {
  reference: 'STRIPE_SECRET_KEY',
  delivery: 'placeholder',
  destinations: ['api.stripe.com'],
};

it('shows where a placeholder goes and keeps the reusable choices', async () => {
  const allow = jest.fn();
  await render(
    <SecretApprovalCard
      request={run([
        stripePlaceholder,
        {
          reference: 'DATABASE_PASSWORD',
          delivery: 'placeholder',
          destinations: ['db.example.com'],
        },
      ])}
      actions={{ allow, deny: jest.fn(), deciding: false, disabled: false }}
    />,
  );

  expect(screen.getByText('Placeholder → api.stripe.com')).toBeTruthy();
  expect(screen.getByText('Placeholder → db.example.com')).toBeTruthy();
  // Placeholders never reach the program as the value, so the plaintext hint would lie.
  expect(screen.queryByText(/gets the secret itself/)).toBeNull();
  expect(screen.queryByText('Plaintext access')).toBeNull();
  await fireEvent.press(screen.getByRole('button', { name: 'Allow for this session' }));
  expect(allow).toHaveBeenCalledWith('session');
});

// Allowing plaintext through the ordinary answer would reach the Server without the
// acknowledgement, so later plaintext would be covered without the warning.
it('allows plaintext once or for this session, only with the acknowledgement', async () => {
  const allow = jest.fn();
  const allowPlaintext = jest.fn();
  await render(
    <SecretApprovalCard
      request={run([
        stripePlaceholder,
        { reference: 'DATABASE_PASSWORD', delivery: 'plaintext', reason: 'no_destinations' },
      ])}
      actions={{ allow, allowPlaintext, deny: jest.fn(), deciding: false, disabled: false }}
    />,
  );

  expect(screen.getByText('Placeholder → api.stripe.com')).toBeTruthy();
  expect(screen.getByText('DATABASE_PASSWORD as PGPASSWORD')).toBeTruthy();
  expect(
    within(screen.getByTestId('secret-approval-body')).queryByText(
      'DATABASE_PASSWORD as PGPASSWORD',
    ),
  ).toBeNull();
  expect(screen.getByText(/Direct access · Can be read/)).toBeTruthy();
  expect(screen.getByText(/The program can read the credential/)).toBeTruthy();
  expect(
    within(screen.getByTestId('secret-approval-body')).queryByText(/The program can read/),
  ).toBeNull();
  await fireEvent.press(screen.getByRole('button', { name: /^Show technical details/ }));
  expect(screen.getByText(/DATABASE_PASSWORD · This secret has no destinations/)).toBeTruthy();
  expect(screen.queryByRole('button', { name: 'Allow in project for 30 days' })).toBeNull();
  await fireEvent.press(screen.getByRole('button', { name: 'Allow for this session' }));
  expect(allowPlaintext.mock.calls).toEqual([['session']]);
  expect(allow).not.toHaveBeenCalled();
});

it('names why the agent gets plaintext for a secret with destinations', async () => {
  await render(
    <SecretApprovalCard
      request={run([
        { reference: 'STRIPE_SECRET_KEY', delivery: 'plaintext', reason: 'requested' },
        {
          reference: 'DATABASE_PASSWORD',
          delivery: 'placeholder',
          destinations: ['db.example.com'],
        },
      ])}
      actions={{ allow: jest.fn(), deny: jest.fn(), deciding: false, disabled: false }}
    />,
  );

  expect(screen.getByText(/Direct access requested despite destination/)).toBeTruthy();
  await fireEvent.press(screen.getByRole('button', { name: /^Show technical details/ }));
  expect(
    screen.getByText(/STRIPE_SECRET_KEY · The agent requested plaintext even though/),
  ).toBeTruthy();
  // A caller that cannot send the acknowledgement cannot allow plaintext at all.
  expect(screen.getByRole('button', { name: 'Allow once' })).toBeDisabled();
  expect(screen.getByRole('button', { name: 'Allow for this session' })).toBeDisabled();
});

// Read as absent, a report this app cannot parse would drop the plaintext warning it may
// carry and offer the reusable choices for a value that goes out in plaintext.
it('cannot allow a command whose delivery it cannot read', async () => {
  const allow = jest.fn();
  await render(
    <SecretApprovalCard
      request={run([stripePlaceholder])}
      actions={{ allow, allowPlaintext: allow, deny: jest.fn(), deciding: false, disabled: false }}
    />,
  );

  expect(screen.getByText('Update the app')).toBeTruthy();
  expect(screen.getByRole('button', { name: 'Allow once' })).toBeDisabled();
  expect(screen.getByRole('button', { name: 'Allow for this session' })).toBeDisabled();
  expect(screen.queryByText(/gets the secret itself/)).toBeNull();
});

it.each([
  [{ project: '', config: '', builtin: true }, 'Stored in Verity'],
  [request.secretSource, 'From Doppler · example, stg'],
] as const)(
  'groups matching direct access from %j and resets after a decision',
  async (secretSource, label) => {
    const example = run(
      ['STRIPE_SECRET_KEY', 'DATABASE_PASSWORD'].map((reference) => ({
        reference,
        delivery: 'plaintext',
        reason: 'no_destinations',
      })),
    );
    example.input.command = [
      '/project/scripts/maintenance/sync-database',
      'verify',
      'production',
      '--dry-run',
    ];
    const req = { ...example, secretSource };
    const allow = jest.fn();
    const allowPlaintext = jest.fn();
    const view = await render(
      <SecretApprovalCard
        request={req}
        actions={{ allow, allowPlaintext, deny: jest.fn(), disabled: false, deciding: false }}
      />,
    );
    expect(screen.getByText(label)).toBeTruthy();
    expect(screen.getByText('STRIPE_SECRET_KEY\nDATABASE_PASSWORD as PGPASSWORD')).toBeTruthy();
    expect(screen.getByText('The program can read both credentials and keep a copy.')).toBeTruthy();
    expect(
      screen.getByRole('button', {
        name: /maintenance\/sync-database verify production --dry-run/,
      }),
    ).toBeTruthy();
    await fireEvent.press(screen.getByRole('button', { name: /^Show technical details/ }));
    expect(screen.getByText(/maintenance.*"--dry-run"/)).toBeTruthy();
    await fireEvent.press(screen.getByRole('button', { name: 'Allow once' }));
    expect(allowPlaintext.mock.calls).toEqual([[]]);
    expect(allow).not.toHaveBeenCalled();
    await view.rerender(<SecretApprovalCard request={req} decision="once" />);
    expect(screen.queryByText(label)).toBeNull();
    await fireEvent.press(screen.getByRole('button', { name: /^Expand request/ }));
    expect(screen.getByText(label)).toBeTruthy();
  },
);
