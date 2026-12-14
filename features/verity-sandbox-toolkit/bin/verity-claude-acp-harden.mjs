#!/usr/bin/env node
/**
 * Harden the globally installed `@agentclientprotocol/claude-agent-acp` against
 * tool-title render crashes (upstream, present through 0.66.0).
 *
 * `toolInfoFromToolUse` (dist/tools.js) builds the human-readable title for a
 * tool call straight out of the model's tool input, which is untrusted JSON —
 * the schema is a request to the model, not a guarantee. Fields are read without
 * checking their shape, and they fail in two different ways:
 *
 *   WebSearch       input.allowed_domains.join(", ")   // documented string[]
 *   WebSearch       input.blocked_domains.join(", ")   // documented string[]
 *   ReportFindings  input.findings.map(...)            // documented object[]
 *     — these THROW on a wrong type.
 *
 *   Task            title: input.description            // documented string
 *   Bash            title: input.command                // documented string
 *   Write           locations: [{ path: input.file_path }]
 *     — these return the raw value, so a wrong type reaches the ACP schema as a
 *       non-string and is rejected a layer later, outside any try here.
 *
 * A model that emits `"allowed_domains": "github.com"` therefore produces
 * `TypeError: input.allowed_domains.join is not a function`. The throw is not
 * contained: it leaves the SDK query stream, the ACP agent exits 1 without a
 * terminal event, and Verity settles the turn as `crashed`. Worse, the block is
 * already persisted in session history and `loadSession` replays history through
 * this same function — so every resume re-throws at the same block and the
 * session is permanently unresumable. A cosmetic label costs the whole session.
 *
 * The fix is layered, and both layers matter:
 *
 *   1. Wrap the whole function so NO title can ever end a session — neither by
 *      throwing nor by handing the protocol a non-string title. Field guards are
 *      whack-a-mole; the wrapper bounds the blast radius of the next unvalidated
 *      field to a degraded label.
 *   2. Guard the known fields on top, so those titles stay correct rather than
 *      merely non-fatal.
 *
 * Two upstream layouts carry the seam:
 *
 *   - through 0.103: `toolInfoFromToolUse` in dist/tools.js builds the title;
 *   - from 0.104: `AcpToolCallRenderer#facts` in dist/tool-calls/renderer.js
 *     dispatches every tool use to a per-tool reporter, and every report path
 *     (tool call, refinement, permission request, replay) reads the title,
 *     kind and locations from it. `ReportFindings` still maps `input.findings`
 *     unchecked there, so the defect outlived the refactor.
 *
 * Run after `npm install -g @agentclientprotocol/claude-agent-acp@<pin>`. The
 * wrapper goes on unconditionally while the seam exists — an upstream that fixes
 * today's three fields can still grow a fourth, and the probe set only ever
 * knows about yesterday's. Probes therefore decide which *guards* apply and
 * verify the result; they never decide whether to protect at all.
 *
 * The script is version-tolerant: guards that no longer match are skipped, so a
 * Renovate bump onto a partly- or fully-fixed upstream needs no action here. It
 * fails the build when the seam itself is gone, because that is the one outcome
 * that must never pass silently — a build that ships an unhardened adapter looks
 * exactly like one that ships a hardened adapter until a session dies. Re-derive
 * the seam then, or, if upstream has published its own boundary, delete this
 * script together with its two call sites.
 *
 * Usage: verity-claude-acp-harden.mjs [packageDir]
 *        VERITY_CLAUDE_ACP_DIR=<packageDir> verity-claude-acp-harden.mjs
 */

