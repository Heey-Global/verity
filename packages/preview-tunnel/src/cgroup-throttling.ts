import { readFileSync } from 'node:fs';

const CGROUP_CPU_STAT = '/sys/fs/cgroup/cpu.stat';

/**
 * Cumulative CFS throttling of this container (cgroup v2). A CPU limit that is
 * hit stalls the edge in slices too short for the loop probe to see one by one,
 * so the count is the only record of it from inside the process.
 */
export function cgroupThrottling(): { periods: number; usec: number } | undefined {
  let stat: string;
  try {
    stat = readFileSync(CGROUP_CPU_STAT, 'utf8');
  } catch {
    return undefined;
  }
  const periods = /^nr_throttled (\d+)$/m.exec(stat)?.[1];
  const usec = /^throttled_usec (\d+)$/m.exec(stat)?.[1];
  if (periods === undefined || usec === undefined) return undefined;
  return { periods: Number(periods), usec: Number(usec) };
}
