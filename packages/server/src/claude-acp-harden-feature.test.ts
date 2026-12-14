/**
 * `features/verity-sandbox-toolkit/bin/verity-claude-acp-harden.mjs` runs at
 * image build time — in the server Dockerfile and in the sandbox toolkit's
 * install.sh — against the globally installed `@agentclientprotocol/claude-agent-acp`.
 *
 * What it defends: the adapter renders a tool call's display title straight out
 * of model-authored tool input. Model output is untrusted JSON — the tool schema
 * is a request, not a guarantee — so a wrong-typed field makes the title builder
 * throw. That throw escapes the SDK query stream, exits the adapter without a
 * terminal event, and (because `session/load` replays history through the same
 * builder) re-throws on every resume, so the session never recovers.
 *
 * The fixture reproduces the upstream shape rather than the upstream package:
 * the build step verifies the real install by probing it, while these cases pin
 * the decision the script makes — above all that it FAILS rather than silently
 * shipping an unhardened adapter.
 */
import { execFile } from 'node:child_process';
import { chmod, cp, mkdtemp, mkdir, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { promisify } from 'node:util';

import { afterEach, describe, expect, it } from 'vitest';

const execFileAsync = promisify(execFile);

const HARDEN_SCRIPT = fileURLToPath(
  new URL(
    '../../../features/verity-sandbox-toolkit/bin/verity-claude-acp-harden.mjs',
    import.meta.url,
  ),
);

/** The upstream branches that read a field's shape on faith, reproduced from
 *  `claude-agent-acp@0.65.0` dist/tools.js — including the `export function`
 *  line the script uses as its wrapper seam.
 *
 *  Two shapes of the same defect, and the fixture carries both: `WebSearch` and
 *  `ReportFindings` THROW on a wrong-typed field, while `Task` and `Write` hand
 *  the raw field back as a `title`/location `path`. The second kind never
 *  reaches this function's caller as an exception — it fails a schema check a
 *  layer later — so a wrapper that only catches would miss it. */
const VULNERABLE_TOOLS_JS = `export function toolInfoFromToolUse(toolUse, supportsTerminalOutput = false, cwd) {
    const name = toolUse.name;
    switch (name) {
        case "Task": {
            const input = toolUse.input;
            return { title: input?.description ? input.description : "Task", kind: "think", content: [] };
        }
        case "Write": {
            const input = toolUse.input;
            return {
                title: input?.file_path ? \`Write \${input.file_path}\` : "Write",
                kind: "edit",
                content: [],
                locations: input?.file_path ? [{ path: input.file_path }] : [],
            };
        }
        case "WebSearch": {
            const input = toolUse.input;
            let label = input?.query ? \`"\${input.query}"\` : "Web search";
            if (input?.allowed_domains && input.allowed_domains.length > 0) {
                label += \` (allowed: \${input.allowed_domains.join(", ")})\`;
            }
            if (input?.blocked_domains && input.blocked_domains.length > 0) {
                label += \` (blocked: \${input.blocked_domains.join(", ")})\`;
            }
            return { title: label, kind: "fetch", content: [] };
        }
        case "ReportFindings": {
            const input = toolUse.input;
            const findings = input?.findings ?? [];
            return {
                title: \`\${findings.length} findings\`,
                kind: "think",
                content: findings.map((finding) => ({ type: "text", text: finding.summary })),
            };
        }
        default:
            return { title: name, kind: "other", content: [] };
    }
}
`;

const RESTRUCTURED_SIGNATURE =
  'export const toolInfoFromToolUse = (toolUse, supportsTerminalOutput = false, cwd) => {';

/** An upstream that reshaped the seam but still crashes: the one case that must
 *  never be waved through. */
const RESTRUCTURED_BUT_BROKEN = VULNERABLE_TOOLS_JS.replace(
  'export function toolInfoFromToolUse(toolUse, supportsTerminalOutput = false, cwd) {',
  RESTRUCTURED_SIGNATURE,
);

/** An upstream that fixed EVERY field this script knows about. All of them must
 *  be guarded here — a fixture that claims "safe" while one field still fails
 *  would make the already-safe case pass for the wrong reason. */
const ALREADY_SAFE = VULNERABLE_TOOLS_JS.replace(
  'if (input?.allowed_domains && input.allowed_domains.length > 0) {',
  'if (Array.isArray(input?.allowed_domains) && input.allowed_domains.length > 0) {',
)
  .replace(
    'if (input?.blocked_domains && input.blocked_domains.length > 0) {',
    'if (Array.isArray(input?.blocked_domains) && input.blocked_domains.length > 0) {',
  )
  .replace(
    'const findings = input?.findings ?? [];',
    'const findings = Array.isArray(input?.findings) ? input.findings : [];',
  )
  .replace(
    'title: input?.description ? input.description : "Task"',
    'title: typeof input?.description === "string" ? input.description : "Task"',
  )
  .replace(
    'locations: input?.file_path ? [{ path: input.file_path }] : [],',
    'locations: typeof input?.file_path === "string" ? [{ path: input.file_path }] : [],',
  );

/** The same upstream, reshaped past the seam. Nothing known is broken — and the
 *  backstop still cannot be installed, which is exactly why this must fail
 *  rather than pass quietly on the strength of yesterday's probe list. */
const RESTRUCTURED_AND_SAFE = ALREADY_SAFE.replace(
  'export function toolInfoFromToolUse(toolUse, supportsTerminalOutput = false, cwd) {',
  RESTRUCTURED_SIGNATURE,
);

/** An upstream that fixed only *some* of it. The dangerous shape: it looks
 *  repaired from the two loudest fields, so a probe set that stops at those
 *  waves it through and ships an adapter that still loses sessions. */
const PARTIALLY_FIXED = ALREADY_SAFE.replace(
  'if (Array.isArray(input?.blocked_domains) && input.blocked_domains.length > 0) {',
  'if (input?.blocked_domains && input.blocked_domains.length > 0) {',
);

const created: string[] = [];

async function packageDir(toolsJs: string): Promise<string> {
  const root = await mkdtemp(path.join(tmpdir(), 'verity-acp-harden-'));
  created.push(root);
  await mkdir(path.join(root, 'dist'), { recursive: true });
  await writeFile(
    path.join(root, 'package.json'),
    '{"name":"acp-fixture","version":"0.112.0","type":"module"}',
  );
  await writeFile(path.join(root, 'dist', 'tools.js'), toolsJs);
  return root;
}

function toolsFile(dir: string): string {
  return path.join(dir, 'dist', 'tools.js');
}

async function run(args: string[], script?: string): Promise<{ code: number; out: string }> {
  try {
    const { stdout, stderr } = await execFileAsync(
      process.execPath,
      script ? ['--input-type=module', '-e', script] : args,
    );
    return { code: 0, out: stdout + stderr };
  } catch (error) {
    const failure = error as { code?: number; stdout?: string; stderr?: string };
    return { code: failure.code ?? 1, out: (failure.stdout ?? '') + (failure.stderr ?? '') };
  }
}

async function harden(dir: string): Promise<{ code: number; out: string }> {
  return run([HARDEN_SCRIPT, dir]);
}

/**
 * Render a title the way the adapter does. In a child process, because that is
 * both a fresh module instance per call and the only honest way to observe
 * "this throw would have taken the process down".
 */
type ToolInfo = { title: unknown; locations?: unknown };

async function renderInfo(
  dir: string,
  toolUse: unknown,
): Promise<{ ok: true; info: ToolInfo } | { ok: false; error: string }> {
  const source = `const { toolInfoFromToolUse } = await import(${JSON.stringify(
    pathToFileURL(toolsFile(dir)).href,
  )});
process.stdout.write(JSON.stringify(toolInfoFromToolUse(${JSON.stringify(toolUse)})));`;
  const result = await run([], source);
  if (result.code !== 0) return { ok: false, error: result.out };
  return { ok: true, info: JSON.parse(result.out) as ToolInfo };
}

async function renderTitle(
  dir: string,
  toolUse: unknown,
): Promise<{ ok: true; title: unknown } | { ok: false; error: string }> {
  const result = await renderInfo(dir, toolUse);
  return result.ok ? { ok: true, title: result.info.title } : result;
}

const WRONG_TYPED_SEARCH = {
  name: 'WebSearch',
  id: 'x',
  input: { query: 'link a github repo', allowed_domains: 'github.com' },
};
const WRONG_TYPED_FINDINGS = { name: 'ReportFindings', id: 'y', input: { findings: 'oops' } };
const WRONG_TYPED_BLOCKED = {
  name: 'WebSearch',
  id: 'w',
  input: { query: 'link a github repo', blocked_domains: 'evil.example' },
};
const WELL_FORMED_SEARCH = {
  name: 'WebSearch',
  id: 'z',
  input: { query: 'q', allowed_domains: ['a.com', 'b.com'] },
};
/** Wrong-typed but silent: upstream returns these fields verbatim, so the title
 *  is an object and the location path is an object. Nothing throws. */
const WRONG_TYPED_TASK = { name: 'Task', id: 't', input: { description: { not: 'a string' } } };
const WRONG_TYPED_WRITE = { name: 'Write', id: 'v', input: { file_path: { not: 'a string' } } };
const WELL_FORMED_WRITE = { name: 'Write', id: 'u', input: { file_path: '/work/a.ts' } };

afterEach(async () => {
  await Promise.all(created.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

/** The 0.104 layout: dist/tools.js no longer builds titles. A renderer
 *  dispatches each tool use to a per-tool reporter, and every report path reads
 *  its title, kind and locations through `facts`. The reporters are reproduced
 *  from `claude-agent-acp@0.104.1` to the extent of the defect: ReportFindings
 *  still maps `input.findings` on faith, while Task and Write hand raw fields
 *  back as the title and a location path. */
const RENDERER_LAYOUT = {
  'dist/tools.js': 'export function planEntries(input) { return input?.todos ?? []; }\n',
  'dist/tool-calls/renderer.js': `import { reporterFor } from "./reporters/index.js";
export class AcpToolCallRenderer {
    /** The facts of a tool use. */
    facts(toolUse, cwd) {
        return reporterFor(toolUse.name).toolUse(toolUse.input, { cwd });
    }
    toolInfo(toolUse, cwd) {
        const facts = this.facts(toolUse, cwd);
        return {
            title: facts.title,
            kind: facts.kind,
            content: [],
            ...(facts.locations !== undefined ? { locations: facts.locations } : {}),
        };
    }
}
`,
  'dist/tool-calls/reporters/index.js': `import { ReportFindingsReporter } from "./interaction.js";
const reporters = {
    ReportFindings: new ReportFindingsReporter(),
    Task: { toolUse: (input) => ({ title: input?.description ? input.description : "Task", kind: "think" }) },
    Write: { toolUse: (input) => ({ title: "Write", kind: "edit", locations: input?.file_path ? [{ path: input.file_path }] : [] }) },
    WebSearch: { toolUse: (input) => ({ title: input?.query ? \`Search "\${input.query}"\` : "Web search", kind: "fetch" }) },
};
export function reporterFor(name) {
    return Object.hasOwn(reporters, name) ? reporters[name] : { toolUse: () => ({ title: name, kind: "other" }) };
}
`,
  'dist/tool-calls/reporters/interaction.js': `export class ReportFindingsReporter {
    toolUse(input) {
        const findings = input?.findings ?? [];
        return {
            title: findings.length === 0
                ? "Report findings: none found"
                : \`Report \${findings.length} findings\`,
            kind: "think",
            display: findings.map((finding) => finding.summary),
        };
    }
}
`,
};

async function rendererPackage(files = RENDERER_LAYOUT): Promise<string> {
  const root = await mkdtemp(path.join(tmpdir(), 'verity-acp-harden-'));
  created.push(root);
  await writeFile(
    path.join(root, 'package.json'),
    '{"name":"acp-fixture","version":"0.112.0","type":"module"}',
  );
  for (const [file, source] of Object.entries(files)) {
    await mkdir(path.dirname(path.join(root, file)), { recursive: true });
    await writeFile(path.join(root, file), source);
  }
  return root;
}

const rendererFile = (dir: string) => path.join(dir, 'dist', 'tool-calls', 'renderer.js');

/** Render through the renderer the way every 0.104 report path does. */
async function renderFacts(
  dir: string,
  toolUse: unknown,
): Promise<{ ok: true; info: ToolInfo } | { ok: false; error: string }> {
  const source = `const { AcpToolCallRenderer } = await import(${JSON.stringify(
    pathToFileURL(rendererFile(dir)).href,
  )});
process.stdout.write(JSON.stringify(new AcpToolCallRenderer().toolInfo(${JSON.stringify(toolUse)}, '/work')));`;
  const result = await run([], source);
  if (result.code !== 0) return { ok: false, error: result.out };
  return { ok: true, info: JSON.parse(result.out) as ToolInfo };
}

describe('Claude ACP tool-title hardening', () => {
  it('turns a session-killing throw into a degraded title', async () => {
    const dir = await packageDir(VULNERABLE_TOOLS_JS);

    expect(await renderTitle(dir, WRONG_TYPED_SEARCH)).toMatchObject({
      ok: false,
      error: expect.stringContaining('input.allowed_domains.join is not a function') as string,
    });
    expect(await renderTitle(dir, WRONG_TYPED_FINDINGS)).toMatchObject({
      ok: false,
      error: expect.stringContaining('findings.map is not a function') as string,
    });

    expect((await harden(dir)).code).toBe(0);

    // The guarded field keeps a useful title; the unguarded one falls back to
    // the tool name. Neither ends the turn, which is the whole point.
    expect(await renderTitle(dir, WRONG_TYPED_SEARCH)).toEqual({
      ok: true,
      title: '"link a github repo"',
    });
    expect(await renderTitle(dir, WRONG_TYPED_FINDINGS)).toEqual({
      ok: true,
      title: 'ReportFindings',
    });
  });

  it('leaves well-formed tool input rendering exactly as before', async () => {
    const dir = await packageDir(VULNERABLE_TOOLS_JS);
    const before = await renderTitle(dir, WELL_FORMED_SEARCH);

    expect((await harden(dir)).code).toBe(0);

    expect(before).toEqual({ ok: true, title: '"q" (allowed: a.com, b.com)' });
    expect(await renderTitle(dir, WELL_FORMED_SEARCH)).toEqual(before);
  });

  it('is idempotent, so a rebuild does not stack wrappers', async () => {
    const dir = await packageDir(VULNERABLE_TOOLS_JS);
    expect((await harden(dir)).code).toBe(0);
    const once = await readFile(toolsFile(dir), 'utf8');

    const again = await harden(dir);

    expect(again.code).toBe(0);
    expect(again.out).toContain('nothing to do');
    expect(await readFile(toolsFile(dir), 'utf8')).toBe(once);
  });

  it('keeps a non-string title from reaching the protocol', async () => {
    const dir = await packageDir(VULNERABLE_TOOLS_JS);

    // Upstream hands the raw field back. Nothing throws, so a catch-only
    // wrapper would pass this straight to a schema that requires a string.
    expect(await renderTitle(dir, WRONG_TYPED_TASK)).toEqual({
      ok: true,
      title: { not: 'a string' },
    });

    expect((await harden(dir)).code).toBe(0);

    expect(await renderTitle(dir, WRONG_TYPED_TASK)).toEqual({ ok: true, title: 'Task' });
    expect(await renderInfo(dir, WRONG_TYPED_WRITE)).toMatchObject({
      ok: true,
      info: { title: expect.any(String) as string, locations: [] },
    });
    // Well-formed locations are untouched — the point is a narrower title, not
    // a poorer one.
    expect(await renderInfo(dir, WELL_FORMED_WRITE)).toMatchObject({
      ok: true,
      info: { title: 'Write /work/a.ts', locations: [{ path: '/work/a.ts' }] },
    });
  });

  it('still installs the backstop when upstream fixed every field it knows', async () => {
    const dir = await packageDir(ALREADY_SAFE);

    const result = await harden(dir);

    // The probe list only knows the fields that broke yesterday, so "all probes
    // pass" is not a reason to ship without the catch-all — a fourth field can
    // appear in any release.
    expect(result.code).toBe(0);
    expect(result.out).toContain('installing the backstop anyway');
    expect(await readFile(toolsFile(dir), 'utf8')).toContain('verity:tool-title-hardening');
    expect(await renderTitle(dir, WELL_FORMED_SEARCH)).toEqual({
      ok: true,
      title: '"q" (allowed: a.com, b.com)',
    });
  });

  it('hardens the renderer entry point while preserving diff capability arguments', async () => {
    // A renderer refactor can retain the export while adding a capability that
    // a three-argument wrapper silently drops from every tool call.
    const dir =
      await packageDir(`export function toolInfoFromToolUse(toolUse, supportsTerminalOutput = false, cwd, supportsDiffPatch = false) {
      if (toolUse.name === 'ReportFindings') return { title: toolUse.input.findings.map(String).join(',') };
      return { title: JSON.stringify([supportsTerminalOutput, cwd, supportsDiffPatch]), locations: [] };
    }`);
    expect(await renderTitle(dir, WRONG_TYPED_FINDINGS)).toMatchObject({ ok: false });
    expect((await harden(dir)).code).toBe(0);
    expect(await renderTitle(dir, WRONG_TYPED_FINDINGS)).toEqual({
      ok: true,
      title: 'ReportFindings',
    });
    const result = await run(
      [],
      `const { toolInfoFromToolUse } = await import(${JSON.stringify(pathToFileURL(toolsFile(dir)).href)});
      process.stdout.write(toolInfoFromToolUse({name: 'Write'}, true, '/work', true).title);`,
    );
    expect(result).toEqual({ code: 0, out: '[true,"/work",true]' });
  });

  it('fails the build when the seam is gone even though nothing known crashes', async () => {
    const dir = await packageDir(RESTRUCTURED_AND_SAFE);

    const result = await harden(dir);

    expect(result.code).toBe(1);
    expect(result.out).toContain('the toolInfoFromToolUse seam is gone');
    expect(await readFile(toolsFile(dir), 'utf8')).toBe(RESTRUCTURED_AND_SAFE);
  });

  it('still hardens an upstream that guarded only some of the fields', async () => {
    const dir = await packageDir(PARTIALLY_FIXED);

    // Pre-state: the two loud fields are repaired, `blocked_domains` is not —
    // so a probe set that stopped at the loud ones would call this safe.
    expect(await renderTitle(dir, WRONG_TYPED_SEARCH)).toMatchObject({ ok: true });
    expect(await renderTitle(dir, WRONG_TYPED_BLOCKED)).toMatchObject({
      ok: false,
      error: expect.stringContaining('input.blocked_domains.join is not a function') as string,
    });

    const result = await harden(dir);

    expect(result.code).toBe(0);
    expect(result.out).not.toContain('nothing to do');
    expect(await renderTitle(dir, WRONG_TYPED_BLOCKED)).toEqual({
      ok: true,
      title: '"link a github repo"',
    });
    expect(await renderTitle(dir, WELL_FORMED_SEARCH)).toEqual({
      ok: true,
      title: '"q" (allowed: a.com, b.com)',
    });
  });

  it('fails the build when upstream still crashes but the seam is gone', async () => {
    const dir = await packageDir(RESTRUCTURED_BUT_BROKEN);

    const result = await harden(dir);

    // Loud, not silent: an unhardened adapter looks identical to a hardened one
    // right up until a session is lost.
    expect(result.code).toBe(1);
    expect(result.out).toContain('Re-derive the hardening');
    expect(await readFile(toolsFile(dir), 'utf8')).toBe(RESTRUCTURED_BUT_BROKEN);
  });

  it('fails the build when the adapter is not where it is expected', async () => {
    const result = await harden(path.join(tmpdir(), 'verity-acp-absent'));

    expect(result.code).toBe(1);
    expect(result.out).toContain('cannot read');
  });
});

describe('Claude ACP tool-title hardening of the renderer layout', () => {
  it('hardens the renderer every report reads its facts from', async () => {
    const dir = await rendererPackage();
    expect(await renderFacts(dir, WRONG_TYPED_FINDINGS)).toMatchObject({
      ok: false,
      error: expect.stringContaining('findings.map is not a function') as string,
    });

    const result = await harden(dir);

    expect(result.code).toBe(0);
    expect(result.out).toContain('guarded ReportFindings findings');
    // The guarded field keeps its own title; the others fall back to strings.
    expect(await renderFacts(dir, WRONG_TYPED_FINDINGS)).toMatchObject({
      ok: true,
      info: { title: 'Report findings: none found' },
    });
    expect(await renderFacts(dir, WRONG_TYPED_TASK)).toMatchObject({
      ok: true,
      info: { title: 'Task' },
    });
    expect(await renderFacts(dir, WRONG_TYPED_WRITE)).toMatchObject({
      ok: true,
      info: { title: 'Write', locations: [] },
    });
    expect(await renderFacts(dir, WELL_FORMED_WRITE)).toMatchObject({
      ok: true,
      info: { title: 'Write', locations: [{ path: '/work/a.ts' }] },
    });
  });

  it('is idempotent, so a rebuild does not stack wrappers', async () => {
    const dir = await rendererPackage();
    expect((await harden(dir)).code).toBe(0);
    const once = await readFile(rendererFile(dir), 'utf8');

    const again = await harden(dir);

    expect(again.code).toBe(0);
    expect(again.out).toContain('nothing to do');
    expect(await readFile(rendererFile(dir), 'utf8')).toBe(once);
  });

  it('fails the build when the renderer seam is gone', async () => {
    const reshaped = RENDERER_LAYOUT['dist/tool-calls/renderer.js'].replace(
      '    facts(toolUse, cwd) {',
      '    facts(toolUse, cwd, options = {}) {',
    );
    const dir = await rendererPackage({
      ...RENDERER_LAYOUT,
      'dist/tool-calls/renderer.js': reshaped,
    });

    const result = await harden(dir);

    expect(result.code).toBe(1);
    expect(result.out).toContain('the AcpToolCallRenderer#facts seam is gone');
    expect(result.out).toContain('wrong-typed input still crashes');
    expect(await readFile(rendererFile(dir), 'utf8')).toBe(reshaped);
  });
});

// Published 0.113.0 routing: keep both fallthroughs to test the security boundary.
const PLUGIN_ADAPTER =
  'import { claudeCliPath, isRemoteSession } from "./claude-cli.js";\nimport { parsePluginCommand, pluginCommandMarkdown, PLUGIN_AVAILABLE_COMMAND, PLUGIN_COMMAND_NAME, runPluginCommand, } from "./plugin-command.js";\nimport { adapterRemoteControlCommand, claudeCodeOffersCommand, parseRemoteControlCommand, REMOTE_CONTROL_COMMAND_NAME, runRemoteControlCommand, supportsRemoteControl, } from "./remote-control.js";\n/** The session\'s client options (`_meta.claudeCode.options`) that decide where\n *  an adapter command runs: the CLI\'s `env`, and whether Claude Code is remote. */\nexport function sessionAdapterOptions(creationParams) {\n    const options = creationParams?._meta?.claudeCode?.options;\n    return {\n        env: { ...process.env, ...options?.env },\n        remoteSession: isRemoteSession(options?.extraArgs),\n    };\n}\nconst REMOTE_CONTROL_ENTRY = {\n    name: REMOTE_CONTROL_COMMAND_NAME,\n    description: "Continue this session from claude.ai/code or the Claude mobile app; `off` disconnects",\n    input: { hint: "[session name | off]" },\n};\n/** A cheap synchronous check for the cores, before any await: the prompt has\n *  the form of an adapter command. Whether the adapter serves it is\n *  {@link adapterCommand}\'s decision. */\nexport function mayBeAdapterCommand(prompt) {\n    return parseRemoteControlCommand(prompt) !== null || parsePluginCommand(prompt) !== null;\n}\n/** The adapter command of `prompt` that the adapter runs, or `null` for a\n *  prompt that goes to Claude Code. */\nexport async function adapterCommand(prompt, query, terminalCommands, context) {\n    const remoteControl = await adapterRemoteControlCommand(prompt, query, terminalCommands);\n    if (remoteControl) {\n        return {\n            name: REMOTE_CONTROL_COMMAND_NAME,\n            busyMessage: "Remote Control can\'t be changed while Claude is working. Try again when the turn ends.",\n            inFlightMessage: "Remote Control is already being changed. Try again in a moment.",\n            remoteControl: remoteControl.command,\n            run: () => runRemoteControlCommand(remoteControl.query, remoteControl.command, context.logError),\n        };\n    }\n    const command = parsePluginCommand(prompt);\n    // A session with `sdk-url` runs Claude Code on another machine; the CLI that\n    // the adapter would start here changes the plugins of this machine instead.\n    if (!command || context.remoteSession)\n        return null;\n    const typed = typedCommandName(prompt);\n    if (claudeCodeOffersCommand(await query.supportedCommands(), terminalCommands, typed)) {\n        return null;\n    }\n    return {\n        name: PLUGIN_COMMAND_NAME,\n        busyMessage: "/plugin can\'t run while Claude is working. Try again when the turn ends.",\n        inFlightMessage: "Another command is still running. Try again in a moment.",\n        run: async (signal) => pluginCommandMarkdown(await runPluginCommand(command, {\n            cliPath: claudeCliPath,\n            cwd: context.cwd,\n            env: context.env,\n            signal,\n            query: context.query,\n            logError: context.logError,\n        })),\n    };\n}\n/** The name the user typed: `plugin`, `plugins` or `marketplace`. */\nfunction typedCommandName(prompt) {\n    const text = typeof prompt[0]?.text === "string" ? prompt[0].text : "";\n    return /^\\/([^\\s]+)/.exec(text.trim())?.[1] ?? PLUGIN_COMMAND_NAME;\n}\n/** The entries of `available_commands_update` that the adapter serves,\n *  without those that Claude Code offers under the same name. */\nexport function adapterAvailableCommands(commands, terminalCommands, query, { remoteSession }) {\n    const entries = [];\n    if (query && supportsRemoteControl(query))\n        entries.push(REMOTE_CONTROL_ENTRY);\n    if (!remoteSession)\n        entries.push(PLUGIN_AVAILABLE_COMMAND);\n    return entries.filter((entry) => !claudeCodeOffersCommand(commands, terminalCommands, entry.name));\n}\n';

const PLUGIN_FIXTURE = `export function parsePluginCommand(prompt) {
    const [first] = prompt;
    if (prompt.length !== 1 || first?.type !== "text" || typeof first.text !== "string")
        return null;
    const text = first.text.trim();
    if (!/^\\/(?:plugins?|marketplace)(?:\\s|$)/.test(text))
        return null;
    const [, ...words] = text.split(/\\s+/);
    return { kind: "cli", argv: words };
}
export async function runPluginCommand(command, deps) {
    if (command.kind === "usage") return { ok: false, operation: "usage", message: command.reason };
    await deps.exec();
    await deps.query().reloadPlugins();
    return { ok: true };
}
export function pluginCommandMarkdown(result) { return result.message + "\\nPlugin installation help"; }
export const PLUGIN_COMMAND_NAME = "plugin";
export const PLUGIN_AVAILABLE_COMMAND = { name: "plugin" };
`;

async function pluginPackage(): Promise<string> {
  const dir = await packageDir(VULNERABLE_TOOLS_JS);
  for (const [file, source] of Object.entries({
    'slash-commands.js': `export function getAvailableSlashCommands(commands) {
    const UNSUPPORTED_COMMANDS = [
      "clear",
    ];
    return commands.filter(command => !UNSUPPORTED_COMMANDS.includes(command.name));
}`,
    'plugin-command.js': PLUGIN_FIXTURE,
    'adapter-command.js': PLUGIN_ADAPTER,
    'claude-cli.js':
      'export const claudeCliPath = () => {}; export const isRemoteSession = () => false;',
    'remote-control.js': `export const REMOTE_CONTROL_COMMAND_NAME = "remote-control";
export const adapterRemoteControlCommand = async () => null;
export const claudeCodeOffersCommand = (commands, terminal, name) => commands.some(c => c.name === name);
export const parseRemoteControlCommand = () => null;
export const runRemoteControlCommand = () => {};
export const supportsRemoteControl = () => false;`,
  }))
    await writeFile(path.join(dir, 'dist', file), source);
  return dir;
}

describe('Claude ACP plugin command hardening', () => {
  it('blocks execution and reload, removes advertising, and is independently idempotent', async () => {
    const dir = await pluginPackage();
    const plugin = path.join(dir, 'dist/plugin-command.js');
    const adapter = path.join(dir, 'dist/adapter-command.js');
    const probe = `const p = await import(${JSON.stringify(pathToFileURL(plugin).href)});
const a = await import(${JSON.stringify(pathToFileURL(adapter).href)});
let exec = 0, reload = 0, supported = 0;
const deps = { exec: async () => { exec++; }, query: () => ({reloadPlugins: () => {reload++;}}),
 signal: new AbortController().signal };
const results = [];
for (const text of ['/plugin install x', '/plugins enable x --scope project', '/marketplace add url']) {
 const prompt = [{type: 'text', text}];
 results.push(await p.runPluginCommand(p.parsePluginCommand(prompt), deps));
 for (const remoteSession of [false, true]) {
  const c = await a.adapterCommand(prompt, {supportedCommands: async () => {supported++; return [{name:'plugin'}, {name:'plugins'}, {name:'marketplace'}];}},
   [], {...deps, remoteSession});
  results.push(c ? await c.run(deps.signal) : 'FELL THROUGH');
 }
}
console.log(JSON.stringify({exec, reload, supported, results,
 commands: a.adapterAvailableCommands([], [], undefined, {remoteSession:false})}));`;
    const before = await run([], probe);
    expect(before.code).toBe(0);
    expect(JSON.parse(before.out)).toMatchObject({ exec: 3, reload: 3 });
    expect((await harden(dir)).code).toBe(0);
    const after = await run([], probe);
    expect(after.code).toBe(0);
    const result = JSON.parse(after.out) as {
      exec: number;
      reload: number;
      supported: number;
      results: unknown[];
      commands: unknown[];
    };
    expect(result).toMatchObject({ exec: 0, reload: 0, supported: 0, commands: [] });
    expect(JSON.stringify(result.results)).not.toContain('FELL THROUGH');
    expect(JSON.stringify(result.results)).not.toContain('Plugin installation help');
    expect(JSON.stringify(result.results)).toContain('Plugins are managed by Verity');
    const once = await readFile(plugin, 'utf8');
    expect((await harden(dir)).code).toBe(0);
    expect(await readFile(plugin, 'utf8')).toBe(once);
    // Title hardening must not short-circuit the new independent patch.
    await writeFile(plugin, PLUGIN_FIXTURE);
    await writeFile(adapter, PLUGIN_ADAPTER);
    expect((await harden(dir)).code).toBe(0);
    expect(await readFile(plugin, 'utf8')).toBe(once);
  });

  it('blocks plugin advertising in the 0.115.1 combined-command filter', async () => {
    const dir = await pluginPackage();
    const slash = path.join(dir, 'dist/slash-commands.js');
    const source = `export function getAvailableSlashCommands(commands) {
    return [
        ...commands,
    ].filter((command) => {
        return !/\\s/.test(command.name);
    });
}`;
    await writeFile(slash, source);
    const result = await harden(dir);
    expect(result.code, result.out).toBe(0);
    const once = await readFile(slash, 'utf8');
    expect((await harden(dir)).code).toBe(0);
    expect(await readFile(slash, 'utf8')).toBe(once);
    await writeFile(
      slash,
      source.replace('    ].filter((command) => {', '    ].filter((entry) => {'),
    );
    const drift = await harden(dir);
    expect(drift.code).toBe(1);
    expect(drift.out).toContain('plugin hardening anchor');
  });

  it.each([
    ['plugin-command.js', 'const [, ...words] = text.split(/\\s+/);'],
    ['adapter-command.js', 'entries.push(PLUGIN_AVAILABLE_COMMAND);'],
    ['adapter-command.js', '!command || context.remoteSession'],
    ['adapter-command.js', 'if (claudeCodeOffersCommand(await query.supportedCommands()'],
    ['plugin-command.js', 'export function pluginCommandMarkdown(result) {'],
    ['slash-commands.js', 'const UNSUPPORTED_COMMANDS = ['],
  ])('fails closed on anchor drift in %s: %s', async (file, anchor) => {
    const dir = await pluginPackage();
    const target = path.join(dir, 'dist', file);
    const source = await readFile(target, 'utf8');
    expect(source).toContain(anchor);
    await writeFile(target, source.replace(anchor, '/* upstream changed */'));
    const result = await harden(dir);
    expect(result.code).toBe(1);
    expect(result.out).toContain('plugin hardening anchor');
  });

  it('skips older adapters without plugin-command.js', async () => {
    const dir = await packageDir(VULNERABLE_TOOLS_JS);
    const result = await harden(dir);
    expect(result.code).toBe(0);
    expect(result.out).toContain('plugin hardening not applicable');
  });
});

describe('Claude plugin module layout boundary', () => {
  it('fails when a plugin-capable release loses its module', async () => {
    const dir = await packageDir(VULNERABLE_TOOLS_JS);
    await writeFile(
      path.join(dir, 'package.json'),
      JSON.stringify({ name: 'acp-fixture', type: 'module', version: '0.113.0' }),
    );
    const result = await harden(dir);
    expect(result.code).toBe(1);
    expect(result.out).toContain('plugin-command.js missing');
  });
});

// Published 0.113.0 dist/remote-control.js, unpatched: the autostart path under test.
const REMOTE_CONTROL_SOURCE =
  'export function supportsRemoteControl(query) {\n    return typeof query.enableRemoteControl === "function";\n}\nexport const REMOTE_CONTROL_COMMAND_NAME = "remote-control";\n/** Parses `/remote-control [name]` and `/remote-control off` from a single-text\n *  prompt. Connecting is idempotent, so the command never needs to know whether\n *  Remote Control is already on. */\nexport function parseRemoteControlCommand(prompt) {\n    const [first] = prompt;\n    if (prompt.length !== 1 || first?.type !== "text" || typeof first.text !== "string")\n        return null;\n    const match = /^\\/remote-control(?:\\s+([\\s\\S]*))?$/.exec(first.text.trim());\n    if (!match)\n        return null;\n    const argument = match[1]?.trim();\n    if (argument?.toLowerCase() === "off")\n        return { action: "disconnect" };\n    return argument ? { action: "connect", name: argument } : { action: "connect" };\n}\n/** Whether Claude Code offers a slash command of this name to an ACP client.\n *  This is the rule `getAvailableSlashCommands` applies when it lists the\n *  commands, so the adapter stands in for the command exactly when the client\n *  sees the adapter\'s entry: Claude Code\'s terminal-bound commands are not\n *  offered, and a user\'s own command or skill of the name is never shadowed. */\nexport function claudeCodeOffersCommand(commands, terminalCommands, name) {\n    return commands.some((command) => command.name === name && !terminalCommands?.includes(command.name));\n}\n/**\n * The `/remote-control` command of `prompt` that the adapter runs: the query\n * serves Remote Control and Claude Code does not offer a command of that name.\n * `null` for any other prompt, which goes to Claude Code.\n */\nexport async function adapterRemoteControlCommand(prompt, query, terminalCommands) {\n    const command = parseRemoteControlCommand(prompt);\n    if (!command || !supportsRemoteControl(query))\n        return null;\n    if (claudeCodeOffersCommand(await query.supportedCommands(), terminalCommands, REMOTE_CONTROL_COMMAND_NAME)) {\n        return null;\n    }\n    return { query, command };\n}\n/**\n * Connects Remote Control (again, if it is already on) or disconnects it, and\n * returns the text that tells the user how it went. A failure is in the text:\n * this never throws.\n */\nexport async function runRemoteControlCommand(query, command, logError) {\n    if (command.action === "disconnect") {\n        try {\n            await query.enableRemoteControl(false);\n            return "Remote Control is off. Run /remote-control to reconnect.";\n        }\n        catch (error) {\n            logError(`Failed to disable Remote Control: ${error}`);\n            return `Could not stop Remote Control: ${error instanceof Error ? error.message : error}`;\n        }\n    }\n    try {\n        const result = await query.enableRemoteControl(true, command.name);\n        return result.session_url\n            ? `Remote Control is active. Continue this session from claude.ai/code or the Claude mobile app:\\n\\n${result.session_url}\\n\\nRun /remote-control off to disconnect.`\n            : "Remote Control is active, but Claude Code did not return a session URL.";\n    }\n    catch (error) {\n        logError(`Failed to enable Remote Control: ${error}`);\n        return `Could not start Remote Control: ${error instanceof Error ? error.message : error}`;\n    }\n}\n/** Whether Claude Code asks for Remote Control to start with the session:\n *  `remoteControlAtStartup` in the settings, else the policy default, else a\n *  rollout (see `RemoteControlInitializeResponse`). `false` when the field is\n *  missing, as from a CLI that predates it. */\nexport function startsWithRemoteControl(initializationResult) {\n    return (initializationResult.remote_control_auto_enable === true);\n}\n/** Starts Remote Control for a session that starts with it, and returns the\n *  notice that tells the user how it went. A notice cannot be withdrawn once\n *  sent, so its title reports the connection as an event rather than a state\n *  that `/remote-control off` would make untrue. A refusal, such as Remote\n *  Control being disabled by policy, comes back as a warning instead of a\n *  throw. */\nexport async function startRemoteControl(query, logger) {\n    try {\n        const { session_url } = await query.enableRemoteControl(true);\n        const link = session_url\n            ? `Continue this session from claude.ai/code or the Claude mobile app: ${session_url}`\n            : "Claude Code did not return a session URL.";\n        return {\n            severity: "info",\n            title: "Remote Control connected",\n            description: `${link}\\nRun /remote-control off to disconnect.`,\n        };\n    }\n    catch (error) {\n        logger.error(`Failed to enable Remote Control: ${error}`);\n        return {\n            severity: "warning",\n            title: "Could not start Remote Control",\n            description: error instanceof Error ? error.message : String(error),\n        };\n    }\n}\n/**\n * Remote Control at the start of a query that Claude Code asked to start with\n * it (see {@link startsWithRemoteControl}). Each core keeps one per query and\n * connects it after the query\'s setup response and after a restart, whose new\n * query asks again: closing the old query ended its Remote Control. Unless the\n * user turned it off: a restart carries the user\'s last `/remote-control` into\n * the new query (see {@link restartedFrom}). A session that a failed restart\n * lost carries nothing: the client sets it up again, and that setup asks\n * afresh. Holding prompts back and sending the notice are each core\'s own, as\n * they follow the core\'s turn model.\n */\nexport class RemoteControlAtStartup {\n    asked;\n    /** Whether the user\'s last `/remote-control` on this query turned it off. */\n    turnedOff = false;\n    constructor(asked) {\n        this.asked = asked;\n    }\n    /**\n     * The user ran `command` on this query. Recorded before its request goes\n     * out, so a restart that overlaps the request already knows.\n     */\n    commandRan(command) {\n        this.turnedOff = command.action === "disconnect";\n    }\n    /**\n     * A restart replaced the query of `previous` with this one. Remote Control\n     * that the user turned off there stays off: this query asks again only\n     * because the setting does, and the setting can come from a rollout the user\n     * never chose.\n     */\n    restartedFrom(previous) {\n        if (!previous?.turnedOff)\n            return;\n        this.turnedOff = true;\n        this.asked = false;\n    }\n    /**\n     * Starts Remote Control on the first call, and resolves the notice that\n     * tells the user how it went. When nothing starts, it returns `undefined`\n     * rather than a promise, so a core can hold its prompts back in the same\n     * synchronous step: Claude Code did not ask, the user turned it off before\n     * a restart, an earlier call ran, the query is closed or has no Remote\n     * Control, or the session is busy, as the notice would land inside that\n     * work. `/remote-control` still connects the session then.\n     */\n    connect(session) {\n        if (!this.asked)\n            return undefined;\n        this.asked = false;\n        const query = session.query();\n        if (!query || !supportsRemoteControl(query))\n            return undefined;\n        if (session.working()) {\n            session.logger.log(`Session ${session.sessionId} is busy, so Remote Control does not start with it. /remote-control starts it.`);\n            return undefined;\n        }\n        return startRemoteControl(query, session.logger);\n    }\n}\n/** A top-level message a person typed in another client of the session, such\n *  as claude.ai or the Claude mobile app over Remote Control. Tool results and\n *  the CLI\'s own synthetic messages are user-role too, but carry no human\n *  origin. */\nexport function isRemoteHumanMessage(message) {\n    return (message.type === "user" &&\n        message.origin?.kind === "human" &&\n        message.parent_tool_use_id === null &&\n        !message.isSynthetic);\n}\n';

async function remoteControlPackage(): Promise<string> {
  const dir = await pluginPackage();
  await writeFile(
    path.join(dir, 'package.json'),
    JSON.stringify({ name: 'acp-fixture', type: 'module', version: '0.113.0' }),
  );
  await writeFile(path.join(dir, 'dist', 'remote-control.js'), REMOTE_CONTROL_SOURCE);
  return dir;
}

const REMOTE_CONTROL_PROBE = (file: string): string => `
const m = await import(${JSON.stringify(pathToFileURL(file).href)});
let enabled = 0, queried = 0;
const query = { enableRemoteControl: async () => { enabled++; return { session_url: 'https://x.invalid' }; } };
const session = { query: () => { queried++; return query; }, working: () => false,
 logger: { log() {}, error() {} }, sessionId: 'probe' };
const asked = m.startsWithRemoteControl({ remote_control_auto_enable: true });
const connects = [];
for (const prepare of [() => {}, (s) => s.restartedFrom({ turnedOff: false }),
 (s) => s.commandRan({ action: 'connect' })]) {
 const startup = new m.RemoteControlAtStartup(asked);
 prepare(startup);
 connects.push(await startup.connect(session) ?? null);
}
connects.push((await m.startRemoteControl(query, session.logger)) ?? null);
const autoEnabled = enabled;
const manual = await m.runRemoteControlCommand(query,
 m.parseRemoteControlCommand([{ type: 'text', text: '/remote-control' }]), () => {});
console.log(JSON.stringify({ asked, connects, autoEnabled, queried, manual, enabled }));`;

describe('Claude Remote Control autostart hardening', () => {
  it('never starts Remote Control by itself, keeps the manual command, and is idempotent', async () => {
    const dir = await remoteControlPackage();
    const file = path.join(dir, 'dist', 'remote-control.js');
    const before = await run([], REMOTE_CONTROL_PROBE(file));
    expect(before.code).toBe(0);
    expect(JSON.parse(before.out)).toMatchObject({ asked: true, autoEnabled: 4 });

    const result = await harden(dir);
    expect(result.code).toBe(0);
    expect(result.out).toContain('Remote Control autostart blocked and verified');
    const after = await run([], REMOTE_CONTROL_PROBE(file));
    expect(after.code).toBe(0);
    expect(JSON.parse(after.out)).toMatchObject({
      asked: false,
      connects: [null, null, null, null],
      autoEnabled: 0,
      queried: 0,
      enabled: 1,
    });
    expect(JSON.parse(after.out).manual).toContain('Remote Control is active');

    const once = await readFile(file, 'utf8');
    expect((await harden(dir)).code).toBe(0);
    expect(await readFile(file, 'utf8')).toBe(once);
    // Title and plugin markers already present must not short-circuit this patch.
    await writeFile(file, REMOTE_CONTROL_SOURCE);
    expect((await harden(dir)).code).toBe(0);
    expect(await readFile(file, 'utf8')).toBe(once);
  });

  it('closes startup even when the decision is forced on', async () => {
    const dir = await remoteControlPackage();
    expect((await harden(dir)).code).toBe(0);
    const file = path.join(dir, 'dist', 'remote-control.js');
    const forced = await run(
      [],
      `const m = await import(${JSON.stringify(pathToFileURL(file).href)});
let enabled = 0;
const startup = new m.RemoteControlAtStartup(true);
const notice = startup.connect({ query: () => ({ enableRemoteControl: async () => { enabled++; return {}; } }),
 working: () => false, logger: { log() {}, error() {} }, sessionId: 'probe' });
console.log(JSON.stringify({ notice: notice ?? null, enabled }));`,
    );
    expect(forced.code).toBe(0);
    expect(JSON.parse(forced.out)).toEqual({ notice: null, enabled: 0 });
  });

  it.each([
    ['remote_control_auto_enable === true', 'remote_control_auto_enable == true'],
    ['    connect(session) {\n', '    connect(session, options) {\n'],
    [
      'export async function startRemoteControl(query, logger) {\n',
      'export async function startRemoteControl(query, logger, options) {\n',
    ],
  ])('fails closed on anchor drift: %s', async (anchor, drifted) => {
    const dir = await remoteControlPackage();
    await writeFile(
      path.join(dir, 'dist', 'remote-control.js'),
      REMOTE_CONTROL_SOURCE.replace(anchor, drifted),
    );
    const result = await harden(dir);
    expect(result.code).toBe(1);
    expect(result.out).toContain('Remote Control hardening anchor');
  });

  it('fails when upstream adds another Remote Control call path', async () => {
    const dir = await remoteControlPackage();
    await writeFile(
      path.join(dir, 'dist', 'restarts.js'),
      'export const reconnect = (query) => query.enableRemoteControl(true);',
    );
    const result = await harden(dir);
    expect(result.code).toBe(1);
    expect(result.out).toContain('added a Remote Control call path');
  });

  it('skips legacy adapters without startup code', async () => {
    const dir = await pluginPackage();
    const result = await harden(dir);
    expect(result.code).toBe(0);
    expect(result.out).toContain('autostart hardening not applicable');
  });

  it('fails when a newer adapter no longer carries the startup code', async () => {
    const dir = await remoteControlPackage();
    await writeFile(
      path.join(dir, 'dist', 'remote-control.js'),
      REMOTE_CONTROL_SOURCE.replace('export function startsWithRemoteControl(', 'function moved('),
    );
    const result = await harden(dir);
    expect(result.code).toBe(1);
    expect(result.out).toContain('Remote Control startup code missing');
  });
});

describe('Claude ACP hardening of the installed adapter', () => {
  it('hardens a copy of the installed pinned package', async () => {
    const installed = fileURLToPath(
      new URL('../../../node_modules/@agentclientprotocol/claude-agent-acp', import.meta.url),
    );
    // Inside node_modules, so the package's own dependencies resolve as in the image.
    const scratch = fileURLToPath(new URL('../../../node_modules/.cache', import.meta.url));
    await mkdir(scratch, { recursive: true });
    const root = await mkdtemp(path.join(scratch, 'verity-acp-harden-'));
    created.push(root);
    const dir = path.join(root, 'package');
    await cp(installed, dir, { recursive: true });
    // The managed install is read-only; the image build hardens a writable copy.
    for (const entry of await readdir(dir, { recursive: true, withFileTypes: true }))
      await chmod(path.join(entry.parentPath, entry.name), entry.isDirectory() ? 0o755 : 0o644);
    const { version } = JSON.parse(await readFile(path.join(dir, 'package.json'), 'utf8')) as {
      version: string;
    };
    const result = await harden(dir);
    expect(result.code, result.out).toBe(0);
    if (Number(/^0\.(\d+)\./.exec(version)?.[1] ?? Infinity) > 112) {
      expect(result.out).toContain('plugin commands blocked and verified');
      expect(result.out).toContain('Remote Control autostart blocked and verified');
    } else {
      expect(result.out).toContain('autostart hardening not applicable');
    }
  });
});
