import { asNow, listing, movement, neighbours, position, readMeta, spread } from './boards.ts';
import { DAY, refreshDays, settings } from './config.ts';
import { portfolio, seconds, type OwnerRow } from './db.ts';
import { bands, marks, milestone, nextUp, rankOf } from './rank.ts';

/** How often an owner's counted, and when it's next due. A visit a day after a count queues one */
export function schedule(owner: OwnerRow) {
  const now = seconds();
  const waiting = owner.due_at > now && now - owner.refreshed_at < DAY;
  return {
    every: refreshDays(owner.stars, settings().tiers),
    next: waiting ? owner.due_at * 1000 : undefined
  };
}

/** Everything a profile shows, from one trip to D1 and the latest snapshot */
export async function profile(owner: OwnerRow) {
  const board = owner.kind ? 'organizations' : 'users';
  const [{ repos, languages, tiers }, latest, owners, all] = await Promise.all([
    portfolio(owner.id),
    readMeta(),
    spread(board),
    spread('repositories')
  ]);
  const counted = owner.refreshed_at > 0;
  const seen = counted && owner.stars > 0 ? owners : undefined;
  const listed = latest && listing(latest, board);
  const [near, moved] = await Promise.all([
    seen && listed ? neighbours(listed, owner.id, rankOf(seen, owner.stars)) : undefined,
    seen ? movement(board, owner.id) : undefined
  ]);
  const ranked = seen && asNow(seen, owner.id, owner.stars, near);
  return {
    rank: ranked && position(ranked, owner.stars),
    next: ranked && nextUp(ranked, owner.stars),
    milestone: ranked && milestone(ranked, owner.stars),
    spread: ranked && { bands: bands(ranked), marks: marks(ranked), roughBelow: ranked.roughBelow },
    neighbours: near,
    moved,
    repos: repos.map((repo) => ({ ...repo, rank: all && rankOf(all, repo.stars) })),
    languages,
    tiers,
    schedule: counted ? schedule(owner) : undefined
  };
}
