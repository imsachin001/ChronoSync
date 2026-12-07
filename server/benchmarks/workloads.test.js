import { createWorkloads } from './workloads.js';

describe('benchmark workload inventory', () => {
  const suites = createWorkloads(new Date('2026-12-01T00:00:00.000Z'));

  test('retains the six explain cases from the original measurement script', () => {
    expect(suites.measure).toHaveLength(6);
    expect(suites.measure[4].id).toBe('pending-tasks-legacy-count-label');
  });

  test('retains the four scale cases without adding an undocumented limit', () => {
    expect(suites.scale).toHaveLength(4);
    expect(suites.scale[3].mongoSort).toEqual({ completedAt: -1 });
    expect(suites.scale[3].prismaOrderBy).toEqual({ completedAt: 'desc' });
  });
});
