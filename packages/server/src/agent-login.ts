import { spawn, spawnSync, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { stopLoginProcess } from './agent-login-process.js';
import type { VeritySettingsPatch } from '@verity/store';

type AgentLoginProvider = 'claude' | 'codex';
type AgentLoginStatus = 'starting' | 'ready' | 'waiting' | 'complete' | 'failed';

export interface AgentLoginPublic {
  sessionId: string;
  provider: AgentLoginProvider;
  status: AgentLoginStatus;
  verificationUri: string | null;
  userCode: string | null;
  needsCode: boolean;
  configured: boolean;
  message: string | null;
}

export interface AgentLoginService {
  /** `owner` makes the login a person's own (ADR 0023 §3): only that person can
   *  read or finish it, and it is stored as their connection. Without one it is
   *  the instance login, stored in the instance settings. */
  start(
    provider: AgentLoginProvider,
    owner?: string,
    target?: AgentLoginTarget,
  ): Promise<AgentLoginPublic>;
  get(sessionId: string, requester?: string): Promise<AgentLoginPublic>;
  submitCode(sessionId: string, code: string, requester?: string): Promise<AgentLoginPublic>;
  close(): void | Promise<void>;
}

/**
 * Where a person's finished login goes (ADR 0023 §3a): another account of
 * theirs, a new sign-in of one account they already have, or for an
 * administrator a managed account. Without a target
 * it replaces their default account, as before accounts existed.
 */
export type AgentLoginTarget =
  | { kind: 'add' }
  | { kind: 'replace'; connectionId: string }
  /** An administrator's sign-in of a new managed account, or of one again. */
  | { kind: 'managed'; connectionId?: string };

export type AgentLoginSettingsUpdater = (patch: VeritySettingsPatch) => Promise<void>;

interface LoginSession {
  id: string;
  /** The person whose own login this is; undefined for the instance login. */
  owner: string | undefined;
  target: AgentLoginTarget | undefined;
  provider: AgentLoginProvider;
  status: AgentLoginStatus;
  verificationUri: string | null;
  userCode: string | null;
  needsCode: boolean;
  configured: boolean;
  message: string | null;
  dir: string;
  home: string;
  transcriptPath: string;
  child: ChildProcessWithoutNullStreams | null;
  output: string;
  cleanupTimer: NodeJS.Timeout;
  submitTimer: NodeJS.Timeout | null;
  cleanupDone: Promise<void> | null;
}

const MAX_OUTPUT_CHARS = 48_000;
const SESSION_TTL_MS = 20 * 60 * 1000;
const CLAUDE_CODE_SUBMIT_TIMEOUT_MS = 90 * 1000;
const CODEX_DEVICE_URL = 'https://auth.openai.com/codex/device';

const CLAUDE_EXPECT_SCRIPT = String.raw`log_user 1
set timeout -1

if {[info exists env(VERITY_AGENT_LOGIN_TRANSCRIPT)]} {
  log_file -a $env(VERITY_AGENT_LOGIN_TRANSCRIPT)
}

# Expect owns the PTY child even if Node begins cleanup while spawn is running.
trap {
  # Let Node terminate the child without handing it a signal handler that can fork.
  catch wait
  exit 143
} SIGTERM

spawn claude auth login --claudeai

expect {
  -re {Paste.*code.*here.*if.*prompted.*>} {}
  eof {
    catch wait result
    if {[llength $result] >= 4} { exit [lindex $result 3] }
    exit 1
  }
}

if {[gets stdin code] < 0 || [string trim $code] eq ""} {
  puts stderr "missing Claude setup code from Verity app"
  exit 1
}

send -- "$code\r"
after 250
send -- "\r"
after 750
send -- "\004"

expect {
  eof {
    catch wait result
    if {[llength $result] >= 4} { exit [lindex $result 3] }
    exit 0
  }
}`;

function stripAnsi(value: string): string {
  const esc = String.fromCharCode(27);
  const bel = String.fromCharCode(7);
  return (
    value
      // OSC sequences, ended by BEL or ESC \. Claude Code prints its sign-in URL
      // as an OSC 8 hyperlink whose target repeats the visible text; left in,
      // target and text read as one URL with a corrupted state parameter. One
      // still unterminated at the end of the output is dropped too, so a read
      // that stops inside the target cannot offer a cut-off URL.
      .replace(new RegExp(`${esc}\\][^${bel}${esc}]*(?:${bel}|${esc}\\\\|$)`, 'g'), '')
      .replace(new RegExp(esc + '\\[[0-?]*[ -/]*[@-~]', 'g'), '')
      .replace(new RegExp(esc + '[=>]', 'g'), '')
  );
}

function cleanOutput(value: string): string {
  return stripAnsi(value)
    .replace(/\r+\n/g, '\n')
    .replace(/\r/g, '\n')
    .replace(/\n{3,}/g, '\n\n');
}

function isMoreCompleteUrl(candidate: string, current: string | null): boolean {
  if (current === null) return true;
  if (candidate === current) return false;
  if (candidate.length <= current.length) return false;
  if (candidate.startsWith(current)) return true;
  const currentUrl = new URL(current);
  const candidateUrl = new URL(candidate);
  return (
    currentUrl.origin === candidateUrl.origin &&
    currentUrl.pathname === candidateUrl.pathname &&
    !currentUrl.searchParams.has('redirect_uri') &&
    candidateUrl.searchParams.has('redirect_uri')
  );
}

/** `terminated` is false while the URL may still be arriving: nothing follows it yet. */
function extractFirstUrl(output: string): { url: string; terminated: boolean } | null {
  const lines = cleanOutput(output).split('\n');
  for (let i = 0; i < lines.length; i += 1) {
    const index = lines[i]?.indexOf('https://') ?? -1;
    if (index < 0) continue;
    let url = lines[i]!.slice(index).trim();
    let terminated = false;
    for (let j = i + 1; j < lines.length; j += 1) {
      const part = lines[j]!.trim();
      if (part.length === 0 || /^[A-Za-z][A-Za-z ]+:/.test(part) || part.includes(' ')) {
        terminated = true;
        break;
      }
      url += part;
    }
    return { url, terminated };
  }
  return null;
}

function extractCodexCode(output: string): string | null {
  return cleanOutput(output).match(/\b[A-Z0-9]{4}-[A-Z0-9]{5}\b/)?.[0] ?? null;
}

/**
 * Claude Code 2.1.332 shortens the sign-in link to
 * `https://claude.ai/oauth/authorize?<scope bits><code_challenge>` unless
 * CLAUDE_CODE_FULL_SIGN_IN_LINK is set. Verity sets it, but a CLI that ignores
 * it must not leave the person stuck at "Starting the sign-in".
 */
function isShortClaudeLoginUrl(value: string): boolean {
  try {
    const url = new URL(value);
    return (
      url.protocol === 'https:' &&
      url.hostname === 'claude.ai' &&
      url.pathname === '/oauth/authorize' &&
      /^\?[A-Za-z0-9_-]{44,}(?:&|$)/.test(url.search)
    );
  } catch {
    return false;
  }
}

function isClaudeLoginUrlReady(value: string | null): boolean {
  if (!value) return false;
  if (isShortClaudeLoginUrl(value)) return true;
  try {
    const url = new URL(value);
    return (
      url.hostname === 'claude.com' &&
      url.pathname === '/cai/oauth/authorize' &&
      url.searchParams.get('code') === 'true' &&
      url.searchParams.has('redirect_uri') &&
      url.searchParams.has('code_challenge') &&
      url.searchParams.has('state')
    );
  } catch {
    return false;
  }
}

function commandAvailable(command: string): boolean {
  return spawnSync('sh', ['-c', `command -v ${command}`], { stdio: 'ignore' }).status === 0;
}

function agentLoginBaseEnv(): NodeJS.ProcessEnv {
  const allowed = new Set([
    'PATH',
    'LANG',
    'LC_ALL',
    'LC_CTYPE',
    'TERM',
    'TMPDIR',
    'TZ',
    // Test fixture control only; production does not set it.
    'VERITY_FAKE_AGENT_LOGIN_MODE',
  ]);
  return Object.fromEntries(Object.entries(process.env).filter(([key]) => allowed.has(key)));
}

function readCodexAuthJson(session: LoginSession): string | null {
  const paths = [join(session.home, '.codex', 'auth.json'), join(session.home, 'auth.json')];
  for (const file of paths) {
    if (!existsSync(file)) continue;
    const value = readFileSync(file, 'utf8').trim();
    if (value.length > 0) return value;
  }
  return null;
}

function readClaudeCredentialsJson(session: LoginSession): string | null {
  const files = [
    join(session.home, '.claude', '.credentials.json'),
    join(session.home, '.claude', 'credentials.json'),
  ];
  for (const file of files) {
    if (!existsSync(file)) continue;
    const value = readFileSync(file, 'utf8').trim();
    if (value.length === 0) continue;
    try {
      JSON.parse(value);
    } catch {
      continue;
    }
    return value;
  }
  return null;
}

function toPublic(session: LoginSession): AgentLoginPublic {
  const verificationUri =
    session.provider === 'claude' && !isClaudeLoginUrlReady(session.verificationUri)
      ? null
      : session.verificationUri;
  return {
    sessionId: session.id,
    provider: session.provider,
    status: session.status,
    verificationUri,
    userCode: session.userCode,
    needsCode: session.needsCode,
    configured: session.configured,
    message: session.message,
  };
}

function markFromOutput(session: LoginSession): void {
  const found = extractFirstUrl(session.output);
  // A Claude link read mid-line can look complete (`state=` with half a value).
  const url = found && (found.terminated || session.provider !== 'claude') ? found.url : null;
  if (url) {
    try {
      if (isMoreCompleteUrl(url, session.verificationUri)) session.verificationUri = url;
    } catch {
      if (!session.verificationUri) session.verificationUri = url;
    }
  }
  if (session.provider === 'codex') {
    session.userCode = session.userCode ?? extractCodexCode(session.output);
    if (session.userCode) session.verificationUri = session.verificationUri ?? CODEX_DEVICE_URL;
  }
  if (
    session.status === 'starting' &&
    session.verificationUri &&
    (session.provider === 'claude'
      ? isClaudeLoginUrlReady(session.verificationUri)
      : session.provider !== 'codex' || session.userCode)
  ) {
    session.status = 'ready';
    session.message = null;
  }
}

export function createProcessAgentLoginService(options: {
  updateSettings: AgentLoginSettingsUpdater;
  /** Stores a person's own login as their connection (ADR 0023 §3). */
  storePersonal?:
    | ((
        userId: string,
        provider: AgentLoginProvider,
        credential: string,
        target?: AgentLoginTarget,
      ) => Promise<void>)
    | undefined;
  sessionTtlMs?: number;
  codeSubmitTimeoutMs?: number;
}): AgentLoginService {
  const sessions = new Map<string, LoginSession>();
  const sessionTtlMs = options.sessionTtlMs ?? SESSION_TTL_MS;

  const cleanup = (session: LoginSession): Promise<void> => {
    if (session.cleanupDone) return session.cleanupDone;
    clearTimeout(session.cleanupTimer);
    if (session.submitTimer) clearTimeout(session.submitTimer);
    const removeDirectory = () => rmSync(session.dir, { recursive: true, force: true });
    const child = session.child;
    const removeDirectorySafely = (): void => {
      try {
        removeDirectory();
      } catch (error) {
        console.warn('verity: could not remove provider login directory', error);
      }
    };
    session.cleanupDone = child
      ? stopLoginProcess(child).then(removeDirectorySafely, (error: unknown) => {
          console.warn('verity: could not stop provider login process', error);
          // Every captured process has been SIGKILLed; an escaped holder of the
          // pipes must not keep a home that can contain credentials on disk.
          removeDirectorySafely();
          child.once('close', removeDirectorySafely);
        })
      : Promise.resolve().then(removeDirectorySafely);
    return session.cleanupDone;
  };

  const fail = (session: LoginSession, message: string): void => {
    // The first failure is the one the person needs to see; later timers must not replace it.
    if (session.status === 'failed') return;
    session.status = 'failed';
    session.message = message;
    void cleanup(session);
    if (session.submitTimer) {
      clearTimeout(session.submitTimer);
      session.submitTimer = null;
    }
  };

  const maybeComplete = async (session: LoginSession): Promise<void> => {
    // A credential file can appear before the CLI finishes writing its other state.
    if (session.child || session.status === 'complete' || session.status === 'failed') return;
    const credential =
      session.provider === 'codex'
        ? readCodexAuthJson(session)
        : readClaudeCredentialsJson(session);
    if (!credential) return;
    if (session.owner !== undefined) {
      if (options.storePersonal === undefined)
        throw new Error('personal provider logins are not available');
      await options.storePersonal(session.owner, session.provider, credential, session.target);
    } else if (session.provider === 'codex') {
      await options.updateSettings({ codexAuthJson: credential });
    } else {
      await options.updateSettings({ claudeCodeOauthCredentialsJson: credential });
    }
    session.status = 'complete';
    session.configured = true;
    session.message = null;
    session.child = null;
    if (session.submitTimer) {
      clearTimeout(session.submitTimer);
      session.submitTimer = null;
    }
    rmSync(session.dir, { recursive: true, force: true });
    clearTimeout(session.cleanupTimer);
  };

  const owned = (sessionId: string, requester: string | undefined): LoginSession => {
    const session = sessions.get(sessionId);
    // Someone else's login reads as absent: its code would let them bind the
    // account to their own connection.
    if (!session || session.owner !== requester) throw new Error('login session not found');
    return session;
  };

  const start = (
    provider: AgentLoginProvider,
    owner?: string,
    target?: AgentLoginTarget,
  ): Promise<AgentLoginPublic> => {
    const binary = provider === 'codex' ? 'codex' : 'claude';
    if (!commandAvailable(binary)) {
      return Promise.resolve({
        sessionId: randomUUID(),
        provider,
        status: 'failed',
        verificationUri: null,
        userCode: null,
        needsCode: provider === 'claude',
        configured: false,
        message: `${binary} CLI is not installed in this Verity server image. Rebuild/redeploy the server image and try again.`,
      });
    }
    if (provider === 'claude' && !commandAvailable('expect')) {
      return Promise.resolve({
        sessionId: randomUUID(),
        provider,
        status: 'failed',
        verificationUri: null,
        userCode: null,
        needsCode: true,
        configured: false,
        message:
          'expect is not installed in this Verity server image. Rebuild/redeploy the server image and try again.',
      });
    }
    const id = randomUUID();
    const dir = mkdtempSync(join(tmpdir(), `verity-${provider}-login-`));
    const home = join(dir, 'home');
    const transcriptPath = join(dir, 'typescript');
    mkdirSync(home, { recursive: true, mode: 0o700 });
    mkdirSync(join(home, '.codex'), { recursive: true, mode: 0o700 });
    chmodSync(home, 0o700);

    const session: LoginSession = {
      id,
      owner,
      // Only a person's own login has accounts to choose between.
      target: owner === undefined ? undefined : target,
      provider,
      status: 'starting',
      verificationUri: null,
      userCode: null,
      needsCode: provider === 'claude',
      configured: false,
      message: null,
      dir,
      home,
      transcriptPath,
      child: null,
      output: '',
      submitTimer: null,
      cleanupDone: null,
      cleanupTimer: setTimeout(() => {
        const current = sessions.get(id);
        if (!current || current.status === 'complete') return;
        fail(current, 'Login timed out. Start a new login and try again.');
      }, sessionTtlMs),
    };
    sessions.set(id, session);

    let child: ChildProcessWithoutNullStreams;
    if (provider === 'claude') {
      const expectScriptPath = join(dir, 'claude-login.expect');
      writeFileSync(expectScriptPath, CLAUDE_EXPECT_SCRIPT, { mode: 0o700 });
      chmodSync(expectScriptPath, 0o700);
      child = spawn('expect', [expectScriptPath], {
        env: {
          ...agentLoginBaseEnv(),
          HOME: home,
          CLAUDE_CONFIG_DIR: join(home, '.claude'),
          // Verity reads and validates the full link; the short one drops state.
          CLAUDE_CODE_FULL_SIGN_IN_LINK: '1',
          VERITY_AGENT_LOGIN_TRANSCRIPT: transcriptPath,
          NO_COLOR: '1',
          TERM: process.env.TERM ?? 'xterm-256color',
        },
        cwd: home,
      });
    } else {
      child = spawn('script', ['-q', '-f', '-c', 'codex login --device-auth', transcriptPath], {
        env: {
          ...agentLoginBaseEnv(),
          HOME: home,
          CODEX_HOME: join(home, '.codex'),
          NO_COLOR: '1',
        },
        cwd: home,
      });
    }
    session.child = child;

    const collect = (chunk: Buffer): void => {
      if (session.status === 'failed') return;
      session.output = `${session.output}${chunk.toString('utf8')}`.slice(-MAX_OUTPUT_CHARS);
      markFromOutput(session);
      if (session.provider === 'codex') {
        void maybeComplete(session).catch((error: unknown) => {
          fail(
            session,
            error instanceof Error ? error.message : 'Could not store login credentials.',
          );
        });
      }
    };
    child.stdout.on('data', collect);
    child.stderr.on('data', collect);
    child.on('error', (error) => fail(session, error.message));
    child.on('close', () => {
      session.child = null;
      if (!sessions.has(session.id) || session.status === 'failed') return;
      const transcript = existsSync(transcriptPath) ? readFileSync(transcriptPath, 'utf8') : '';
      session.output = `${session.output}\n${transcript}`.slice(-MAX_OUTPUT_CHARS);
      markFromOutput(session);
      void maybeComplete(session)
        .then(() => {
          if (session.status !== 'complete' && session.status !== 'failed') {
            fail(
              session,
              session.provider === 'codex'
                ? 'Codex login did not produce auth.json. Start a new login and keep the app open until it completes.'
                : 'Claude login did not produce credentials.json. Paste the code from Claude and wait for completion.',
            );
          }
        })
        .catch((error: unknown) => {
          fail(
            session,
            error instanceof Error ? error.message : 'Could not store login credentials.',
          );
        });
    });

    return Promise.resolve(toPublic(session));
  };

  return {
    start,
    async get(sessionId: string, requester?: string): Promise<AgentLoginPublic> {
      const session = owned(sessionId, requester);
      markFromOutput(session);
      await maybeComplete(session);
      return toPublic(session);
    },
    async submitCode(
      sessionId: string,
      code: string,
      requester?: string,
    ): Promise<AgentLoginPublic> {
      const session = owned(sessionId, requester);
      if (session.provider !== 'claude') throw new Error('provider does not accept a pasted code');
      const trimmed = code.trim();
      if (trimmed.length === 0) throw new Error('code is required');
      if (!session.child || session.status === 'failed' || session.status === 'complete') {
        throw new Error('login session is no longer active');
      }
      session.status = 'waiting';
      session.message = null;
      session.child.stdin.end(`${trimmed}\n`);
      if (session.submitTimer) clearTimeout(session.submitTimer);
      session.submitTimer = setTimeout(() => {
        const current = sessions.get(sessionId);
        if (!current || current.status !== 'waiting') return;
        fail(
          current,
          'Claude did not finish the login after the code was submitted. Start a new login and try again.',
        );
      }, options.codeSubmitTimeoutMs ?? CLAUDE_CODE_SUBMIT_TIMEOUT_MS);
      if (typeof session.submitTimer === 'object' && 'unref' in session.submitTimer) {
        session.submitTimer.unref();
      }
      await maybeComplete(session);
      return toPublic(session);
    },
    async close(): Promise<void> {
      const pending = [...sessions.values()].map(cleanup);
      sessions.clear();
      await Promise.all(pending);
    },
  };
}
