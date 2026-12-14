import { OPENCODE_EGRESS_PLACEHOLDER } from '@verity/vault';
import { expect, it } from 'vitest';
import { openCodeSettingsConfig } from './opencode-sandbox-config.js';
import { validOpenCodeGatewayConfig } from './preview-artifact-validation.js';

const model = 'vendor/model';
const first = '00000000-0000-0000-0000-000000000001';
const second = '00000000-0000-0000-0000-000000000002';

it('gives accounts with the same model separate gateway placeholders', () => {
  const config = openCodeSettingsConfig(undefined, 1234, [
    { id: first, baseUrl: 'https://first.example/v1', models: model },
    { id: second, baseUrl: 'https://second.example/v1', models: model },
  ]);
  expect(config).toBeDefined();
  expect(validOpenCodeGatewayConfig(config!)).toBe(true);
  expect(JSON.parse(config!).provider).toMatchObject({
    [`verity-${first}`]: {
      options: { apiKey: `${OPENCODE_EGRESS_PLACEHOLDER}.${first}` },
      models: { [model]: { name: model } },
    },
    [`verity-${second}`]: {
      options: { apiKey: `${OPENCODE_EGRESS_PLACEHOLDER}.${second}` },
      models: { [model]: { name: model } },
    },
  });
  // An original sandbox cannot use a named account via the old unqualified model.
  expect(JSON.parse(config!).provider.verity).toBeUndefined();
  expect(config).not.toContain('example/v1');
  expect(
    validOpenCodeGatewayConfig(
      config!.replace(
        `${OPENCODE_EGRESS_PLACEHOLDER}.${first}`,
        `${OPENCODE_EGRESS_PLACEHOLDER}.${second}`,
      ),
    ),
  ).toBe(false);
});

it('does not reassign the legacy alias when the default account has no models', () => {
  const config = openCodeSettingsConfig(
    undefined,
    1234,
    [
      { id: first, baseUrl: 'https://first.example/v1', models: null },
      { id: second, baseUrl: 'https://second.example/v1', models: model },
    ],
    true,
  );
  expect(JSON.parse(config!).provider).toMatchObject({
    [`verity-${second}`]: { models: { [model]: { name: model } } },
  });
  expect(JSON.parse(config!).provider.verity).toBeUndefined();
});
