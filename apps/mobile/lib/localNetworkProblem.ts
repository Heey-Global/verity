import type { LocalNetworkProblem } from '@verity/mobile';

/** What is missing, and what a person who runs the server can do about it. */
const PROBLEMS: Record<LocalNetworkProblem, { cause: string; action: string }> = {
  firewall_rules: {
    cause: 'The server’s firewall did not accept the rules.',
    action: 'Update Verity. If it stays open, the server logs name the reason.',
  },
  guard_container: {
    cause: 'Docker could not start the container that sets the rules.',
    action: 'Check on the server that Docker runs and has free disk space.',
  },
  guard_unreachable: {
    cause: 'The container that sets the rules does not answer.',
    action: 'Restart the container verity-local-network-guard on the server.',
  },
  other_installation: {
    cause: 'Another Verity installation on this server already sets the rules.',
    action: 'Only one installation per server can use the block.',
  },
  no_container_image: {
    cause: 'Verity does not run from its container image.',
    action: 'The block needs the standard installation.',
  },
  internal: {
    cause: 'The block could not be set up.',
    action: 'The server logs name the reason.',
  },
};

export function localNetworkProblemText(problem: LocalNetworkProblem | undefined): {
  cause: string;
  action: string;
} {
  return PROBLEMS[problem ?? 'internal'];
}
