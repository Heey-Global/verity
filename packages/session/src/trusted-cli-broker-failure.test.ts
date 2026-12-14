import { describe, expect, it } from 'vitest';
import {
  describeTrustedCliBrokerFailure,
  parseTrustedCliBrokerFailure,
} from './trusted-cli-broker-failure.js';

const command = ['/usr/bin/true', 'a', 'b', 'c', 'd'];

describe('trusted CLI broker failure', () => {
  it('keeps the missing-operand code and names the refused command element', () => {
    const failure = parseTrustedCliBrokerFailure(
      {
        phase: 'validation',
        cause: 'validation failed',
        code: 'validation_file_operand_missing',
        argumentIndex: 2,
        detail: 'private-secret',
      },
      command,
    );
    expect(failure).toEqual({
      phase: 'validation',
      cause: 'validation failed',
      code: 'validation_file_operand_missing',
      commandIndex: 3,
    });
    expect(describeTrustedCliBrokerFailure(failure!)).toBe(
      ' Broker phase: validation; cause: validation failed. Error code: validation_file_operand_missing. Refused element: command[3].',
    );
  });

  it.each([
    ['the last argument', { phase: 'validation', argumentIndex: 3 }, 4],
    ['past the command that was sent', { phase: 'validation', argumentIndex: 4 }, undefined],
    ['negative', { phase: 'validation', argumentIndex: -1 }, undefined],
    ['fractional', { phase: 'validation', argumentIndex: 1.5 }, undefined],
    ['a string', { phase: 'validation', argumentIndex: '2' }, undefined],
    ['outside validation', { phase: 'materialization', argumentIndex: 2 }, undefined],
  ])('accepts an argument index only when it is valid: %s', (_, frame, commandIndex) => {
    const failure = parseTrustedCliBrokerFailure(
      { ...frame, cause: `${frame.phase} failed` },
      command,
    );
    expect(failure?.commandIndex).toBe(commandIndex);
  });

  it('drops codes and frames outside the closed vocabulary', () => {
    expect(
      parseTrustedCliBrokerFailure(
        { phase: 'validation', cause: 'validation failed', code: 'private-secret' },
        command,
      ),
    ).toEqual({ phase: 'validation', cause: 'validation failed' });
    expect(
      parseTrustedCliBrokerFailure({ phase: 'validation', cause: 'private-secret' }, command),
    ).toBeUndefined();
  });
});
