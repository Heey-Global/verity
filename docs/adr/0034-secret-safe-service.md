# ADR 0034 — Secret Safe service

**Status:** Accepted · **Date:** 2026-12-04

## Decision

Extend the agent credential gateway into a separate Safe service. The Server
owns project membership, approval workflows and audit attribution. The Safe
owns secret retrieval and performs credentialed operations within its process
where possible. A project can use more than one storage provider. Ownership
and storage provider are independent.

The target ownership scopes are system, project, personal and explicitly
shared groups, with separate keys. System secrets serve fixed Verity
operations. Project members with Code can approve scoped use, and members
with Manage administer project secrets. Personal credentials belong to the
initiating person. Shared groups grant access to named projects. Existing
personal Doppler connections retain their rules.

Prefer destination-bound requests and signing inside the Safe. Known provider
destinations can be suggested. A person confirms any new destination binding.
A future tool placeholder is scoped to an approved invocation, trusted runtime
identity, destination and lifetime. Plaintext delivery requires separate,
explicit approval that explains that the receiving process can copy the value.
Policy can prohibit plaintext entirely. Failure of protected delivery never
triggers an automatic downgrade.

## Rollout

1. Introduce a common access interface for brokered HTTP, trusted CLI and
   managed dev servers. Record the references, actor, delivery mode and
   destination when applicable in the existing audit chain.
2. Extract the gateway into an independent package and move Doppler value
   retrieval, HTTP injection, signing and response protection into it. Keep
   the existing gateway entry point for deployments. Check service capabilities
   before issuing requests. CLI and dev server delivery still pass through the
   Server.
3. Add built-in storage, scoped keys and membership policy. Review gateway key
   storage, control-channel authentication, authenticated database field
   bindings and audit-chain integrity.
4. Add destination-bound placeholders for project secrets and supported tools
   ([ADR 0036](0036-destination-bound-secret-placeholders.md)).
5. Add per-use device approval for selected secrets, canaries and an emergency
   stop ([ADR 0038](0038-device-signed-approvals.md)).
6. Support a separate Safe host and short-lived provider credentials via OIDC.

## Security boundary

The first two steps isolate HTTP secret values from routine processing in the
Server. The Server still decrypts each Doppler credential needed for a request.
It can use that credential directly if compromised. Root on the shared host
can reach both processes. Access to a permitted upstream can still authorize
harmful actions or reveal upstream data. Plaintext recipients can copy values.

The dormant Secret Job integration and unrelated Server credentials retain
their existing paths during this rollout.

## References

- [ADR 0010 — Agent Credential Gateway](0010-agent-credential-gateway.md)
- [ADR 0011 — Pragmatic Secret Brokerage](0011-pragmatic-secret-brokerage.md)
- [ADR 0031 — Multiple Doppler connections](0031-multiple-doppler-connections.md)