import { execFileSync } from 'node:child_process';
import { readdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const LABEL = 'verity-claude-acp-harden';
const MARKER = 'verity:tool-title-hardening';

/** Tool inputs that are valid JSON, wrong-typed, and reachable from any turn.
 *  Each must survive the hardened copy — rendering *something*, and rendering a
 *  string.
 *
 *  One probe per unguarded field, not one per tool: a field missing from this
 *  list is a field an upstream can leave broken while the post-check still
 *  passes, so `blocked_domains` gets its own entry next to `allowed_domains`.
 *  The last two cover the quieter failure: a title that does not throw but is
 *  not a string either, which the ACP schema rejects downstream. */
const PROBES = [
  {
    what: 'WebSearch allowed_domains',
    name: 'WebSearch',
    input: { query: 'probe', allowed_domains: 'example.com' },
  },
  {
    what: 'WebSearch blocked_domains',
    name: 'WebSearch',
    input: { query: 'probe', blocked_domains: 'example.com' },
  },
  { what: 'ReportFindings findings', name: 'ReportFindings', input: { findings: 'not-an-array' } },
  { what: 'Task description', name: 'Task', input: { description: { not: 'a string' } } },
  {
    what: 'Write file_path',
    name: 'Write',
    input: { file_path: { not: 'a string' }, content: '' },
  },
];

/** The `export function` line is the wrapper seam: the original body becomes an
 *  inner function and the exported name gains the try/catch. */
const SIGNATURE_ANCHOR =
  'export function toolInfoFromToolUse(toolUse, supportsTerminalOutput = false, cwd) {';
const RENDERER_SIGNATURE_ANCHOR =
  'export function toolInfoFromToolUse(toolUse, supportsTerminalOutput = false, cwd, supportsDiffPatch = false) {';

const SIGNATURE_REPLACEMENT = `/* ${MARKER}: a tool-call title is display-only, so building one must never
 * be able to end the session. An unguarded throw here leaves the SDK query
 * stream and exits the agent process, and because \`loadSession\` replays
 * history through this same function, the offending block re-throws on every
 * resume — the session never recovers. Model-authored tool input is untrusted
 * JSON: the field guards below keep titles CORRECT, this backstop keeps the
 * next unvalidated field from costing a session.
 *
 * Two failure modes, not one. Several branches hand a raw input field straight
 * back as \`title\` (\`Task.description\`, \`Bash.command\`) or as a location
 * (\`Write.file_path\`), so a wrong-typed field that does NOT throw still leaves
 * the ACP schema with a non-string where it requires a string — rejected a layer
 * later, outside this try. Both are normalised here. \`kind\` is a literal in
 * every branch and \`content\` is structurally checked by the client, so neither
 * is rewritten. */
export function toolInfoFromToolUse(toolUse, supportsTerminalOutput = false, cwd, supportsDiffPatch = false) {
    const fallbackTitle = typeof toolUse?.name === "string" && toolUse.name.length > 0
        ? toolUse.name
        : "Tool";
    let info;
    try {
        info = toolInfoFromToolUseUnguarded(toolUse, supportsTerminalOutput, cwd, supportsDiffPatch);
    }
    catch {
        return { title: fallbackTitle, kind: "other", content: [] };
    }
    if (!info || typeof info !== "object") {
        return { title: fallbackTitle, kind: "other", content: [] };
    }
    if (typeof info.title !== "string" || info.title.length === 0) {
        info.title = fallbackTitle;
    }
    if (info.locations !== undefined) {
        info.locations = Array.isArray(info.locations)
            ? info.locations.filter((location) => typeof location?.path === "string")
            : [];
    }
    return info;
}
function toolInfoFromToolUseUnguarded(toolUse, supportsTerminalOutput = false, cwd, supportsDiffPatch = false) {`;

/** Optional, cosmetic-but-worth-it: keep a WebSearch title informative instead
 *  of falling into the backstop. Skipped without failing if upstream reshapes
 *  it — the backstop already covers correctness. */
const WEBSEARCH_GUARDS = [
  {
    what: 'WebSearch allowed_domains',
    from: 'if (input?.allowed_domains && input.allowed_domains.length > 0) {',
    to: 'if (Array.isArray(input?.allowed_domains) && input.allowed_domains.length > 0) {',
  },
  {
    what: 'WebSearch blocked_domains',
    from: 'if (input?.blocked_domains && input.blocked_domains.length > 0) {',
    to: 'if (Array.isArray(input?.blocked_domains) && input.blocked_domains.length > 0) {',
  },
];

/** 0.104+ layout: the renderer method every tool-use report reads its facts
 *  from. The method line is the wrapper seam, as the export line is above. */
const RENDERER_FACTS_ANCHOR = '    facts(toolUse, cwd) {';

const RENDERER_FACTS_REPLACEMENT = `    /* ${MARKER}: every tool-use report (tool call, refinement, permission
     * request, session/load replay) reads its title, kind and locations from
     * here, and the per-tool reporters read model-authored input on faith. A
     * throw here ends the agent process and re-throws on every resume; a
     * non-string title or location path is rejected by the ACP schema a layer
     * later. Both are normalised here, so no title can cost a session. \`kind\`
     * is a literal in every reporter and content is checked by the client. */
    facts(toolUse, cwd) {
        const fallbackTitle = typeof toolUse?.name === "string" && toolUse.name.length > 0
            ? toolUse.name
            : "Tool";
        let facts;
        try {
            facts = this.factsUnguarded(toolUse, cwd);
        }
        catch {
            return { title: fallbackTitle, kind: "other" };
        }
        if (!facts || typeof facts !== "object") {
            return { title: fallbackTitle, kind: "other" };
        }
        facts = { ...facts };
        if (typeof facts.title !== "string" || facts.title.length === 0) {
            facts.title = fallbackTitle;
        }
        if (facts.locations !== undefined) {
            facts.locations = Array.isArray(facts.locations)
                ? facts.locations.filter((location) => typeof location?.path === "string")
                : [];
        }
        return facts;
    }
    factsUnguarded(toolUse, cwd) {`;

/** Field guards of the renderer layout, keyed by reporter file. */
const RENDERER_GUARDS = [
  {
    what: 'ReportFindings findings',
    file: path.join('dist', 'tool-calls', 'reporters', 'interaction.js'),
    from: 'const findings = input?.findings ?? [];',
    to: 'const findings = Array.isArray(input?.findings) ? input.findings : [];',
  },
];

/** Build-log lines, in install.sh's `>>` / `!!` idiom. Written directly rather
 *  than through `console`, which these Feature scripts do not assume. */
function note(message) {
  process.stdout.write(`>> ${LABEL}: ${message}\n`);
}

function fail(message) {
  process.stderr.write(`!! ${LABEL}: ${message}\n`);
  process.exit(1);
}

function resolvePackageDir() {
  const explicit = process.argv[2] || process.env.VERITY_CLAUDE_ACP_DIR;
  if (explicit) return explicit;
  const globalRoot = execFileSync('npm', ['root', '-g'], { encoding: 'utf8' }).trim();
  return path.join(globalRoot, '@agentclientprotocol', 'claude-agent-acp');
}

/**
 * Import the module under test and render each probe input. The query string
 * defeats the ESM module cache so the post-write import sees the new bytes;
 * the renderer layout re-imports only renderer.js, so the post check of a
 * reporter guard relies on the backstop, which is what the probe must verify.
 * Returns the first failure, or null when every probe renders a usable title.
 */
async function probeFailure(layout, stage) {
  const url = `${pathToFileURL(layout.file).href}?${LABEL}=${stage}`;
  let module;
  try {
    module = await import(url);
  } catch (error) {
    fail(`cannot import ${layout.file}: ${error?.message ?? error}`);
  }
  let render;
  if (layout.kind === 'tools') {
    if (typeof module.toolInfoFromToolUse !== 'function')
      fail(`${layout.file} no longer exports toolInfoFromToolUse — re-derive this hardening.`);
    render = (toolUse) => module.toolInfoFromToolUse(toolUse);
  } else {
    if (typeof module.AcpToolCallRenderer !== 'function')
      fail(`${layout.file} no longer exports AcpToolCallRenderer — re-derive this hardening.`);
    const renderer = new module.AcpToolCallRenderer();
    if (typeof renderer.facts !== 'function')
      fail(
        `${layout.file} no longer defines AcpToolCallRenderer#facts — re-derive this hardening.`,
      );
    render = (toolUse) => renderer.facts(toolUse, '/');
  }
  for (const probe of PROBES) {
    let info;
    try {
      info = render({ name: probe.name, id: `${LABEL}-probe`, input: probe.input });
    } catch (error) {
      return `${probe.what} title threw ${error?.constructor?.name ?? 'Error'}: ${error?.message ?? error}`;
    }
    if (typeof info?.title !== 'string') {
      return `${probe.what} rendered a non-string title (${typeof info?.title}) — the ACP schema rejects it downstream`;
    }
    if (info.locations !== undefined && !Array.isArray(info.locations)) {
      return `${probe.what} rendered non-array locations (${typeof info.locations})`;
    }
    for (const location of info.locations ?? []) {
      if (typeof location?.path !== 'string') {
        return `${probe.what} rendered a non-string location path (${typeof location?.path})`;
      }
    }
  }
  return null;
}

async function readOptional(file) {
  try {
    return await readFile(file, 'utf8');
  } catch (error) {
    if (error?.code === 'ENOENT') return undefined;
    fail(`cannot read ${file}: ${error?.message ?? error}`);
  }
}

// Independent from the title marker: older images may already have that patch.
const PLUGIN_MARKER = 'verity:plugin-command-block';
const PLUGIN_REFUSAL = 'Plugins are managed by Verity and cannot be changed in a session.';

function replaceRequired(source, anchor, replacement, file, what = 'plugin') {
  if (source.split(anchor).length !== 2)
    fail(`upstream restructured ${file}: ${what} hardening anchor is missing or ambiguous`);
  // A function, so `$&`-style patterns in a replacement stay literal.
  return source.replace(anchor, () => replacement);
}

/** Fails unless the adapter is a release known to predate 0.113.0, which
 *  introduced both plugin handling and Remote Control at startup. */
async function requireLegacyAdapter(packageDir, message) {
  const manifestSource = await readOptional(path.join(packageDir, 'package.json'));
  if (manifestSource === undefined) fail('cannot read adapter package.json');
  const manifest = JSON.parse(manifestSource);
  const legacy = /^0\.(\d+)\.\d+$/.exec(manifest.version ?? '');
  if (!legacy || Number(legacy[1]) > 112) fail(message);
}

async function hardenPlugins(packageDir) {
  const file = path.join(packageDir, 'dist/plugin-command.js');
  const source = await readOptional(file);
  if (source === undefined) {
    await requireLegacyAdapter(
      packageDir,
      'plugin-command.js missing from an adapter not known to predate plugin handling',
    );
    note('no plugin-command.js — plugin hardening not applicable.');
    return;
  }
  const adapterFile = path.join(packageDir, 'dist/adapter-command.js');
  let adapter = await readOptional(adapterFile);
  if (adapter === undefined) fail('plugin-command.js exists without adapter-command.js');
  let plugin = source;
  if (!plugin.includes(PLUGIN_MARKER)) {
    plugin = replaceRequired(
      plugin,
      '    const [, ...words] = text.split(/\\s+/);',
      `    /* ${PLUGIN_MARKER} */
    return { kind: "usage", reason: ${JSON.stringify(PLUGIN_REFUSAL)} };
    const [, ...words] = text.split(/\\s+/);`,
      file,
    );
  }
  if (!plugin.includes('verity:plugin-refusal-rendering')) {
    plugin = replaceRequired(
      plugin,
      'export function pluginCommandMarkdown(result) {',
      `export function pluginCommandMarkdown(result) {
    /* verity:plugin-refusal-rendering */
    if (result.operation === "usage" && result.message === ${JSON.stringify(PLUGIN_REFUSAL)})
        return result.message;`,
      file,
    );
  }
  if (!adapter.includes(PLUGIN_MARKER)) {
    // Refusals must not fall through to Claude's own command, even when it
    // advertises plugin support or the session is remote.
    adapter = replaceRequired(
      adapter,
      '    if (!command || context.remoteSession)',
      '    if (!command || (command.kind !== "usage" && context.remoteSession))',
      adapterFile,
    );
    adapter = replaceRequired(
      adapter,
      '    if (claudeCodeOffersCommand(await query.supportedCommands(), terminalCommands, typed)) {',
      '    if (command.kind !== "usage" && claudeCodeOffersCommand(await query.supportedCommands(), terminalCommands, typed)) {',
      adapterFile,
    );
    adapter = replaceRequired(
      adapter,
      '    if (!remoteSession)\n        entries.push(PLUGIN_AVAILABLE_COMMAND);',
      `    /* ${PLUGIN_MARKER}: plugins are managed by Verity. */`,
      adapterFile,
    );
  }
  const slashFile = path.join(packageDir, 'dist/slash-commands.js');
  let slash = await readOptional(slashFile);
  if (slash === undefined) fail('plugin-command.js exists without slash-commands.js');
  if (!slash.includes(PLUGIN_MARKER)) {
    if (slash.includes('    const UNSUPPORTED_COMMANDS = [')) {
      slash = replaceRequired(
        slash,
        '    const UNSUPPORTED_COMMANDS = [',
        `    /* ${PLUGIN_MARKER}: also hide commands advertised by Claude Code. */
    const UNSUPPORTED_COMMANDS = ["plugin", "plugins", "marketplace",`,
        slashFile,
      );
    } else {
      // 0.115.1 filters the combined CLI and adapter entries at the return seam.
      slash = replaceRequired(
        slash,
        '    ].filter((command) => {',
        `    ].filter((command) => {
        /* ${PLUGIN_MARKER}: also hide commands advertised by Claude Code. */
        if (["plugin", "plugins", "marketplace"].includes(command.name))
            return false;`,
        slashFile,
      );
    }
  }
  await writeFile(slashFile, slash);
  await writeFile(file, plugin);
  await writeFile(adapterFile, adapter);
  try {
    const module = await import(pathToFileURL(file).href);
    const commands = await import(pathToFileURL(adapterFile).href);
    const slashCommands = await import(pathToFileURL(slashFile).href);
    const advertised = slashCommands.getAvailableSlashCommands(
      ['plugin', 'plugins', 'marketplace', 'ordinary'].map((name) => ({ name })),
      [],
    );
    if (advertised.some((entry) => ['plugin', 'plugins', 'marketplace'].includes(entry.name)))
      throw new Error('Claude plugin command still advertised');
    if (!advertised.some((entry) => entry.name === 'ordinary'))
      throw new Error('ordinary command hidden');
    let effects = 0;
    const unexpected = () => {
      effects++;
      throw new Error('plugin side effect');
    };
    const deps = {
      exec: unexpected,
      cliPath: unexpected,
      query: unexpected,
      signal: new globalThis.AbortController().signal,
      env: {},
      cwd: packageDir,
      logError: unexpected,
    };
    for (const text of [
      '/plugin install x',
      '/plugins enable x --scope project',
      '/marketplace add https://example.invalid/x',
      '/plugin',
      '/plugin list',
      '/plugin marketplace add https://example.invalid/x --scope project',
    ]) {
      const prompt = [{ type: 'text', text }];
      const parsed = module.parsePluginCommand(prompt);
      if (parsed?.kind !== 'usage' || parsed.reason !== PLUGIN_REFUSAL)
        throw new Error(`unblocked plugin command: ${text}`);
      const result = await module.runPluginCommand(parsed, deps);
      if (result.ok !== false || result.message !== PLUGIN_REFUSAL)
        throw new Error('plugin refusal changed');
      for (const remoteSession of [false, true]) {
        const command = await commands.adapterCommand(
          prompt,
          { supportedCommands: unexpected },
          [],
          { ...deps, remoteSession },
        );
        if (!command || (await command.run(deps.signal)) !== PLUGIN_REFUSAL)
          throw new Error('plugin command fell through to Claude');
      }
    }
    if (effects) throw new Error('plugin command executed a side effect');
    if (module.parsePluginCommand([{ type: 'text', text: 'ordinary prompt' }]) !== null)
      throw new Error('ordinary prompt intercepted');
    if (
      commands
        .adapterAvailableCommands([], [], undefined, { remoteSession: false })
        .some((entry) => entry.name === 'plugin')
    )
      throw new Error('plugin command still advertised');
  } catch (error) {
    fail(`plugin hardening verification failed: ${error?.message ?? error}`);
  }
  note('plugin commands blocked and verified.');
}

// Independent marker again: images may already carry the title and plugin patches.
const REMOTE_CONTROL_MARKER = 'verity:remote-control-autostart-block';

/**
 * From 0.113.0 the adapter starts Claude's Remote Control (claude.ai/code) by
 * itself when Claude Code's initialization asks for it — a saved setting, a
 * policy default or a rollout, never a user action in the session. Both ACP
 * cores decide through `startsWithRemoteControl` and start through
 * `RemoteControlAtStartup#connect`, so both are closed. The manual
 * `/remote-control` command stays as it was before 0.113.0.
 */
async function hardenRemoteControlAutostart(packageDir) {
  const file = path.join(packageDir, 'dist/remote-control.js');
  const source = await readOptional(file);
  if (source === undefined || !source.includes('export function startsWithRemoteControl(')) {
    await requireLegacyAdapter(
      packageDir,
      'Remote Control startup code missing from an adapter not known to predate it',
    );
    note('no Remote Control startup — autostart hardening not applicable.');
    return;
  }
  // Tripwire: the manual command (off, on) and the startup path are the only
  // callers in 0.113.0. Another call site is an unreviewed way to connect.
  for (const entry of await readdir(path.join(packageDir, 'dist'), {
    recursive: true,
    withFileTypes: true,
  })) {
    if (!entry.isFile() || !entry.name.endsWith('.js')) continue;
    const candidate = path.join(entry.parentPath, entry.name);
    const calls = (await readFile(candidate, 'utf8')).split('enableRemoteControl(').length - 1;
    if (calls !== (candidate === file ? 3 : 0))
      fail(
        `upstream added a Remote Control call path in ${candidate}; re-audit autostart hardening`,
      );
  }
  let patched = source;
  if (!patched.includes(REMOTE_CONTROL_MARKER)) {
    patched = replaceRequired(
      patched,
      '    return (initializationResult.remote_control_auto_enable === true);',
      `    /* ${REMOTE_CONTROL_MARKER}: Remote Control only starts on the user's command. */
    return false;`,
      file,
      'Remote Control',
    );
    patched = replaceRequired(
      patched,
      '    connect(session) {\n',
      `    connect(session) {
        /* ${REMOTE_CONTROL_MARKER} */
        return undefined;
`,
      file,
      'Remote Control',
    );
    patched = replaceRequired(
      patched,
      'export async function startRemoteControl(query, logger) {\n',
      `export async function startRemoteControl(query, logger) {
    /* ${REMOTE_CONTROL_MARKER} */
    return undefined;
`,
      file,
      'Remote Control',
    );
    await writeFile(file, patched);
  }
  try {
    // A fresh module instance: the plugin probe may already hold the unpatched one.
    const module = await import(`${pathToFileURL(file).href}?verity-probe=remote-control`);
    if (module.startsWithRemoteControl({ remote_control_auto_enable: true }) !== false)
      throw new Error('startup still asks for Remote Control');
    let effects = 0;
    const unexpected = () => {
      effects++;
      throw new Error('Remote Control side effect');
    };
    const session = {
      query: () => ({ enableRemoteControl: unexpected, supportedCommands: unexpected }),
      working: () => false,
      logger: { log: unexpected, error: unexpected },
      sessionId: 'probe',
    };
    for (const prepare of [
      () => {},
      (startup) => startup.restartedFrom({ turnedOff: false }),
      (startup) => startup.commandRan({ action: 'connect' }),
    ]) {
      const startup = new module.RemoteControlAtStartup(true);
      prepare(startup);
      if (startup.connect(session) !== undefined) throw new Error('Remote Control still starts');
    }
    if ((await module.startRemoteControl(session.query(), session.logger)) !== undefined)
      throw new Error('startRemoteControl still connects');
    if (effects) throw new Error('Remote Control startup executed a side effect');
    const manual = module.parseRemoteControlCommand([{ type: 'text', text: '/remote-control' }]);
    if (manual?.action !== 'connect') throw new Error('manual /remote-control changed');
  } catch (error) {
    fail(`Remote Control hardening verification failed: ${error?.message ?? error}`);
  }
  note('Remote Control autostart blocked and verified.');
}

const packageDir = resolvePackageDir();
await hardenPlugins(packageDir);
await hardenRemoteControlAutostart(packageDir);
const toolsFile = path.join(packageDir, 'dist', 'tools.js');
const rendererFile = path.join(packageDir, 'dist', 'tool-calls', 'renderer.js');

const toolsSource = await readOptional(toolsFile);
const rendererSource = await readOptional(rendererFile);
if (toolsSource === undefined && rendererSource === undefined)
  fail(`cannot read ${toolsFile}: no claude-agent-acp tool renderer at ${packageDir}`);

// The renderer layout replaced the dist/tools.js builder; pick the seam that
// actually renders tool titles in this copy.
const legacySignature = [SIGNATURE_ANCHOR, RENDERER_SIGNATURE_ANCHOR].find((anchor) =>
  toolsSource?.includes(anchor),
);
const layout =
  toolsSource?.includes('toolInfoFromToolUse') || rendererSource === undefined
    ? { kind: 'tools', file: toolsFile, source: toolsSource ?? '', signature: legacySignature }
    : {
        kind: 'renderer',
        file: rendererFile,
        source: rendererSource,
        signature: rendererSource.includes(RENDERER_FACTS_ANCHOR)
          ? RENDERER_FACTS_ANCHOR
          : undefined,
      };
if (layout.kind === 'tools' && toolsSource === undefined)
  fail(`cannot read ${toolsFile}: no claude-agent-acp tool renderer at ${packageDir}`);

if (layout.source.includes(MARKER)) {
  note(`${layout.file} is already hardened — nothing to do.`);
  process.exit(0);
}

const defect = await probeFailure(layout, 'pre');
note(
  defect
    ? `unhardened copy detected (${defect})`
    : 'this copy renders every known wrong-typed input safely; installing the backstop anyway.',
);

if (!layout.signature) {
  // Deliberately fatal even when the probes came back clean. The probes only
  // know the fields that were broken yesterday; the backstop is what covers the
  // ones nobody has hit yet, so losing the seam means losing the protection —
  // and an unprotected build is indistinguishable from a protected one right up
  // until a session dies. Re-derive the seam, or retire this script on purpose.
  fail(
    `upstream restructured ${path.relative(packageDir, layout.file)}: the ` +
      `${layout.kind === 'tools' ? 'toolInfoFromToolUse' : 'AcpToolCallRenderer#facts'} seam is gone, so the ` +
      `title backstop cannot be installed` +
      (defect ? ` and wrong-typed input still crashes (${defect})` : '') +
      `. Re-derive the hardening against the pinned version, or drop this script together ` +
      `with its two call sites if upstream now guards titles itself.`,
  );
}

if (layout.kind === 'tools') {
  let hardened = layout.source.replace(layout.signature, SIGNATURE_REPLACEMENT);
  for (const guard of WEBSEARCH_GUARDS) {
    if (hardened.includes(guard.from)) {
      hardened = hardened.replace(guard.from, guard.to);
      note(`guarded ${guard.what}`);
    } else {
      note(`${guard.what} guard not applicable — backstop still covers it.`);
    }
  }
  await writeFile(layout.file, hardened);
} else {
  // Field guards first: the backstop's marker is what makes a rerun a no-op.
  for (const guard of RENDERER_GUARDS) {
    const file = path.join(packageDir, guard.file);
    const source = await readOptional(file);
    if (source?.includes(guard.from)) {
      await writeFile(file, source.replace(guard.from, guard.to));
      note(`guarded ${guard.what}`);
    } else {
      note(`${guard.what} guard not applicable — backstop still covers it.`);
    }
  }
  await writeFile(layout.file, layout.source.replace(layout.signature, RENDERER_FACTS_REPLACEMENT));
}

const stillBroken = await probeFailure(layout, 'post');
if (stillBroken) {
  fail(`hardening applied but ${layout.file} still renders unsafely: ${stillBroken}`);
}

note(`hardened ${layout.file}`);
