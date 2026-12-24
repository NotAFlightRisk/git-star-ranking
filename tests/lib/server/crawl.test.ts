import { describe, expect, it } from 'vitest';
import { afterEach, beforeEach, vi } from 'vitest';
import { memoryD1 } from '../../d1.ts';
import { env } from '../../workers.ts';
import { PAGE_SIZE } from '../../../src/lib/server/config.ts';
import { finish, maybeSweep, movedTo, pack, sweepSlice } from '../../../src/lib/server/crawl.ts';
import { addSlices, finishSweep, readState, writeState } from '../../../src/lib/server/db.ts';
import type { Owner } from '../../../src/lib/server/github.ts';
import { filling } from '../../../src/lib/server/snapshot.ts';
import { put } from '../../../src/lib/server/store.ts';
import { TOP, type Job } from '../../../src/lib/server/sweep.ts';

describe('pack', () => {
  const owner = (repos: number, refreshed_at = 1) => ({ repos, refreshed_at });

  it('keeps each batch near 400 first-page repos', () => {
    const batches = pack([owner(100), owner(100), owner(100), owner(100), owner(5)]);
    expect(batches.map((batch) => batch.length)).toEqual([4, 1]);
  });

  it('guesses 40 repos for accounts we have not counted yet', () => {
    expect(pack(Array.from({ length: 20 }, () => owner(0, 0))).map((b) => b.length)).toEqual([
      10, 10
    ]);
  });

  it('never leaves an empty batch', () => {
    expect(pack([])).toEqual([]);
    expect(pack([owner(5000)])).toEqual([[owner(5000)]]);
  });
});

describe('finish', () => {
  Object.assign(env, {
    OWNER_REPO_PAGES: '10',
    REFRESH_TIERS: '1000:1,0:30',
    REPO_MIN_STARS: '50',
    SWEEP_DAYS: '7',
    STREAMS: '2',
    ADMINS: ''
  });
  afterEach(() => vi.unstubAllGlobals());

  const big = (id: number): Owner => ({
    id,
    login: `big${id}`,
    kind: 0,
    repos: 150,
    name: null,
    followers: null,
    joined: null,
    list: [
      {
        id: id * 10,
        name: 'a',
        stars: 100,
        language: null,
        description: null,
        created: 1,
        forks: 0,
        license: null,
        archived: false
      }
    ],
    cursor: 'page2'
  });
  const done: Owner = { ...big(3), cursor: undefined };
  const lastPage = {
    login: 'x',
    databaseId: 1,
    __typename: 'User',
    repositories: {
      totalCount: 150,
      pageInfo: { hasNextPage: false, endCursor: null },
      nodes: [
        { databaseId: 99, name: 'b', stargazerCount: 7, description: null, primaryLanguage: null }
      ]
    }
  };
  const answer = (data: object) =>
    vi.stubGlobal('fetch', async () => new Response(JSON.stringify({ data }), { status: 200 }));

  it('adds the next page and finishes the walk', async () => {
    answer({ o0: lastPage });
    const [owner] = await finish([big(1)], async () => ({ token: 't', wait: 0 }));
    expect(owner.list.map((repo) => repo.stars)).toEqual([100, 7]);
    expect(owner.cursor).toBeUndefined();
  });

  it('drops an owner whose walk the pool cut short, but keeps the finished ones', async () => {
    const owners = await finish([big(1), done], async () => ({ wait: 60_000 }));
    expect(owners.map((owner) => owner.id)).toEqual([3]);
  });

  it('drops owners still mid-walk when the pool runs dry between two groups of a page', async () => {
    const more = {
      ...lastPage,
      repositories: {
        ...lastPage.repositories,
        pageInfo: { hasNextPage: true, endCursor: 'page3' }
      }
    };
    answer({ o0: more, o1: more, o2: more, o3: more });
    let calls = 0;
    const owners = await finish([1, 2, 4, 5, 6].map(big), async () =>
      calls++ ? { wait: 60_000 } : { token: 't', wait: 0 }
    );
    expect(owners).toEqual([]);
  });

  it('drops an owner whose page came back empty rather than calling it complete', async () => {
    answer({ o0: lastPage, o1: null });
    const owners = await finish([big(1), big(2)], async () => ({ token: 't', wait: 0 }));
    expect(owners.map((owner) => owner.id)).toEqual([1]);
  });
});

