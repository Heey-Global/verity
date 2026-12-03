import type { StreamingRedactorProfile } from '@verity/secret-contracts';
import type { EmbeddedServerConfig } from './embedded.js';

// Shared by the buildEmbeddedServer suites so their fixtures cannot drift apart.
const SECRET_JOB_REDACTOR: StreamingRedactorProfile = {
  id: 'redactor-1',
  version: 1,
  implementationDigest: 'd'.repeat(64),
  algorithm: 'byte-longest-first-v1',
  minimumSecretBytes: 4,
  maximumSecretBytes: 4096,
  maximumActiveSecrets: 64,
  maximumInputChunkBytes: 65_536,
  maximumScanComparisons: 8_388_608,
  maximumOutputBytes: 1_048_576,
  replacement: '[REDACTED]',
};

export function secretJobsConfig(): NonNullable<EmbeddedServerConfig['secretJobs']> {
  return {
    resolveSecrets: () => Promise.resolve(new Map()),
    authorizeWorkload: () => Promise.resolve(true),
    authorizeCurrentClaims: () => Promise.resolve(true),
    authorizeProviderAdministration: () => Promise.resolve(true),
    redactorProfile: SECRET_JOB_REDACTOR,
    executorImageRepository: 'ghcr.io/heey-global/verity/secret-job-worker',
    createAuthorization: () => ({
      request: () => Promise.resolve({ approvalId: 'approval-1' }),
      decide: () => Promise.resolve({ decision: 'denied' }),
    }),
    authorizeInvocation: () => Promise.resolve(true),
  };
}

export const testProjectRelayConfig = {
  projectRelayImage: `ghcr.io/heey-global/verity/verity-project-relay@sha256:${'0'.repeat(64)}`,
  projectRelayGid: process.getgid?.() ?? 1000,
  dataVolume: 'verity-test-data',
  dataVolumeRoot: '/tmp',
  claudeEgressGatewayUrl: 'https://verity:9443',
  codexEgressGatewayUrl: 'https://verity:9444',
  claudeConnectorPort: 9444,
  // Claude routing has one target, so a Docker-backed server must name the
  // gateway and the control plane behind it.
  agentGatewayUrl: 'https://verity-agent-gateway:9443',
  agentGatewayClaudePort: 9443,
  agentGatewayControlSocket: '/tmp/verity-test-agent-gateway.sock',
  agentGatewayUnsealKey: 'test-unseal-key',
} as const;
