import { describe, expect, it } from 'vitest';
import { packageInstallSummary, packageInstallDecision } from './packageInstallSummary.js';

describe('packageInstallSummary', () => {
  it('distinguishes Skip from cancellation and gives setup its own action', () => {
    expect(packageInstallDecision(true, 'secondary')).toEqual({
      behavior: 'allow',
      updatedInput: { action: 'skip' },
    });
    expect(packageInstallDecision(true, 'primary')).toEqual({
      behavior: 'allow',
      updatedInput: { action: 'configure' },
    });
    expect(packageInstallDecision(false, 'secondary')).toEqual({ behavior: 'deny' });
    expect(packageInstallDecision(false, 'primary')).toEqual({
      behavior: 'allow',
      updatedInput: { action: 'install' },
    });
  });
  it.each(['npm', 'pnpm', 'yarn', 'bun', 'pip', 'uv'])(
    'offers the same setup choice for supported %s',
    (manager) => {
      const summary = packageInstallSummary({
        command: `${manager} install example`,
        manager,
        supported: true,
      });
      expect(summary).toMatchObject({
        command: `${manager} install example`,
        supported: true,
        allowLabel: 'Use 3-day delay',
        denyLabel: 'No delay',
      });
      expect(summary?.explanation).toContain('at least 3 days');
    },
  );

  it('offers an explicit install or cancel decision when protection cannot be configured', () => {
    const summary = packageInstallSummary({
      command: 'yarn add example',
      manager: 'Yarn 1',
      supported: false,
    });
    expect(summary).toMatchObject({
      supported: false,
      allowLabel: 'Install anyway',
      denyLabel: 'Cancel',
    });
    expect(summary?.explanation).toContain("can't delay new versions for Yarn 1");
  });

  it.each([null, [], {}, { command: 'npm install', manager: 'npm', supported: 'true' }])(
    'does not claim protection for malformed input',
    (input) => {
      expect(packageInstallSummary(input)).toBeNull();
    },
  );
});

describe('one-time npm exceptions', () => {
  const request = {
    manager: 'npm',
    supported: false,
    command:
      'npm ci\nRelease-age exception for this installation only (7 days):\n' +
      'one@2: available 2026-12-17T14:15:36.924Z\n@org/two@1: available 2026-12-16T12:15:10.000Z',
    packages: ['one@2', '@org/two@1'],
    minimumAgeDays: 7,
  };

  it('only considers the whole install eligible after the last package clears the wait', () => {
    expect(packageInstallSummary(request)).toMatchObject({
      command: request.command,
      exception: {
        command: 'npm ci',
        packages: request.packages,
        days: 7,
        waitEnds: 'Dec 17, 2026 at 14:15:37 UTC',
      },
      denyLabel: 'Cancel',
      allowLabel: 'Skip wait once',
    });
  });
  it('includes the year for multi-year delays', () => {
    const command = request.command.replace('7 days', '730 days').replaceAll('2026-', '2028-');
    expect(
      packageInstallSummary({ ...request, command, minimumAgeDays: 730 })?.exception?.waitEnds,
    ).toBe('Dec 17, 2028 at 14:15:37 UTC');
  });
  it('keeps the original command if a date does not match the structured packages', () => {
    const command = request.command.replace('one@2', 'different@2');
    expect(packageInstallSummary({ ...request, command })?.exception).toMatchObject({
      command,
      packages: request.packages,
      waitEnds: null,
    });
  });
  it('does not infer an exception from command text alone', () => {
    expect(packageInstallSummary({ ...request, packages: undefined })).toMatchObject({
      exception: null,
      allowLabel: 'Install anyway',
    });
  });
});
