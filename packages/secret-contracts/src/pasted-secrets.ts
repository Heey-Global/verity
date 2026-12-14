/**
 * Recognises credentials a person pasted into a chat message, so the app can offer to
 * store them as a built-in secret before the agent sees them. It runs on the device
 * before sending; the Server does not check (decided 2026-12-13).
 *
 * `certain` formats carry a distinctive prefix or shape and justify asking before the
 * message goes out. `possible` matches are long random-looking strings: worth a hint,
 * never a hold, because hashes and IDs look alike.
 */

export type PastedSecretConfidence = 'certain' | 'possible';

export interface PastedSecret {
  /** Offset of the value in the text, in UTF-16 code units. */
  start: number;
  end: number;
  value: string;
  kind: string;
  /** What the value looks like, for a person: "Stripe live key". */
  label: string;
  confidence: PastedSecretConfidence;
  /** A name the value could be stored under; valid for a built-in secret. */
  suggestedName: string;
}

export interface PastedSecretFormat {
  kind: string;
  label: string;
  suggestedName: string;
  /** Global; the named group `value` marks the secret when the match carries more. */
  pattern: RegExp;
  /**
   * Builds a value of this format from random characters, so every format is
   * exercised by tests without a key-shaped literal in the sources.
   */
  example: (random: (length: number) => string) => string;
}

