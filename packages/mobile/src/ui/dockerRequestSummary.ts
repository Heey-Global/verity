/**
 * Reads a `verity_docker` request (the server's `dockerToolRequestSchema`) for its approval
 * card and inbox title. Returns null for anything it does not recognise, so the app falls
 * back to the generic card that shows the raw input rather than a guess.
 */

export type DockerRequestOperation =
  | 'list_containers'
  | 'inspect_container'
  | 'read_logs'
  | 'read_stats'
  | 'list_events'
  | 'list_images'
  | 'list_volumes'
  | 'list_networks'
  | 'read_disk_usage'
  | 'restart_container'
  | 'stop_container'
  | 'start_container'
  | 'exec';

export interface DockerRequestSummary {
  operation: DockerRequestOperation;
  /** The approval title, e.g. "Read logs". */
  title: string;
  container: string | undefined;
  /** Program and arguments of an `exec`, exactly as they run. */
  command: readonly string[] | undefined;
  /** One line about the scope of a read, or the timeout of an `exec`. */
  detail: string | undefined;
  /** The equivalent `docker` command line, for "technical details". */
  commandLine: string;
  /**
   * Whether a session allowance can cover this operation. Mirrors the server's
   * `DOCKER_READ_OPERATIONS`; the server decides, this only chooses which buttons to show.
   */
  readOnly: boolean;
}

const READ_ONLY: ReadonlySet<DockerRequestOperation> = new Set([
  'list_containers',
  'inspect_container',
  'read_logs',
  'read_stats',
  'list_events',
  'list_images',
  'list_volumes',
  'list_networks',
  'read_disk_usage',
]);

