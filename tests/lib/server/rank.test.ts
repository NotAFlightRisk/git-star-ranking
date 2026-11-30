import { describe, expect, it } from 'vitest';
import {
  atLeast,
  bands,
  competition,
  histogram,
  marks,
  milestone,
  nextUp,
  percentile,
  rankOf,
  starsFor,
  moved,
  withTail
} from '../../../src/lib/server/rank.ts';

const spread = histogram([
  { stars: 900, n: 1 },
  { stars: 500, n: 2 },
  { stars: 100, n: 3 }
]);

describe('rankOf', () => {
  it('gives tied accounts the same rank and skips the next', () => {
    expect([900, 500, 100].map((stars) => rankOf(spread, stars))).toEqual([1, 2, 4]);
  });

  it('ranks a count we have never seen between its neighbours', () => {
    expect(rankOf(spread, 600)).toBe(2);
    expect(rankOf(spread, 1_000)).toBe(1);
    expect(rankOf(spread, 50)).toBe(7);
  });
});

describe('competition', () => {
  it('matches the histogram for a sorted top list', () => {
    const rows = [900, 500, 500, 100, 100, 100].map((stars, id) => ({ id, stars }));
    expect(competition(rows).map(({ rank }) => rank)).toEqual([1, 2, 2, 4, 4, 4]);
  });
});

describe('percentile', () => {
  it('counts the account itself, so the leader is in the top sixth of six', () => {
    expect(percentile(spread, 900)).toBeCloseTo(1 / 6);
  });

  it('never goes past everyone', () => {
    expect(percentile(spread, 1)).toBe(1);
    expect(percentile(histogram([]), 10)).toBe(1);
  });
});

describe('atLeast', () => {
  it('counts everyone at or above a count, ties and all', () => {
    expect([900, 500, 400, 100, 50].map((stars) => atLeast(spread, stars))).toEqual([
      1, 3, 3, 6, 6
    ]);
    expect(atLeast(spread, 1_000)).toBe(0);
  });
});

describe('nextUp', () => {
  it('points at the next count up and the rank it brings', () => {
    expect(nextUp(spread, 100)).toEqual({ stars: 500, rank: 2, places: 2, rough: false });
    expect(nextUp(spread, 600)).toEqual({ stars: 900, rank: 1, places: 1, rough: false });
    expect(nextUp(spread, 10)).toEqual({ stars: 100, rank: 4, places: 3, rough: false });
  });

  it('has nowhere to go from the top', () => {
    expect(nextUp(spread, 900)).toBeUndefined();
    expect(nextUp(spread, 2_000)).toBeUndefined();
  });
});

describe('moved', () => {
  const counts = histogram([
    { stars: 10, n: 1 },
    { stars: 8, n: 2 },
    { stars: 5, n: 1 }
  ]);

  it("ranks a count that's dropped without its old self above it", () => {
    expect(rankOf(counts, 7)).toBe(4);
    expect(rankOf(moved(counts, 8, 7), 7)).toBe(3);
    expect(nextUp(moved(counts, 8, 7), 7)?.stars).toBe(8);
  });

  it('keeps everyone counted, adding and dropping counts as they fill and empty', () => {
    const tally = (pairs: number[][]) => histogram(pairs.map(([stars, n]) => ({ stars, n })));
    expect(moved(counts, 8, 7)).toEqual(
      tally([
        [10, 1],
        [8, 1],
        [7, 1],
        [5, 1]
      ])
    );
    expect(moved(counts, 10, 4)).toEqual(
      tally([
        [8, 2],
        [5, 1],
        [4, 1]
      ])
    );
    expect(moved(counts, 10, 8)).toEqual(
      tally([
        [8, 3],
        [5, 1]
      ])
    );
    expect(moved(counts, 9, 7)).toBe(counts);
  });
});

describe('starsFor', () => {
  it('finds the fewest stars that still rank inside the share', () => {
    expect(starsFor(spread, 0.5)).toBe(500);
    expect(starsFor(spread, 1)).toBe(100);
  });

  it('always lets the leader in, however small the share', () => {
    expect(starsFor(spread, 0.001)).toBe(900);
  });
});

