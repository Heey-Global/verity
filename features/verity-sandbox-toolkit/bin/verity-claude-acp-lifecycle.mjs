#!/usr/bin/env node
/**
 * Preserve structured Claude lifecycle messages across claude-agent-acp.
 *
 * The upstream adapter receives compact_boundary, task_*, background_tasks_changed
 * and synthetic skill messages from the Claude Agent SDK, and tracks the model
 * cycles Claude Code starts on its own, but either turns them into prose or
 * keeps them to itself. Verity patches the pinned adapter to carry those facts in
 * ACP's reserved `_meta` extension point. The Session package maps the same
 * vendor-neutral shape for every ACP backend.
 */
import { execFileSync } from 'node:child_process';
import { lstat, readFile, realpath, rename, rm, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';

const LABEL = 'verity-claude-acp-lifecycle';
const MARKER = 'verity:structured-lifecycle';

function fail(message) {
  process.stderr.write(`!! ${LABEL}: ${message}\n`);
  process.exit(1);
}

function packageDir() {
  if (process.argv[2]) return process.argv[2];
  const root = execFileSync('npm', ['root', '-g'], { encoding: 'utf8' }).trim();
  return path.join(root, '@agentclientprotocol', 'claude-agent-acp');
}

function replaceOnce(source, from, to, label) {
  // Newer adapters reject events from earlier task runs. Keep that boundary
  // ahead of our metadata emission so stale events cannot revive settled tasks.
  const taskCase = from.match(/^ {28}case "(task_[a-z]+)":\n/);
  if (taskCase && !source.includes(from)) {
    const header = taskCase[0];
    const name = taskCase[1];
    const guard = `                                if (isLateTaskRun(session, message.task_id, message.run_id)) {
                                    this.logger.log(\`Ignoring ${name} for task \${message.task_id} from earlier run \${message.run_id}\`);
                                    break;
                                }
`;
    let boundary = guard;
    if (name === 'task_notification') {
      const staleEnd = `                                // In the RFD form, a resumed child runs under the call that
                                // resumed it, and the end of an earlier delegation ends
                                // nothing: the child and its live task belong to the new run.
                                if (subagents.isStaleEnd(message.task_id, message.tool_use_id))
                                    break;
`;
      if (source.includes(header + guard + staleEnd)) boundary += staleEnd;
      // 0.120 reports a subagent's model calls before its end. Keep the ended
      // lifecycle update after them, as the end it describes.
      const usage = `                                await reportSubagentCalls(message.task_id, message.status);
`;
      if (source.includes(header + boundary + usage)) boundary += usage;
    }
    from = from.replace(header, header + boundary);
    to = to.replace(header, header + boundary);
  }
  const first = source.indexOf(from);
  if (first === -1 || source.indexOf(from, first + from.length) !== -1) {
    fail(`${label} seam is missing or ambiguous; re-derive against the pinned adapter`);
  }
  return source.replace(from, to);
}

const resolvedPackageDir = await realpath(packageDir()).catch((error) =>
  fail(`cannot resolve package directory: ${error?.message ?? error}`),
);
// 0.104 moved the ACP v1 agent under dist/v1/ next to a draft-v2 core. Verity
// negotiates the stable protocol, so the v1 agent is the one that serves it.
const candidates = [
  path.join(resolvedPackageDir, 'dist', 'acp-agent.js'),
  path.join(resolvedPackageDir, 'dist', 'v1', 'acp-agent.js'),
];
const present = [];
for (const candidate of candidates) {
  try {
    await lstat(candidate);
    present.push(candidate);
  } catch (error) {
    if (error?.code !== 'ENOENT') fail(`cannot read ${candidate}: ${error?.message ?? error}`);
  }
}
// Both present would leave it unclear which agent serves the session.
if (present.length > 1) fail(`ambiguous adapter layout: ${present.join(' and ')} both exist`);
const file = present[0] ?? candidates[0];
let source;
try {
  const entry = await lstat(file);
  if (!entry.isFile() || entry.isSymbolicLink()) fail(`${file} is not a regular file`);
  source = await readFile(file, 'utf8');
} catch (error) {
  fail(`cannot read ${file}: ${error?.message ?? error}`);
}

if (source.includes(MARKER)) {
  process.stdout.write(`>> ${LABEL}: already installed\n`);
  process.exit(0);
}

source = replaceOnce(
  source,
  `update: attachUsageModel({
                                        sessionUpdate: "usage_update",
                                        used: lastAssistantTotalUsage,
                                        size: session.contextWindowSize,
                                    }),
                                });
                                break;
                            }
                            case "local_command_output": {`,
  `update: attachUsageModel({
                                        sessionUpdate: "usage_update",
                                        used: lastAssistantTotalUsage,
                                        size: session.contextWindowSize,
                                        _meta: { verity: { lifecycle: { type: "compaction" } } }, // ${MARKER}
                                    }),
                                });
                                break;
                            }
                            case "local_command_output": {`,
  'compact_boundary',
);

source = replaceOnce(
  source,
  `                            case "task_progress":
                                await asyncTasks.taskProgress({`,
  `                            case "task_progress":
                                await sendUpdate({
                                    sessionId: message.session_id,
                                    update: {
                                        sessionUpdate: "session_info_update",
                                        _meta: { verity: { lifecycle: {
                                            type: "task", id: message.task_id, phase: "progress",
                                            description: message.description ?? message.summary,
                                            status: message.status,
                                        } } },
                                    },
                                });
                                await asyncTasks.taskProgress({`,
  'task_progress',
);

source = replaceOnce(
  source,
  `                            case "task_started":
                                // For subagent tasks`,
  `                            case "task_started":
                                await sendUpdate({
                                    sessionId: message.session_id,
                                    update: {
                                        sessionUpdate: "session_info_update",
                                        _meta: { verity: { lifecycle: {
                                            type: "task", id: message.task_id, phase: "started",
                                            toolUseId: message.tool_use_id,
                                            description: message.description ?? message.summary ?? message.subagent_type,
                                            status: message.status,
                                        } } },
                                    },
                                });
                                // For subagent tasks`,
  'task_started',
);

source = replaceOnce(
  source,
  `                            case "task_notification":
                                // The task settled`,
  `                            case "task_notification":
                                await sendUpdate({
                                    sessionId: message.session_id,
                                    update: {
                                        sessionUpdate: "session_info_update",
                                        _meta: { verity: { lifecycle: {
                                            type: "task", id: message.task_id, phase: "ended",
                                            description: message.summary,
                                            status: message.status ?? "completed",
                                        } } },
                                    },
                                });
                                // The task settled`,
  'task_notification',
);

source = replaceOnce(
  source,
  `                            case "task_updated":
                                await asyncTasks.taskUpdated(message.task_id, message.patch);`,
  `                            case "task_updated":
                                await asyncTasks.taskUpdated(message.task_id, message.patch);
                                const status = message.patch.status;
                                const terminal = status === "completed" || status === "failed" ||
                                    status === "error" || status === "cancelled" || status === "canceled" ||
                                    status === "aborted" || status === "timed_out" || status === "killed";
                                await sendUpdate({
                                    sessionId: message.session_id,
                                    update: {
                                        sessionUpdate: "session_info_update",
                                        _meta: { verity: { lifecycle: {
                                            type: "task", id: message.task_id,
                                            phase: terminal ? "ended" : "progress",
                                            description: message.patch.description ?? message.patch.summary,
                                            status,
                                        } } },
                                    },
                                });`,
  'task_updated start',
);

source = replaceOnce(
  source,
  `                        // Skip these user messages for now, since they seem to just be messages we don't want in the feed
                        if (message.type === "user" &&
                            (typeof message.message.content === "string" ||
                                (Array.isArray(message.message.content) &&
                                    message.message.content.length === 1 &&
                                    message.message.content[0].type === "text"))) {
                            break;
                        }`,
  `                        // Match the native normalizer: runtime-injected user text
                        // uses the skill carrier. The reducer correlates it with a Skill
                        // tool call and drops unmatched slash/resume/retry injections;
                        // genuine prompt echoes and tool results remain hidden here.
                        if (message.type === "user" &&
                            (typeof message.message.content === "string" ||
                                (Array.isArray(message.message.content) &&
                                    message.message.content.length === 1 &&
                                    message.message.content[0].type === "text"))) {
                            if (message.isSynthetic === true) {
                                const rawText = typeof message.message.content === "string"
                                    ? message.message.content
                                    : message.message.content[0].text;
                                const trimmed = rawText.trimStart();
                                const skillBrief = /^Base directory for this skill:[ \\t]+\\//.test(trimmed);
                                const newline = trimmed.indexOf("\\n");
                                const text = skillBrief
                                    ? (newline === -1 ? "" : trimmed.slice(newline + 1).replace(/^\\n+/, ""))
                                    : rawText;
                                await sendUpdate({
                                    sessionId: message.session_id,
                                    update: {
                                        sessionUpdate: "user_message_chunk",
                                        content: { type: "text", text },
                                        _meta: { verity: { lifecycle: { type: "skill", text } } },
                                    },
                                });
                            }
                            break;
                        }`,
  'synthetic user message',
);

// Self-started model cycles and the live background-task level. Verity holds a
// turn open while either says the agent is still working (background-work.ts in
// the Session package); without them it would end the agent process — and every
// background shell, monitor and subagent in it — at the first prompt response.
// The emitted code names the adapter's own owner constant. The method seams
// below do not mention it, so check it separately: a renamed constant would
// otherwise throw on every prompt.
if (!/^const AUTONOMOUS_CYCLE = "autonomous-cycle";$/m.test(source)) {
  fail('AUTONOMOUS_CYCLE seam is missing; re-derive against the pinned adapter');
}
// The cycle signal calls `this.client` from the foreground methods, so they have
// to be members of the agent class that sets it, with no other class between.
{
  const agentClass = source.indexOf('export class ClaudeAcpAgent {');
  const client = source.indexOf('this.client = new ChangedMetaClient(', agentClass);
  const foreground = source.indexOf('    startForeground(sessionId, owner) {', client);
  if (
    agentClass === -1 ||
    client === -1 ||
    foreground === -1 ||
    /^(?:export )?class /m.test(source.slice(agentClass + 1, foreground))
  ) {
    fail('agent client seam is missing; re-derive against the pinned adapter');
  }
}
// The level is sent with the same `sendUpdate` and `message` the task_* cases use,
// so its case has to sit in the same message switch: no member boundary between.
{
  const taskCase = source.indexOf('case "task_started":');
  const levelCase = source.indexOf('case "background_tasks_changed": {');
  if (
    taskCase === -1 ||
    levelCase === -1 ||
    /^ {4}(?:async )?[A-Za-z_$][\w$]*\([^)]*\) \{$/m.test(
      source.slice(Math.min(taskCase, levelCase), Math.max(taskCase, levelCase)),
    )
  ) {
    fail('background level seam is missing; re-derive against the pinned adapter');
  }
}
const cycleSignal = (phase) => `void this.client.sessionUpdate({
            sessionId,
            update: {
                sessionUpdate: "session_info_update",
                _meta: { verity: { lifecycle: { type: "cycle", phase: "${phase}" } } },
            },
        })?.catch?.(() => undefined);`;

source = replaceOnce(
  source,
  `    startForeground(sessionId, owner) {
        this.foregroundWork.set(sessionId, owner);
    }`,
  `    startForeground(sessionId, owner) {
        const previous = this.foregroundWork.get(sessionId);
        this.foregroundWork.set(sessionId, owner);
        if (owner === AUTONOMOUS_CYCLE && previous !== AUTONOMOUS_CYCLE)
            ${cycleSignal('started')}
        else if (owner !== AUTONOMOUS_CYCLE && previous === AUTONOMOUS_CYCLE)
            ${cycleSignal('ended')}
    }`,
  'startForeground',
);

const endForegroundWithWaiters = `    endForeground(sessionId, owner) {
        if (this.foregroundWork.get(sessionId) !== owner)
            return;
        this.foregroundWork.delete(sessionId);
        const waiters = this.foregroundEndWaiters.get(sessionId);
        this.foregroundEndWaiters.delete(sessionId);
        for (const wake of waiters ?? [])
            wake();
    }`;

if (source.includes(endForegroundWithWaiters)) {
  source = replaceOnce(
    source,
    endForegroundWithWaiters,
    endForegroundWithWaiters.replace(
      '            wake();',
      `            wake();
        if (owner === AUTONOMOUS_CYCLE)
            ${cycleSignal('ended')}`,
    ),
    'endForeground',
  );
} else {
  source = replaceOnce(
    source,
    `    endForeground(sessionId, owner) {
        if (this.foregroundWork.get(sessionId) === owner)
            this.foregroundWork.delete(sessionId);
    }`,
    `    endForeground(sessionId, owner) {
        if (this.foregroundWork.get(sessionId) === owner) {
            this.foregroundWork.delete(sessionId);
            if (owner === AUTONOMOUS_CYCLE)
                ${cycleSignal('ended')}
        }
    }`,
    'endForeground',
  );
}

source = replaceOnce(
  source,
  `                            case "background_tasks_changed": {
                                await asyncTasks.backgroundTasksChanged(message.tasks);`,
  `                            case "background_tasks_changed": {
                                await asyncTasks.backgroundTasksChanged(message.tasks);
                                // Sent whole or not at all: a level replaces Verity's
                                // task set, so dropping an entry it cannot read would
                                // end a held turn under work that is still running.
                                const verityLive = Array.isArray(message.tasks)
                                    ? message.tasks.map((task) => task?.task_id)
                                    : undefined;
                                if (verityLive?.every((id) => typeof id === "string" && id.length > 0)) {
                                    await sendUpdate({
                                        sessionId: message.session_id,
                                        update: {
                                            sessionUpdate: "session_info_update",
                                            _meta: { verity: { lifecycle: { type: "background", live: verityLive } } },
                                        },
                                    });
                                }`,
  'background_tasks_changed',
);

const temporary = `${file}.verity-${String(process.pid)}.tmp`;
try {
  const mode = (await stat(file)).mode;
  await writeFile(temporary, source, { encoding: 'utf8', mode, flag: 'wx' });
  await rename(temporary, file);
} finally {
  await rm(temporary, { force: true });
}
if (process.env['VERITY_PATCH_FIXTURE'] !== '1') {
  try {
    execFileSync(process.execPath, ['--check', file], { stdio: 'pipe' });
  } catch (error) {
    fail(`patched adapter failed syntax validation: ${error?.stderr?.toString() ?? error}`);
  }
}
process.stdout.write(`>> ${LABEL}: installed structured lifecycle metadata\n`);
