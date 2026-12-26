# Local network guard probe

Runs the guard container from [ADR 0043](../../../docs/adr/0043-local-network-approvals.md)
exactly as the Server creates it (`packages/server/src/local-network-guard-spec.ts`) against a
real Docker daemon with runc and gVisor sandboxes. All devices are synthetic and live in one
network namespace of a disposable, privileged container without a network of its own.

Every blocked target is first reached without the guard, and again after the rules were
removed. A receiver that never answered therefore fails the run instead of passing as a block.

The [workflow](../../../.github/workflows/local-network.yml) runs `ci.sh`. It covers systemd
only as far as the stored unit's command: the probe runs that command itself, because the
container has no systemd.