/** Ordered: where matches overlap, the earlier format wins. */
export const PASTED_SECRET_FORMATS: readonly PastedSecretFormat[] = [
  {
    kind: 'private-key',
    label: 'Private key',
    suggestedName: 'PRIVATE_KEY',
    pattern:
      /-----BEGIN [A-Z0-9 ]*PRIVATE KEY(?: BLOCK)?-----[\s\S]{0,16384}?-----END [A-Z0-9 ]*PRIVATE KEY(?: BLOCK)?-----/gu,
    example: (r) =>
      ['-----BEGIN ', 'PRIVATE KEY-----\n', r(64), '\n-----END ', 'PRIVATE KEY-----'].join(''),
  },
  {
    kind: 'url-credentials',
    label: 'URL with a password',
    suggestedName: 'DATABASE_URL',
    // Bounded scheme: an unbounded one rescans long dotted text from every word.
    pattern: /\b[a-z][a-z0-9+.-]{0,31}:\/\/[^\s:/@]+:[^\s/@]+@[^\s'"`<>)]+/giu,
    example: (r) => 'postgres://app:' + r(16) + '@db.example.com:5432/app',
  },
  {
    kind: 'stripe-live',
    label: 'Stripe live key',
    suggestedName: 'STRIPE_SECRET_KEY',
    pattern: /\b[rs]k_live_[A-Za-z0-9]{16,}/gu,
    example: (r) => 'sk_' + 'live_' + r(24),
  },
  {
    kind: 'stripe-test',
    label: 'Stripe test key',
    suggestedName: 'STRIPE_TEST_KEY',
    pattern: /\b[rs]k_test_[A-Za-z0-9]{16,}/gu,
    example: (r) => 'sk_' + 'test_' + r(24),
  },
  {
    kind: 'anthropic',
    label: 'Anthropic API key',
    suggestedName: 'ANTHROPIC_API_KEY',
    pattern: /\bsk-ant-[A-Za-z0-9_-]{20,}/gu,
    example: (r) => 'sk-' + 'ant-api03-' + r(40),
  },
  {
    kind: 'openai',
    label: 'OpenAI API key',
    suggestedName: 'OPENAI_API_KEY',
    pattern: /\bsk-(?:proj-|svcacct-)?[A-Za-z0-9_-]{20,}/gu,
    example: (r) => 'sk-' + 'proj-' + r(40),
  },
  {
    kind: 'github',
    label: 'GitHub token',
    suggestedName: 'GITHUB_TOKEN',
    pattern: /\b(?:gh[pousr]_[A-Za-z0-9]{36,}|github_pat_[A-Za-z0-9_]{22,})/gu,
    example: (r) => 'gh' + 'p_' + r(36),
  },
  {
    kind: 'gitlab',
    label: 'GitLab token',
    suggestedName: 'GITLAB_TOKEN',
    pattern: /\bglpat-[A-Za-z0-9_-]{20,}/gu,
    example: (r) => 'gl' + 'pat-' + r(20),
  },
  {
    kind: 'npm',
    label: 'npm token',
    suggestedName: 'NPM_TOKEN',
    pattern: /\bnpm_[A-Za-z0-9]{36}\b/gu,
    example: (r) => 'np' + 'm_' + r(36),
  },
  {
    kind: 'aws',
    label: 'AWS access key',
    suggestedName: 'AWS_ACCESS_KEY_ID',
    pattern: /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/gu,
    example: (r) => 'AK' + 'IA' + r(16).toUpperCase(),
  },
  {
    kind: 'slack',
    label: 'Slack token',
    suggestedName: 'SLACK_TOKEN',
    pattern: /\bxox[abposr]-[A-Za-z0-9-]{10,}/gu,
    example: (r) => 'xo' + 'xb-' + r(24),
  },
  {
    kind: 'doppler',
    label: 'Doppler token',
    suggestedName: 'DOPPLER_TOKEN',
    pattern: /\bdp\.(?:st|sa|ct|pt|scim|audit)\.[A-Za-z0-9._-]{16,}/gu,
    example: (r) => 'dp.' + 'st.' + r(40),
  },
  {
    kind: 'google',
    label: 'Google API key',
    suggestedName: 'GOOGLE_API_KEY',
    pattern: /\bAIza[0-9A-Za-z_-]{35}(?![0-9A-Za-z_-])/gu,
    example: (r) => 'AI' + 'za' + r(35),
  },
  {
    kind: 'jwt',
    label: 'Signed token (JWT)',
    suggestedName: 'JWT_TOKEN',
    pattern: /\beyJ[A-Za-z0-9_-]{8,}\.eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}/gu,
    example: (r) => 'ey' + 'J' + r(16) + '.ey' + 'J' + r(24) + '.' + r(32),
  },
  {
    kind: 'assignment',
    label: 'Password',
    suggestedName: 'PASSWORD',
    pattern:
      // A prefix is part of the key, so `.env` lines such as DB_PASSWORD=… match too.
      /(?<![A-Za-z0-9_-])(?<key>[A-Za-z0-9_-]{0,64}?(?:password|passwd|pwd|passphrase|secret|token|api[_-]?key|access[_-]?key|client[_-]?secret))["']?\s*[:=]\s*["']?(?<value>[^\s"'`]{8,})/giu,
    example: (r) => 'password=' + r(8) + '7!',
  },
];

const ASSIGNMENT_KEYWORD =
  /(?:client[_-]?secret|api[_-]?key|access[_-]?key|password|passwd|pwd|passphrase|secret|token)$/iu;

const ASSIGNMENT_NAMES: readonly [RegExp, string, string][] = [
  [/^(?:password|passwd|pwd|passphrase)$/iu, 'PASSWORD', 'Password'],
  [/^client[_-]?secret$/iu, 'CLIENT_SECRET', 'Client secret'],
  [/^api[_-]?key$/iu, 'API_KEY', 'API key'],
  [/^access[_-]?key$/iu, 'ACCESS_KEY', 'Access key'],
  [/^token$/iu, 'TOKEN', 'Token'],
  [/^secret$/iu, 'SECRET', 'Secret'],
];

/**
 * Characters of more than one class, so words and identifiers are not passwords. A
 * word joined by `-`, `_` or `.` (`my-auth-header`, `app.db.creds`) is a name, not
 * a password: it needs a digit, both cases, or another symbol.
 */
function mixesClasses(value: string): boolean {
  const classes = [/[a-z]/u, /[A-Z]/u, /[0-9]/u, /[^A-Za-z0-9]/u].filter((c) => c.test(value));
  return (
    classes.length >= 2 &&
    (/[0-9]/u.test(value) ||
      (/[a-z]/u.test(value) && /[A-Z]/u.test(value)) ||
      /[^A-Za-z0-9_.-]/u.test(value))
  );
}

/**
 * An assignment's right side that reads as code, not as a literal: a call, an
 * index, a template or variable, or a dotted reference such as `config.apiKey`.
 * Coding chats are full of these, and holding them would teach people to ignore
 * the question.
 */
function looksLikeCode(value: string, literal: boolean): boolean {
  return (
    /[()[\]{}<>]/u.test(value) ||
    /^[$%@]/u.test(value) ||
    // A bare identifier, letters only (`accessToken`) or ending a statement
    // (`newPassword1;`). Not where the value is a literal: quoted, or in a `.env` line.
    (!literal && (/^[A-Za-z_]+$/u.test(value) || /^[A-Za-z_]\w*[;,]$/u.test(value))) ||
    // A path, as in `PWD=/home/alice/proj2` from an environment dump.
    /^(?:~|\.{0,2})\//u.test(value) ||
    /^[A-Za-z_][\w]*(?:\.[A-Za-z_][\w]*)+[;,]?$/u.test(value)
  );
}

function entropyPerCharacter(value: string): number {
  const counts = new Map<string, number>();
  for (const character of value) counts.set(character, (counts.get(character) ?? 0) + 1);
  let entropy = 0;
  for (const count of counts.values()) {
    const p = count / value.length;
    entropy -= p * Math.log2(p);
  }
  return entropy;
}

const RANDOM_CANDIDATE = /[A-Za-z0-9+/_=-]{32,}/gu;
const NOT_A_SECRET = [
  /^[0-9a-f]+$/iu, // git SHAs and hex digests
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu,
  /^[a-z_-]+$/iu, // long identifiers without digits
];

function looksRandom(value: string): boolean {
  if (NOT_A_SECRET.some((pattern) => pattern.test(value))) return false;
  // Paths and URLs: more than one slash means structure, not randomness.
  if ((value.match(/\//gu) ?? []).length > 1) return false;
  const hasLower = /[a-z]/u.test(value);
  const hasUpper = /[A-Z]/u.test(value);
  const hasDigit = /[0-9]/u.test(value);
  if (!hasDigit || !(hasLower && hasUpper)) return false;
  return entropyPerCharacter(value) >= 4;
}

/**
 * `value` without the periods, commas and semicolons it ends in. A loop, not
 * `/[.,;]+$/`: that pattern retries from every punctuation mark of a long run.
 */
function withoutTrailingPunctuation(value: string): string {
  let end = value.length;
  while (end > 0 && '.,;'.includes(value[end - 1]!)) end -= 1;
  return value.slice(0, end);
}

/**
 * Whether spaces and then more text follow on the same line from `index`. A loop,
 * read in place: no copy of the rest of the text, and no pattern to backtrack.
 */
function sentenceGoesOn(text: string, index: number): boolean {
  let at = index;
  while (at < text.length && (text[at] === ' ' || text[at] === '\t')) at += 1;
  return at > index && at < text.length && !/\s/u.test(text[at]!);
}

/** Credentials in `text`, ordered by position, never overlapping. */
export function findPastedSecrets(text: string): PastedSecret[] {
  const found: PastedSecret[] = [];
  const overlaps = (start: number, end: number) =>
    found.some((hit) => start < hit.end && end > hit.start);

  for (const format of PASTED_SECRET_FORMATS) {
    for (const match of text.matchAll(format.pattern)) {
      let value = match.groups?.value ?? match[0];
      // A sentence's period or a list's comma is not part of the value. No token format
      // ends in one; a password may, so there only when the sentence goes on after it.
      const kept = withoutTrailingPunctuation(value);
      if (
        kept.length < value.length &&
        (format.kind !== 'assignment' || sentenceGoesOn(text, match.index + match[0].length))
      )
        value = kept;
      const start = match.index + match[0].lastIndexOf(value);
      const end = start + value.length;
      if (overlaps(start, end)) continue;
      // A real key mixes cases and digits; a kebab-case slug after `sk-` does not.
      if (
        (format.kind === 'openai' || format.kind === 'anthropic') &&
        !(/[0-9]/u.test(value) && /[a-z]/u.test(value) && /[A-Z]/u.test(value))
      )
        continue;
      let { label, suggestedName } = format;
      if (format.kind === 'assignment') {
        const key = match.groups?.key ?? '';
        const raw = match.groups?.value ?? '';
        const quoted = /["']$/u.test(match[0].slice(0, match[0].length - raw.length));
        const literal = quoted || /^[A-Z0-9_]+$/u.test(key);
        if (!mixesClasses(value) || looksLikeCode(value, literal)) continue;
        const keyword = ASSIGNMENT_KEYWORD.exec(key)?.[0] ?? '';
        const named = ASSIGNMENT_NAMES.find(([pattern]) => pattern.test(keyword));
        if (named) [, suggestedName, label] = named;
        // The key a `.env` line gives the value is the best name for the secret.
        if (/^[A-Za-z][A-Za-z0-9_-]*$/u.test(key))
          suggestedName = key.toUpperCase().replace(/-/gu, '_');
      }
      found.push({
        start,
        end,
        value,
        kind: format.kind,
        label,
        confidence: 'certain',
        suggestedName,
      });
    }
  }

  for (const match of text.matchAll(RANDOM_CANDIDATE)) {
    const value = match[0];
    const start = match.index;
    if (overlaps(start, start + value.length) || !looksRandom(value)) continue;
    found.push({
      start,
      end: start + value.length,
      value,
      kind: 'random',
      label: 'Random-looking value',
      confidence: 'possible',
      suggestedName: 'SECRET',
    });
  }

  return found.sort((a, b) => a.start - b.start);
}

/** `base`, or `base_2`, `base_3`, … when the name is taken. */
export function uniqueSecretName(base: string, taken: Iterable<string>): string {
  const names = new Set(taken);
  if (!names.has(base)) return base;
  for (let suffix = 2; ; suffix += 1) {
    const candidate = `${base}_${suffix}`;
    if (!names.has(candidate)) return candidate;
  }
}

/** How a stored secret is named in a message in place of its value. */
export function secretMention(name: string): string {
  return `secret \`${name}\``;
}

/**
 * Replaces every occurrence of `value` in `text` with the secret's name, so a value
 * pasted twice does not reach the agent through the second copy.
 */
export function replacePastedSecret(text: string, value: string, name: string): string {
  return text.split(value).join(secretMention(name));
}