describe('bands', () => {
  it('counts every account once, in log steps from the least to the most', () => {
    const steps = bands(spread);
    expect(steps.map(({ from }) => from)).toEqual([100, 160, 250, 400, 630]);
    expect(steps.at(-1)).toEqual({ from: 630, to: 1000, count: 1, rough: false });
    expect(steps.find(({ from }) => from === 400)?.count).toBe(2);
    expect(steps.reduce((sum, { count }) => sum + count, 0)).toBe(spread.total);
  });

  it('starts at one star and stays whole', () => {
    const small = histogram([
      { stars: 7, n: 1 },
      { stars: 1, n: 4 }
    ]);
    expect(bands(small).map(({ from, to }) => [from, to])).toEqual([
      [1, 2],
      [2, 3],
      [3, 4],
      [4, 6],
      [6, 10]
    ]);
    expect(bands(histogram([]))).toEqual([]);
  });
});

describe('milestone', () => {
  const board = histogram(Array.from({ length: 1_000 }, (_, i) => ({ stars: 1_000 - i, n: 1 })));

  it('aims for the next tenth up, then each tenfold step past the top 10%', () => {
    expect(milestone(board, 50)).toEqual({ percent: 90, stars: 101 });
    expect(milestone(board, 850)).toEqual({ percent: 10, stars: 901 });
    expect(milestone(board, 950)).toEqual({ percent: 1, stars: 991 });
    expect(milestone(board, 995)).toEqual({ percent: 0.1, stars: 1_000 });
  });

  it('stops where the board is too small to have a finer step', () => {
    expect(milestone(board, 1_000)).toBeUndefined();
    expect(milestone(spread, 100)).toEqual({ percent: 60, stars: 500 });
    expect(milestone(spread, 900)).toBeUndefined();
  });
});

describe('marks', () => {
  it('leaves out shares finer than one account', () => {
    expect(marks(spread)).toEqual([{ share: 0.5, stars: 500 }]);
  });

  it('keeps one mark where two shares start at the same count', () => {
    const lumpy = histogram([
      { stars: 1_000, n: 20 },
      { stars: 1, n: 980 }
    ]);
    expect(marks(lumpy)).toEqual([
      { share: 0.5, stars: 1 },
      { share: 0.01, stars: 1_000 }
    ]);
  });
});

describe('withTail', () => {
  const counts = [
    { stars: 1_000, n: 10 },
    { stars: 100, n: 90 },
    { stars: 4, n: 3 }
  ];
  const tailed = withTail(counts, [[1, 100]], 100);

  it('scales the tail to the count at the cut, keeping everything from there up', () => {
    expect(tailed.total).toBe(10_000);
    expect(tailed.roughBelow).toBe(100);
    expect(atLeast(tailed, 100)).toBe(100);
    expect(rankOf(tailed, 1_000)).toBe(1);
  });

  it('runs straight between the points on a log-log scale', () => {
    expect(atLeast(tailed, 10)).toBe(1_000);
    expect(rankOf(tailed, 9)).toBe(1_001);
    const bent = withTail(
      counts,
      [
        [1, 100],
        [10, 20]
      ],
      100
    );
    expect(atLeast(bent, 10)).toBe(2_000);
    expect(atLeast(bent, 5)).toBe(3_247);
  });

  it('ignores points at or past the cut', () => {
    expect(
      withTail(
        counts,
        [
          [1, 100],
          [100, 2],
          [200, 1.5]
        ],
        100
      )
    ).toEqual(tailed);
  });

  it('never counts fewer than are already in the table', () => {
    const crowded = withTail(
      [
        { stars: 100, n: 1 },
        { stars: 50, n: 500 }
      ],
      [[1, 10]],
      100
    );
    expect(atLeast(crowded, 50)).toBe(501);
  });

  it('marks the estimated bands and next ranks as rough', () => {
    expect(
      bands(tailed)
        .map(({ from, rough }) => [from, rough])
        .slice(9, 12)
    ).toEqual([
      [63, true],
      [100, false],
      [160, false]
    ]);
    expect(nextUp(tailed, 4)?.rough).toBe(true);
    expect(nextUp(tailed, 99)?.rough).toBe(false);
  });

  it('leaves a board alone when there is nothing at the cut to scale from', () => {
    expect(withTail([{ stars: 4, n: 3 }], [[1, 100]], 100)).toEqual(
      histogram([{ stars: 4, n: 3 }])
    );
  });
});
