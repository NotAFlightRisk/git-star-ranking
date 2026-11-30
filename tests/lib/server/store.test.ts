import { beforeEach, describe, expect, it, vi } from 'vitest';

const files: Record<string, unknown> = { meta: { at: 1 }, 'hist/users': { total: 2 } };
const reads: string[] = [];
let failures = 0;
const count = (key: string) => reads.filter((read) => read === key).length;

let boards: typeof import('../../../src/lib/server/boards.ts');

beforeEach(async () => {
  reads.length = 0;
  failures = 0;
  vi.resetModules();
  const { env } = await import('cloudflare:workers');
  const get = async (key: string) => {
    reads.push(key);
    if (failures-- > 0) throw new Error('get: We encountered an internal error. (10001)');
    return { json: async () => files[key] };
  };
  Object.assign(env, { SNAPSHOTS: { get } });
  boards = await import('../../../src/lib/server/boards.ts');
});

describe('snapshot reads', () => {
  it('reads each object once, however many ask at the same time', async () => {
    const asks = Array.from({ length: 5 }, () => [boards.readMeta(), boards.spread('users')]);
    await Promise.all(asks.flat());
    expect([count('meta'), count('hist/users')]).toEqual([1, 1]);
  });

  it('has a second go when R2 hiccups', async () => {
    failures = 1;
    expect(await boards.readMeta()).toEqual(files.meta);
    expect(count('meta')).toBe(2);
  });

  it('asks again rather than hanging on to a read that failed', async () => {
    failures = 2;
    await expect(boards.readMeta()).rejects.toThrow('10001');
    expect(await boards.readMeta()).toEqual(files.meta);
    failures = 2;
    await expect(boards.spread('users')).rejects.toThrow('10001');
    expect(await boards.spread('users')).toEqual(files['hist/users']);
    expect([count('meta'), count('hist/users')]).toEqual([3, 3]);
  });
});
