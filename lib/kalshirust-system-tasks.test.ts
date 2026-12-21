import { describe, expect, it } from 'vitest';
import { cleanSystemTasks, MAX_TASKS_PER_NODE, MAX_TASK_LENGTH } from './kalshirust-system-tasks';

describe('cleanSystemTasks', () => {
  it('keeps known nodes and drops unknown ones and non-strings', () => {
    expect(cleanSystemTasks({ bot: ['a', 5, '  b  '], nope: ['x'], hermes: 'x' })).toEqual({ bot: ['a', 'b'] });
  });
  it('caps count and length', () => {
    const out = cleanSystemTasks({ bot: Array.from({ length: 20 }, () => 'x'.repeat(500)) });
    expect(out.bot).toHaveLength(MAX_TASKS_PER_NODE);
    expect(out.bot[0]).toHaveLength(MAX_TASK_LENGTH);
  });
  it('rejects non-objects', () => {
    expect(cleanSystemTasks(null)).toEqual({});
    expect(cleanSystemTasks([1])).toEqual({});
  });
});
