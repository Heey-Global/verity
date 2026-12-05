import type { SecretAccess } from './secret-access.js';
import { assertBrokeredDopplerBinding } from './brokered-doppler-binding.js';
import { createHash } from 'node:crypto';
import type { TrustedCliOutputStore } from './trusted-cli-output.js';
import {
  collectTrustedCliOutput,
  createTrustedCliOutputRedactors,
  type TrustedCliOutputOptions,
} from './trusted-cli-output-stream.js';

import {
  canonicalJson,
  trustedCliRequestSchema,
  type TrustedCliEntryScript,
} from '@verity/secret-contracts';
import {
  referencedSnapshot,
  type BrokeredHttpProjectBinding,
  type BrokeredToolCall,
} from './brokered-http-tool.js';

export type TrustedCliToolResult = {
  exitCode: number;
  exitCodeKnown?: false;
  stdout: string;
  stderr: string;
  timedOut?: true;
  truncated?: true;
  outputMode?: 'stream-v1';
  terminationReason?:
    | 'process_exit'
    | 'timeout'
    | 'output_limit'
    | 'redaction_failure'
    | 'storage_failure'
    | 'transport_failure';
  stdoutBytes?: number;
  stderrBytes?: number;
  terminationRequested?: true;
  invocationId?: string;
  outputAvailable?: true;
  previewTruncated?: true;
};

const fatalUtf8Decoder = new TextDecoder('utf-8', { fatal: true });

export function createTrustedCliTool(options: {
  requireApprovalBinding?: boolean;
  outputStore?: TrustedCliOutputStore;
  getProjectBindings: (projectId: string) => Promise<readonly BrokeredHttpProjectBinding[]>;
  secretAccess: Pick<SecretAccess, 'release' | 'recordUse'>;
  consumeApproval: (input: {
    projectId: string;
    sessionId: string;
    turnId: string;
    callId: string;
    requestHash: string;
  }) => Promise<boolean>;
}) {
  return async (
    projectId: string,
    sessionId: string,
    turnId: string,
    call: BrokeredToolCall,
    execute: (
      input: {
        turnId: string;
        correlationId: string;
        secrets: readonly {
          secretAlias: string;
          env: string;
          injection?: 'env' | 'file';
          secret: string;
          encoding?: 'base64';
        }[];
        command: readonly string[];
        entryScript?: TrustedCliEntryScript;
      },
      options?: TrustedCliOutputOptions,
    ) => Promise<TrustedCliToolResult>,
  ): Promise<TrustedCliToolResult> => {
    if (call.name !== 'verity_secret_run') {
      throw new Error('invalid trusted CLI tool call');
    }
    const request = trustedCliRequestSchema.parse(call.input);
    if (options.requireApprovalBinding && call.approvedBinding === undefined)
      throw new Error('approved Doppler binding is required');
    const references = request.secrets.map((entry) => entry.secretAlias);
    const current = async () =>
      referencedSnapshot(await options.getProjectBindings(projectId), references);
    const bindings = await options.getProjectBindings(projectId);
    const binding = referencedSnapshot(bindings, references);
    assertBrokeredDopplerBinding(binding, call.approvedBinding);
    const requestHash = createHash('sha256')
      .update(canonicalJson({ tool: call.name, request }))
      .digest('hex');
    if (
      !(await options.consumeApproval({
        projectId,
        sessionId,
        turnId,
        callId: call.consumptionId ?? call.id,
        requestHash,
      }))
    ) {
      throw new Error('trusted CLI approval was already consumed');
    }
    assertBrokeredDopplerBinding(await current(), binding);
    const resolved: Uint8Array[] = [];
    try {
      const secrets: {
        secretAlias: string;
        env: string;
        injection?: 'env' | 'file';
        secret: string;
      }[] = [];
      // Resolve every alias before spawning anything. A run that would die on its
      // third secret must not have already started the command with the first two
      // in its environment.
      for (const entry of request.secrets) {
        const raw = await options.secretAccess.release(bindings, {
          projectId,
          reference: entry.secretAlias,
          person: { sessionId, turnId },
        });
        resolved.push(raw);
        let secret: string;
        let encoding: 'base64' | undefined;
        if (entry.injection === 'file') {
          secret = Buffer.from(raw).toString('base64');
          encoding = 'base64';
        } else {
          try {
            secret = fatalUtf8Decoder.decode(raw);
          } catch {
            throw new Error(`trusted CLI secret ${entry.secretAlias} is not valid UTF-8`);
          }
        }
        if (secret.length === 0 || (encoding === undefined && secret.includes('\0'))) {
          throw new Error(
            `trusted CLI secret ${entry.secretAlias} is not valid for environment injection`,
          );
        }
        secrets.push({
          secretAlias: entry.secretAlias,
          env: entry.env,
          ...(entry.injection === undefined ? {} : { injection: entry.injection }),
          secret,
          ...(encoding === undefined ? {} : { encoding }),
        });
      }
      const input = {
        turnId,
        correlationId: call.id,
        secrets,
        command: request.command,
        ...(request.entryScript === undefined ? {} : { entryScript: request.entryScript }),
      };
      const dispatch: typeof execute = async (execution, streamOptions) => {
        assertBrokeredDopplerBinding(await current(), binding);
        await options.secretAccess.recordUse?.({
          projectId,
          person: { sessionId, turnId },
          references,
          delivery: 'cli',
          sources: bindings,
        });
        if (options.secretAccess.recordUse !== undefined)
          assertBrokeredDopplerBinding(await current(), binding);
        return execute(execution, streamOptions);
      };
      const redactors =
        options.outputStore === undefined ? undefined : createTrustedCliOutputRedactors(resolved);
      if (options.outputStore !== undefined && redactors !== undefined) {
        return await collectTrustedCliOutput(
          options.outputStore,
          { projectId, sessionId },
          redactors,
          (streamOptions) => dispatch(input, streamOptions),
        );
      }
      return await dispatch(input);
    } finally {
      for (const secret of resolved) secret.fill(0);
    }
  };
}
