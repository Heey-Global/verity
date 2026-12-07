import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { VERITY_CONTROL_SYSTEM_PROMPT } from './server.js';

// The control-plane system prompt is a set of claims about a deployment the agent cannot
// inspect. It promised server-provided git and GitHub credentials — true only while
// control-plane turns ran in-process on the Server host. In the sealed-runner deployment the
// token mint refuses a `control_plane` project outright, no gh-token capability is mounted,
// and there is no `gh` binary, so the promise sent the agent down a path that cannot work and
// made the resulting failure look like a bug to hunt. Pin the corrections.
describe('VERITY_CONTROL_SYSTEM_PROMPT', () => {
  it('does not promise GitHub or git credentials it does not have', () => {
    expect(VERITY_CONTROL_SYSTEM_PROMPT).not.toContain('You do not need your own GitHub token');
    expect(VERITY_CONTROL_SYSTEM_PROMPT).not.toMatch(/use the configured git and gh credentials/u);
    expect(VERITY_CONTROL_SYSTEM_PROMPT).not.toMatch(/push branches, and open pull requests/u);
  });

  it('states the four capabilities the sealed runner actually lacks', () => {
    expect(VERITY_CONTROL_SYSTEM_PROMPT).toContain('No GitHub credentials');
    expect(VERITY_CONTROL_SYSTEM_PROMPT).toContain('No commit signing');
    expect(VERITY_CONTROL_SYSTEM_PROMPT).toContain('No usable repository checkout');
    expect(VERITY_CONTROL_SYSTEM_PROMPT).toContain('No Docker daemon');
  });

  /**
   * The Runner no longer mounts the host Docker socket (ADR 0006). A prompt that still
   * pointed at the socket would send the agent to a path that answers "no such file" and
   * invite it to hunt for another way to the daemon. The tool it names has to be the one
   * the gateway actually serves, or the agent would ask for a tool that does not exist.
   */
  it('sends Docker diagnostics through the served tool, never the socket', () => {
    const capabilities = JSON.parse(
      readFileSync(
        new URL('../../../agent/tools/docker/capabilities.json', import.meta.url),
        'utf8',
      ),
    ) as { readonly compatibility: { readonly name: string; readonly operation: string } }[];
    const tools = new Set(capabilities.map((entry) => entry.compatibility.name));
    expect(tools).toEqual(new Set(['verity_docker']));
    const [tool] = tools;
    expect(VERITY_CONTROL_SYSTEM_PROMPT).toContain(`\`${tool}\``);
    // Every operation the prompt names in code spans must be one the tool serves.
    const operations = new Set(capabilities.map((entry) => entry.compatibility.operation));
    const named = [...VERITY_CONTROL_SYSTEM_PROMPT.matchAll(/`([a-z]+_[a-z_]+)`/gu)]
      .map((match) => match[1]!)
      .filter((name) => /^(?:list|read|inspect|restart|stop|start)_/u.test(name));
    expect(named.length).toBeGreaterThan(0);
    for (const name of named) expect(operations, name).toContain(name);
    expect(VERITY_CONTROL_SYSTEM_PROMPT).not.toContain('docker.sock');
    expect(VERITY_CONTROL_SYSTEM_PROMPT).not.toMatch(/`docker (?:ps|logs|inspect|exec)/u);
  });

  it('sends repo work to a project session instead of leaving the agent to improvise', () => {
    expect(VERITY_CONTROL_SYSTEM_PROMPT).toContain('repo work belongs in a project session');
    expect(VERITY_CONTROL_SYSTEM_PROMPT).toContain('committing through the GitHub API');
  });

  it('keeps the standing rules that are still true', () => {
    expect(VERITY_CONTROL_SYSTEM_PROMPT).toContain('Never merge pull requests by yourself');
    expect(VERITY_CONTROL_SYSTEM_PROMPT).toContain('Never print secret values');
  });
});