describe('sweepSlice', () => {
  const job: Job = { type: 'slice', sweep: '1', min: 50, max: TOP };
  const empty = { total_count: 0, incomplete_results: false, items: [] };

  beforeEach(async () => {
    Object.assign(env, {
      DB: memoryD1(),
      POOL: { getByName: () => ({ lease: async () => ({ token: 't', wait: 0 }) }) }
    });
    await addSlices([job]);
    await writeState('sweep', { id: '1', started: 1 });
  });
  afterEach(() => vi.unstubAllGlobals());

  it('marks the sweep done once its last slice is in', async () => {
    vi.stubGlobal('fetch', async () => Response.json(empty));
    await sweepSlice(job);
    expect(await readState('sweep')).toMatchObject({ id: '1', done: expect.any(Number) });
  });

  it('leaves a sweep started while the last slice of the old one was running', async () => {
    vi.stubGlobal('fetch', async () => {
      await writeState('sweep', { id: '2', started: 2 });
      return Response.json(empty);
    });
    await sweepSlice(job);
    expect(await readState('sweep')).toEqual({ id: '2', started: 2 });
  });
});

describe('maybeSweep', () => {
  beforeEach(async () => {
    vi.useFakeTimers({ now: Date.UTC(2026, 0, 1), toFake: ['Date'] });
    Object.assign(env, { DB: memoryD1(), CRAWL: { send: async () => {} } });
    const boards = Object.entries(PAGE_SIZE).map(([board, size]) => [board, { size }]);
    await put('meta', { boards: Object.fromEntries(boards) });
  });
  afterEach(() => vi.useRealTimers());

  it('rebuilds the boards hourly for the first sweep, but not the ones after', async () => {
    await maybeSweep();
    expect(await filling()).toBe(true);
    await finishSweep(String(Date.now()), Date.now());
    vi.setSystemTime(Date.UTC(2026, 0, 9));
    await maybeSweep();
    expect(await readState('sweep')).toMatchObject({ started: Date.now() });
    expect(await filling()).toBe(false);
  });
});

describe('movedTo', () => {
  const stored = new Map<string, Response>();
  let d1: ReturnType<typeof memoryD1>;
  let asks = 0;

  beforeEach(() => {
    stored.clear();
    asks = 0;
    d1 = memoryD1();
    d1.db.exec(`INSERT INTO owners (id, login, kind) VALUES (1, 'react', 1);
      INSERT INTO repos (id, owner_id, name, stars) VALUES (10270250, 1, 'react', 244000)`);
    Object.assign(env, {
      APP_URL: 'https://example.com',
      DB: d1,
      POOL: { getByName: () => ({ lease: async () => ({ token: 't', wait: 0 }) }) }
    });
    vi.stubGlobal('caches', {
      default: {
        match: async (key: Request) => stored.get(key.url)?.clone(),
        put: async (key: Request, response: Response) => void stored.set(key.url, response)
      }
    });
  });
  afterEach(() => vi.unstubAllGlobals());

  const github = (status: number, body: object = {}) =>
    vi.stubGlobal('fetch', async () => {
      asks++;
      return Response.json(body, { status });
    });

  it('sends an old address on to where the repo lives now', async () => {
    github(200, { id: 10270250 });
    expect(await movedTo('facebook', 'react')).toBe('/react/react');
  });

  it('asks GitHub about an address once a day, whatever the case', async () => {
    github(404, { message: 'Not Found' });
    expect(await movedTo('nobody', 'nothing')).toBeNull();
    expect(await movedTo('Nobody', 'Nothing')).toBeNull();
    expect(asks).toBe(1);
  });

  it('asks again next time when GitHub has a wobble', async () => {
    github(502);
    expect(await movedTo('facebook', 'react')).toBeNull();
    github(200, { id: 10270250 });
    expect(await movedTo('facebook', 'react')).toBe('/react/react');
  });

  it('never sends an address back to itself', async () => {
    github(200, { id: 10270250 });
    expect(await movedTo('react', 'react')).toBeNull();
  });
});
