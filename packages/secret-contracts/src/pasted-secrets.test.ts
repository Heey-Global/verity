import { describe, expect, it } from 'vitest';
import {
  PASTED_SECRET_FORMATS,
  findPastedSecrets,
  replacePastedSecret,
  uniqueSecretName,
} from './pasted-secrets.js';
import { safeSecretNameSchema } from './safe-storage.js';

const ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789';
let seed = 7;
/** Deterministic, and mixes upper, lower and digits like a real key. */
function random(length: number): string {
  let out = 'aZ3';
  while (out.length < length) {
    seed = (seed * 1_103_515_245 + 12_345) % 2_147_483_648;
    out += ALPHABET[seed % ALPHABET.length];
  }
  return out.slice(0, length);
}

describe('pasted secrets', () => {
  // Derived from the format list: a format added without a working pattern fails here.
  it.each(PASTED_SECRET_FORMATS.map((format) => [format.kind, format] as const))(
    'recognises a %s inside a sentence',
    (_kind, format) => {
      const value = format.example(random);
      const text = `Please use ${value} for the deploy.`;
      const [hit, ...rest] = findPastedSecrets(text);
      expect(rest).toEqual([]);
      expect(hit).toMatchObject({ kind: format.kind, confidence: 'certain' });
      expect(text.slice(hit!.start, hit!.end)).toBe(hit!.value);
      expect(value.endsWith(hit!.value)).toBe(true);
      expect(safeSecretNameSchema.safeParse(hit!.suggestedName).success).toBe(true);
    },
  );

  it.each([
    ['a git SHA', 'Revert 9f0214614333156630629d00604ca2217fa76c28 please'],
    ['a UUID', 'Session 1dd995a3-f783-4f35-a0d9-bc1c5ac6c018 is stuck'],
    [
      'a sha256 digest',
      'sha256:' + 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855',
    ],
    ['a path', 'See packages/secret-contracts/src/pasted-secrets.test.ts for details'],
    [
      'a long identifier',
      'Rename createSafeDecoyKeeperWithoutApprovalDevices to something shorter',
    ],
    ['a type annotation', 'The field is `token: string | undefined` in the schema'],
    ['a stored secret mention', 'Use secret `STRIPE_SECRET_KEY` for the request'],
    ['a reference to config', 'const client = new Stripe({ apiKey: config.apiKey });'],
    ['an environment lookup', 'token = os.environ["GITHUB_TOKEN"]'],
    ['an environment variable', 'token: process.env.GITHUB_TOKEN2'],
    ['a template', 'password=${DB_PASSWORD} in the compose file'],
    ['a shell variable', 'export API_KEY=$STRIPE_KEY_2'],
    ['a call', 'secret = getSecret(user1)'],
    ['an identifier', 'const client = connect({ token: accessToken })'],
    ['a longer identifier', 'apiKey = apiKeyFromEnv'],
    ['a statement', 'password = newPassword1;'],
    ['a declaration', 'const token = userToken2;'],
    ['a slug after sk-ant-', 'Rename sk-ant-onboarding-checklist-banner to something shorter'],
    ['a working directory', 'PWD=/home/alice/proj2\nSHELL=/bin/zsh'],
    ['a slug after sk-', 'Rename sk-onboarding-checklist-banner to something shorter'],
    ['a hyphenated name', 'Set token: my-auth-header on the proxy'],
    ['a dotted name', 'secret: app.db.creds is mounted read-only'],
    ['prose', 'Can you set up the password reset page and check the token expiry?'],
  ])('ignores %s', (_label, text) => {
    expect(findPastedSecrets(text)).toEqual([]);
  });

  it('only hints at a random-looking value it cannot name', () => {
    const value = random(40);
    expect(findPastedSecrets(`key ${value}`)).toEqual([
      expect.objectContaining({ value, confidence: 'possible', kind: 'random' }),
    ]);
  });

  it('names a password by the word in front of it and keeps only the value', () => {
    const value = random(12) + '#';
    const [hit] = findPastedSecrets(`client_secret: "${value}"`);
    expect(hit).toMatchObject({ value, suggestedName: 'CLIENT_SECRET', label: 'Client secret' });
  });

  it.each([
    ['a password', (v: string) => `The DB password=${v}. It rotates monthly.`],
    ['a Doppler token', (v: string) => `Use ${'dp.' + 'st.'}${v + random(30)}.`],
    [
      'a URL',
      (v: string) => `Connect to postgres://app:${v}@db.example.com:5432/app, then migrate.`,
    ],
  ])('leaves the punctuation after %s in the sentence', (_label, sentence) => {
    const secret = random(12) + '7';
    const [hit] = findPastedSecrets(sentence(secret));
    expect(hit!.value.endsWith('.') || hit!.value.endsWith(',')).toBe(false);
    expect(hit!.value).toContain(secret);
  });

  it.each([';', '.'])('keeps a .env password that ends in %s whole', (mark) => {
    const value = random(12) + '7' + mark;
    const [hit] = findPastedSecrets(`DB_PASSWORD=${value}\nPORT=5432`);
    expect(hit!.value).toBe(value);
  });

  // Pasting a `.env` file is the usual way a password reaches a chat.
  it.each([
    ['DB_PASSWORD', 'Password'],
    ['STRIPE_API_KEY', 'API key'],
    ['access_token', 'Token'],
    ['smtp-pass-token', 'Token'],
  ])('holds a .env line for %s and names the secret after it', (key, label) => {
    const value = random(16) + '9';
    const [hit, ...rest] = findPastedSecrets(`HOST=db.internal\n${key}=${value}\nPORT=5432`);
    expect(rest).toEqual([]);
    expect(hit).toMatchObject({ value, kind: 'assignment', confidence: 'certain', label });
    expect(hit!.suggestedName).toBe(key.toUpperCase().replace(/-/gu, '_'));
    expect(safeSecretNameSchema.safeParse(hit!.suggestedName).success).toBe(true);
  });

  // Checked on every keystroke: a pattern that rescans from each word turns a long
  // pasted log into seconds of frozen typing (12 s for this text before the bounds).
  it.each([
    ['dotted text', 'a.b-c.d-e.'.repeat(20_000)],
    ['hyphenated text', 'a-b_c-'.repeat(33_000)],
    ['tabs after a value', 'password=Ab1cD2eF3.' + '\t'.repeat(200_000) + '!'],
    ['a run of commas inside a value', 'token=' + 'Ab1' + ','.repeat(200_000) + 'Z9'],
  ])('scans 200 kB of %s in linear time', (_label, text) => {
    const started = Date.now();
    findPastedSecrets(text);
    expect(Date.now() - started).toBeLessThan(3_000);
  });

  it.each([
    ['a .env line', 'DB_PASSWORD=CorrectHorse'],
    ['a quoted value', 'password: "CorrectHorse"'],
  ])('holds a letters-only password in %s', (_label, text) => {
    expect(findPastedSecrets(text)).toEqual([
      expect.objectContaining({ value: 'CorrectHorse', kind: 'assignment' }),
    ]);
  });

  it('holds a password in pasted JSON and keeps only the value', () => {
    const value = random(10) + '7!';
    const [hit, ...rest] = findPastedSecrets(`{"user": "app", "password": "${value}"}`);
    expect(rest).toEqual([]);
    expect(hit).toMatchObject({ value, kind: 'assignment', suggestedName: 'PASSWORD' });
  });

  it('reports overlapping shapes once, under the more specific format', () => {
    const value = 'sk-' + 'ant-api03-' + random(40);
    expect(findPastedSecrets(value).map((hit) => hit.kind)).toEqual(['anthropic']);
  });

  it('replaces every copy of the value with the name', () => {
    const value = 'gh' + 'p_' + random(36);
    expect(replacePastedSecret(`${value} and again ${value}`, value, 'GITHUB_TOKEN')).toBe(
      'secret `GITHUB_TOKEN` and again secret `GITHUB_TOKEN`',
    );
  });

  it('suggests a free name', () => {
    expect(uniqueSecretName('GITHUB_TOKEN', [])).toBe('GITHUB_TOKEN');
    expect(uniqueSecretName('GITHUB_TOKEN', ['GITHUB_TOKEN', 'GITHUB_TOKEN_2'])).toBe(
      'GITHUB_TOKEN_3',
    );
  });
});