function record(value: unknown): Record<string, unknown> | null {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function windowText(value: unknown, fallback: string): string | null {
  if (value === undefined) return fallback;
  const window = record(value);
  if (window === null) return null;
  const since = window['since'];
  const until = window['until'];
  if (
    (since !== undefined && typeof since !== 'string') ||
    (until !== undefined && typeof until !== 'string')
  )
    return null;
  if (since === undefined && until === undefined) return fallback;
  return `${since === undefined ? 'From the start' : `From ${since}`}${until === undefined ? ' until now' : ` until ${until}`}`;
}

function summary(
  operation: DockerRequestOperation,
  title: string,
  commandLine: string,
  extra: { container?: string; detail?: string; command?: readonly string[] } = {},
): DockerRequestSummary {
  return {
    operation,
    title,
    container: extra.container,
    command: extra.command,
    detail: extra.detail,
    commandLine,
    readOnly: READ_ONLY.has(operation),
  };
}

/**
 * One argument as a shell would need it written, so the approver sees where each argument
 * begins and ends: `['ls', 'a b']` and `['ls', 'a', 'b']` must not read alike. Control
 * characters and line separators are spelled out, so no line break can push part of an
 * argument out of view.
 */
function quoteDockerArgument(argument: string): string {
  if (/^[A-Za-z0-9_@%+=:,./-]+$/u.test(argument)) return argument;
  // eslint-disable-next-line no-control-regex -- control characters are what this spells out
  if (!/[\u0000-\u001f\u007f\u0085\u2028\u2029]/u.test(argument))
    return `'${argument.replaceAll("'", `'\\''`)}'`;
  const escaped = [...argument]
    .map((char) => {
      const code = char.codePointAt(0) ?? 0;
      if (char === '\\') return '\\\\';
      if (char === "'") return "\\'";
      if (char === '\n') return '\\n';
      if (char === '\t') return '\\t';
      if (char === '\r') return '\\r';
      // Line and paragraph separators render as line breaks too.
      if (code === 0x85 || code === 0x2028 || code === 0x2029)
        return `\\u${code.toString(16).padStart(4, '0')}`;
      return code < 0x20 || code === 0x7f ? `\\x${code.toString(16).padStart(2, '0')}` : char;
    })
    .join('');
  return `$'${escaped}'`;
}

/** An argument list written as one shell-quoted line. */
export function quoteDockerCommand(command: readonly string[]): string {
  return command.map(quoteDockerArgument).join(' ');
}

/** The fields of each operation, as in the server's strict schema. A field the card would
 *  not show makes the request unreadable here, so the generic card shows the raw input. */
const FIELDS: Readonly<Record<DockerRequestOperation, readonly string[]>> = {
  list_containers: ['all'],
  inspect_container: ['container'],
  read_logs: ['container', 'tail', 'window'],
  read_stats: ['container'],
  list_events: ['container', 'window'],
  list_images: [],
  list_volumes: [],
  list_networks: [],
  read_disk_usage: [],
  restart_container: ['container'],
  stop_container: ['container'],
  start_container: ['container'],
  exec: ['container', 'command', 'timeoutSeconds'],
};

export function dockerRequestSummary(input: unknown): DockerRequestSummary | null {
  const value = record(input);
  if (value === null) return null;
  const operation = value['operation'];
  if (typeof operation !== 'string' || !Object.hasOwn(FIELDS, operation)) return null;
  const fields = FIELDS[operation as DockerRequestOperation];
  if (Object.keys(value).some((key) => key !== 'operation' && !fields.includes(key))) return null;
  const container = typeof value['container'] === 'string' ? value['container'] : undefined;
  const named = container === undefined ? '' : quoteDockerArgument(container);
  switch (operation) {
    case 'list_containers':
      return summary(
        operation,
        'List containers',
        `docker ps${value['all'] === true ? ' --all' : ''}`,
      );
    case 'list_images':
      return summary(operation, 'List images', 'docker image ls');
    case 'list_volumes':
      return summary(operation, 'List volumes', 'docker volume ls');
    case 'list_networks':
      return summary(operation, 'List networks', 'docker network ls');
    case 'read_disk_usage':
      return summary(operation, 'Read disk usage', 'docker system df');
    case 'list_events': {
      const detail = windowText(value['window'], 'Last hour');
      if (detail === null || (value['container'] !== undefined && container === undefined))
        return null;
      return summary(
        operation,
        'Read events',
        `docker events --until 0s${container === undefined ? '' : ` --filter container=${named}`}`,
        { ...(container === undefined ? {} : { container }), detail },
      );
    }
    default:
      break;
  }
  if (container === undefined) return null;
  switch (operation) {
    case 'inspect_container':
      return summary(operation, 'Inspect container', `docker inspect ${named}`, {
        container,
        detail: 'Environment variables are shown by name only.',
      });
    case 'read_stats':
      return summary(operation, 'Read usage', `docker stats --no-stream ${named}`, {
        container,
        detail: 'One sample of CPU and memory',
      });
    case 'read_logs': {
      const tail = value['tail'] ?? 200;
      const window = windowText(value['window'], '');
      if (typeof tail !== 'number' || !Number.isInteger(tail) || window === null) return null;
      return summary(operation, 'Read logs', `docker logs --tail ${String(tail)} ${named}`, {
        container,
        detail:
          window === ''
            ? `Newest ${String(tail)} lines`
            : `${window} · up to ${String(tail)} lines`,
      });
    }
    case 'restart_container':
      return summary(operation, 'Restart container', `docker restart ${named}`, { container });
    case 'stop_container':
      return summary(operation, 'Stop container', `docker stop ${named}`, { container });
    case 'start_container':
      return summary(operation, 'Start container', `docker start ${named}`, { container });
    case 'exec': {
      const command = value['command'];
      const timeout = value['timeoutSeconds'] ?? 30;
      if (
        !Array.isArray(command) ||
        command.length === 0 ||
        !command.every((part): part is string => typeof part === 'string') ||
        typeof timeout !== 'number' ||
        !Number.isInteger(timeout)
      )
        return null;
      return summary(
        operation,
        'Run command',
        `docker exec ${named} ${quoteDockerCommand(command)}`,
        {
          container,
          command,
          detail: `Verity stops waiting after ${String(timeout)} seconds`,
        },
      );
    }
    default:
      return null;
  }
}
