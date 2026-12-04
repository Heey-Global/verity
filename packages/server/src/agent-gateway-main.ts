// The gateway lives in `@verity/vault`. Deployments, self-update and smoke checks
// start it as `packages/server/dist/agent-gateway-main.js`; this path stays a
// forwarder so existing installations keep working unchanged.
import '@verity/vault/main';
