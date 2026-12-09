/**
 * The closed, secret-safe description of a spawn-broker refusal as it reaches
 * the Server. Everything here is checked against a fixed vocabulary, because
 * the broker frame crosses a privilege boundary and its free text can carry
 * argv or secret values.
 */
import { isObject } from './supervisor-trusted-cli-request.js';

const PHASES = ['validation', 'materialization', 'launch-spec', 'spawn'] as const;
export type TrustedCliBrokerFailurePhase = (typeof PHASES)[number];

const CODES = [
  'validation_path_missing',
  'validation_path_permissions',
  'validation_path_symlink_loop',
  'validation_failed',
  'validation_invalid_request',
  'validation_argv_too_large',
  'validation_path_not_immutable',
  'validation_command_not_executable',
  'validation_operand_not_regular_file',
  'validation_path_directory_not_immutable',
  'validation_isolated_interpreter_location',
  'validation_cwd_outside_worktree',
  'validation_invalid_entry_attestation',
  'validation_entry_outside_worktree',
  'validation_entry_not_regular_file',
  'validation_entry_hash_changed',
  'validation_entry_missing_worktree',
  'validation_entry_worktree_mismatch',
  'validation_entry_project_path_mismatch',
  'validation_invalid_argv_policy',
  'validation_argv_policy_denied',
  'validation_interpreter_module_mutable',
  'validation_interpreter_option_mutable',
  'validation_env_option_mutable',
  'validation_code_loading_environment_mutable',
  'validation_interpreter_operand_missing',
  'validation_file_operand_missing',
  'validation_script_isolation_unavailable',
  'validation_egress_proxy_unavailable',
  'materialization_secret_file_exists',
  'materialization_path_permissions',
  'materialization_path_missing',
  'materialization_storage_full',
  'materialization_read_only',
  'materialization_failed',
  'launch_spec_failed',
  'spawn_failed',
] as const;
export type TrustedCliBrokerFailureCode = (typeof CODES)[number];

export interface TrustedCliBrokerFailure {
  phase: TrustedCliBrokerFailurePhase;
  cause: string;
  code?: TrustedCliBrokerFailureCode;
  correlationId?: string;
  /** Index into the request's `command` array of the refused element. */
  commandIndex?: number;
}

export function parseTrustedCliBrokerFailure(
  candidate: unknown,
  command: readonly string[],
): TrustedCliBrokerFailure | undefined {
  if (
    !isObject(candidate) ||
    !PHASES.includes(candidate.phase as TrustedCliBrokerFailurePhase) ||
    candidate.cause !== `${String(candidate.phase)} failed`
  ) {
    return undefined;
  }
  const argumentIndex = candidate.argumentIndex;
  return {
    phase: candidate.phase as TrustedCliBrokerFailurePhase,
    cause: candidate.cause,
    ...(CODES.includes(candidate.code as TrustedCliBrokerFailureCode)
      ? { code: candidate.code as TrustedCliBrokerFailureCode }
      : {}),
    ...(typeof candidate.correlationId === 'string' &&
    /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/u.test(candidate.correlationId)
      ? { correlationId: candidate.correlationId }
      : {}),
    // The broker counts arguments after the executable; the agent wrote them
    // as one `command` array that starts with it.
    ...(candidate.phase === 'validation' &&
    typeof argumentIndex === 'number' &&
    Number.isSafeInteger(argumentIndex) &&
    argumentIndex >= 0 &&
    argumentIndex < command.length - 1
      ? { commandIndex: argumentIndex + 1 }
      : {}),
  };
}

export function describeTrustedCliBrokerFailure(failure: TrustedCliBrokerFailure): string {
  const code =
    failure.code === undefined
      ? ''
      : ` Error code: ${failure.code}.${
          failure.correlationId === undefined ? '' : ` Correlation ID: ${failure.correlationId}.`
        }`;
  const element =
    failure.commandIndex === undefined
      ? ''
      : ` Refused element: command[${String(failure.commandIndex)}].`;
  return ` Broker phase: ${failure.phase}; cause: ${failure.cause}.${code}${element}`;
}
