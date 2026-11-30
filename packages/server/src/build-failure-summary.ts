/**
 * Readable summaries of failed devcontainer builds.
 *
 * A build that reaches its time limit leaves output that ends wherever the stalled
 * step stopped writing — often a download progress bar. Shown as the project
 * status, that tail hides the actual cause. These helpers name the cause (time
 * limit, step, last output) for the status line and keep the raw output tail for
 * diagnostics.
 */

/** Set by the build command runner on the error of a command it stopped at its time limit. */
export const BUILD_TIMEOUT_MS = Symbol('build timeout ms');

export const STACK_FRAME = /^\s+at\s.+(?:\(.*\)|:\d+:\d+)$/;

// Callers redact credentials by exact value after formatting. A cut inside a
// token would leave a fragment that redaction no longer matches, so output is
// cut only at whitespace and the token the limit falls in is dropped whole.
export function keepLast(text: string, max: number): string {
  if (text.length <= max) return text;
  const window = text.slice(-max);
  const boundary = window.search(/\s/);
  return boundary === -1 ? '' : window.slice(boundary + 1);
}

export function keepFirst(text: string, max: number): string {
  if (text.length <= max) return text;
  const window = text.slice(0, max + 1);
  const boundary = window.search(/\s\S*$/);
  return boundary === -1 ? '' : `${window.slice(0, boundary)} …`;
}

/** Lines a failed build keeps for diagnostics; the surfaced message keeps far fewer. */
const BUILD_LOG_TAIL_LINES = 100;
const BUILD_LOG_TAIL_CHARS = 16_000;

/** Command output held by an error or the first error in its cause chain that has any. */
function commandOutput(error: unknown): string | undefined {
  let current: unknown = error;
  for (let depth = 0; depth < 5 && current !== undefined && current !== null; depth++) {
    const output = [
      (current as { stdout?: unknown }).stdout,
      (current as { stderr?: unknown }).stderr,
    ]
      .filter((value): value is string => typeof value === 'string' && value.trim().length > 0)
      .join('\n');
    if (output.length > 0) return output;
    current = (current as { cause?: unknown }).cause;
  }
  return undefined;
}

/**
 * The end of a failed build's own output, for diagnostics rather than the one-line
 * project status. The provisioning error keeps a dozen lines, which a long pip or
 * ansible-galaxy failure overflows with its own traceback before the cause is
 * reached; this keeps the last {@link BUILD_LOG_TAIL_LINES}. Spawner wrappers hold
 * the command output on their `cause`, so the chain is followed to it.
 */
export function buildOutputTail(error: unknown): string | undefined {
  const output = commandOutput(error);
  if (output === undefined) return undefined;
  const lines = output
    .split('\n')
    .map((line) => line.trimEnd())
    .filter((line) => line.trim().length > 0 && !STACK_FRAME.test(line));
  return keepLast(lines.slice(-BUILD_LOG_TAIL_LINES).join('\n'), BUILD_LOG_TAIL_CHARS);
}

/** The time limit a build command was stopped at, when it was stopped for that reason. */
export function buildTimeoutMs(error: unknown): number | undefined {
  // Followed through wrappers like the command output, so a wrapped timeout is still named.
  let current: unknown = error;
  for (let depth = 0; depth < 5 && current !== undefined && current !== null; depth++) {
    const value = (current as { [BUILD_TIMEOUT_MS]?: unknown })[BUILD_TIMEOUT_MS];
    if (typeof value === 'number' && value > 0) return value;
    current = (current as { cause?: unknown }).cause;
  }
  return undefined;
}

// BuildKit plain progress: a step's first line names it (`#10 [dev 4/9] RUN …`, or
// `#14 exporting to image`), `#10 12.3 text` is its output with seconds since the
// step started, `#10 DONE 4.2s` closes it. BuildKit repeats the name line when it
// switches between concurrent steps. The devcontainer CLI may prefix its own
// bracketed timestamp, and may run a second build whose step numbers restart at #1.
const STEP_LINE = /^(?:\[[^\]#]*\]\s+)?#(\d+) (.+)$/;
const STEP_END = /^(?:DONE|CACHED|ERROR|CANCELED)\b/;
const STEP_OUTPUT = /^(\d+(?:\.\d+)?)(?: +(.*\S))?\s*$/;
const STEP_TEXT_CHARS = 200;

interface StepProgress {
  header?: string;
  lastOutput?: { seconds: number; text: string };
  ended: boolean;
  lastLine: number;
}

/** The step BuildKit was still running when the output stopped, if it can be told. */
function stalledStep(output: string): StepProgress | undefined {
  const steps = new Map<string, StepProgress>();
  output.split('\n').forEach((raw, index) => {
    const match = STEP_LINE.exec(raw.trimEnd());
    if (match === null) return;
    const [, id = '', rest = ''] = match;
    const ends = STEP_END.test(rest);
    const known = steps.get(id);
    // A line for a step that already ended belongs to a later build reusing its number.
    const step =
      known !== undefined && !(known.ended && !ends) ? known : { ended: false, lastLine: index };
    step.lastLine = index;
    const progress = STEP_OUTPUT.exec(rest);
    if (ends) step.ended = true;
    else if (progress !== null) {
      // A blank output line is still output, but says nothing worth quoting.
      if (progress[2] !== undefined)
        step.lastOutput = { seconds: Number(progress[1]), text: progress[2] };
    }
    // Output captured from mid-step has no name line; timed output must not stand in.
    else step.header ??= rest;
    steps.set(id, step);
  });
  let latest: StepProgress | undefined;
  for (const step of steps.values())
    if (!step.ended && step.header !== undefined && (latest?.lastLine ?? -1) < step.lastLine)
      latest = step;
  return latest;
}

function formatDuration(ms: number): string {
  if (ms >= 60_000 && ms % 60_000 === 0) return `${ms / 60_000} min`;
  return `${Math.max(1, Math.round(ms / 1000))} s`;
}

/**
 * One-line cause of a build stopped at its time limit: the limit, the step that
 * was still running and that step's last output. The raw output stays available
 * through {@link buildOutputTail}; it is deliberately not repeated here, because a
 * stalled step's tail is usually progress bars that say nothing about the stall.
 */
export function describeBuildTimeout(phase: string, error: unknown, timeoutMs: number): string {
  const stopped = `${phase} timed out after ${formatDuration(timeoutMs)}`;
  const step = stalledStep(commandOutput(error) ?? '');
  // keepFirst drops a single over-long token whole, which can leave nothing to name.
  const header = step?.header === undefined ? '' : keepFirst(step.header, STEP_TEXT_CHARS);
  if (step === undefined || header === '') return stopped;
  if (step.lastOutput === undefined) return `${stopped} in step ${header}; it wrote no output`;
  const seconds = Math.round(step.lastOutput.seconds);
  return (
    `${stopped} in step ${header}; its last output, ${seconds} s into the step, was ` +
    `"${keepFirst(step.lastOutput.text, STEP_TEXT_CHARS)}"`
  );
}
