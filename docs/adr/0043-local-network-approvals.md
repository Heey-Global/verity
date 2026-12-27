# ADR 0043 — Local network access needs an approval

- Status: accepted
- Date: 2026-12-26
- Builds on: [ADR 0002](0002-credential-and-isolation-architecture.md) (sandbox isolation)

## Context

A project sandbox runs repository code and its dependencies. People run Verity at home or
in an office network and reach other devices through a VPN such as Tailscale. Sandboxes need
the internet for ordinary work, but a dependency has no reason to reach a NAS, a printer or a
service on the Docker host unless someone wants it to.

Network protection ([project egress enforcement](../project-egress-enforcement.md)) covers
every destination, is experimental, and needs an accepted host profile. The local network
needs a default that works on every supported Docker host.

## Decision

Sandboxes reach the internet as before. Everything on the operator's own network needs an
approval: private IPv4 and IPv6 addresses, `100.64.0.0/10`, and the Docker host itself.

- **Same approvals as other network rules.** A refused connection becomes a network card with
  Deny, Allow once and Allow for this project. Rules name one address, protocol and port and
  belong to the project. Loopback, link-local addresses with the cloud metadata endpoint, and
  VPN service addresses can never be allowed.
- **A guard container enforces it.** The Server starts `verity-local-network-guard` from its
  own image, in the host's network namespace with `NET_ADMIN` as its only capability. It owns
  one nftables table, `verity_local_network`, and no other rules. Rules match the bridge of
  each project network, so labels or addresses a sandbox chooses do not matter. The
  guard is a trusted host component like the Server: it can write systemd units, which
  equals root on the host. It reads no project data, has no Docker socket and accepts only
  the Server's requests. Because the guard ships in the Server image, every update brings it along without the installer.
- **Its own current nft.** The guard reads the host's whole ruleset, including tables written
  by the host's nft. An older nft can crash on those, so the image ships a current one with
  its libraries instead of the one from its base distribution.
- **Rules before sandboxes.** The Server confirms the rules before it starts a sandbox. Docker
  restarts sandboxes by itself after a host reboot, so the guard also stores its rules in
  `/etc/verity-local-network` with a systemd unit that loads them before Docker.
- **Removing a rule ends its connections.** A sandbox's outgoing packets are always checked;
  only replies to connections opened from outside pass without a rule.
- **Name servers stay reachable**, on port 53 only: the host's own for sandboxes and image
  build steps, and for sandboxes also those in `VERITY_SANDBOX_DNS_SERVERS` and in `dns` of
  `/etc/docker/daemon.json`.
- **Helpers follow the project.** Verity's short-lived Git helper beside a sleeping project
  reads configuration the sandbox can write, so it runs on the project's guarded network.
- **Image build steps are covered too**, without the option to ask for an approval.
- **A missing block is visible, not fatal.** If the guard cannot run, sandboxes still start.
  Home and the Sandbox and Network pages then say that the local network is open, why, and
  what to do. The Server logs the details.

## Consequences

- Existing projects lose unapproved access to local devices with the update. Home says so for
  30 days, until it is dismissed.
- Connections the Server makes itself are unaffected: network shares, MCP servers, Forgejo.
- The first connection to a new device fails and has to be repeated after the approval.
- Rules hold addresses, not names. A device whose address changes needs a new approval.
- On hosts without systemd or `/usr/sbin/nft`, the rules return after a reboot only once the
  guard runs. The Server logs a warning when the unit cannot be stored.
- Devices that use public IPv6 addresses cannot be told apart from the internet. Project
  networks have no IPv6 unless the Docker daemon enables it by default.
- Verity Control is not covered. Its Runner is a trusted control-plane component on the
  Server's own network ([SECURITY.md](../../SECURITY.md)), and its Network page makes no
  claim about the local network.
- Name servers passed to `dockerd` as `--dns` are not detected; set them in `daemon.json` or
  `VERITY_SANDBOX_DNS_SERVERS`.
- A Server release from before this decision neither runs the guard nor offers approvals.
  After going back to one, [remove the guard](../../deploy/README.md#local-network-guard).
- One guard runs per Docker host. A second Verity installation on the same host keeps its
  sandboxes without the block and reports that.
