import { env } from 'cloudflare:workers';
import { BOARD_SIZE, LANGUAGES, LANGUAGE_PAGES, PAGE_SIZE } from './config.ts';
import { competition, histogram, withTail } from './rank.ts';
import { readState } from './db.ts';
import { get, put, putAll } from './store.ts';
import { ROUGH_BELOW, TAIL } from './tail.ts';
import { meterD1 } from './usage.ts';

export type Board = 'users' | 'organizations' | 'repositories';

export interface OwnerEntry {
  rank: number;
  id: number;
  login: string;
  stars: number;
}

export interface RepoEntry extends OwnerEntry {
  owner_id: number;
  name: string;
  language: string | null;
  description: string | null;
}

export interface Meta {
  at: number;
  boards: Record<Board, { total: number; pages: number; size?: number }>;
  languages: { name: string; slug: string; pages: number; total?: number }[];
}

const OWNERS = 'FROM owners WHERE kind = ?1 AND hidden = 0 AND refreshed_at > 0 AND stars > 0';
// hiding an owner deletes their repos, so only the rows we publish need the join
const WITH_OWNER = 'JOIN owners o ON o.id = r.owner_id WHERE o.hidden = 0';
const REPO_COLUMNS = 'r.id, r.owner_id, o.login, r.name, r.stars, r.language, r.description';

export const slug = (language: string) => encodeURIComponent(language.toLowerCase());

async function publish(key: string, rows: { stars: number }[], size: number) {
  const ranked = competition(rows);
  const pages = Math.ceil(ranked.length / size);
  await putAll(
    Array.from({ length: pages }, (_, page) => [
      `${key}/${page + 1}`,
      ranked.slice(page * size, (page + 1) * size)
    ])
  );
  return pages;
}

async function board(name: Board, top: D1PreparedStatement, counts: D1PreparedStatement) {
  const [rows, tally] = meterD1(await env.DB.batch([top, counts]));
  const ranked = rows.results as { id: number; stars: number }[];
  const scored = tally.results as { stars: number; n: number }[];
  const spread =
    name === 'repositories' ? histogram(scored) : withTail(scored, TAIL[name], ROUGH_BELOW);
  const date = new Date().toISOString().slice(0, 10);
  await put(`hist/${name}`, spread);
  await put(
    `history/${name}/${date}`,
    ranked.map(({ id }) => id)
  );
  const size = PAGE_SIZE[name];
  const total = scored.reduce((sum, { n }) => sum + n, 0);
  return { total, pages: await publish(`board/${name}`, ranked, size), size };
}

interface Tally {
  language: string;
  stars: number;
  n: number;
}

/** Each language's histogram, from a tally sorted by language then stars, biggest first */
export function byLanguage(tally: Tally[]) {
  const groups = new Map<string, Tally[]>();
  for (const row of tally) {
    const group = groups.get(row.language);
    if (group) group.push(row);
    else groups.set(row.language, [row]);
  }
  return [...groups]
    .map(([name, counts]) => ({ name, histogram: histogram(counts) }))
    .sort((a, b) => b.histogram.total - a.histogram.total || a.name.localeCompare(b.name));
}

async function languageBoards() {
  const { results } = meterD1(
    await env.DB.prepare(
      `SELECT language, stars, COUNT(*) AS n FROM repos WHERE language IS NOT NULL
       GROUP BY language, stars ORDER BY language, stars DESC`
    ).all<Tally>()
  );
  const languages = byLanguage(results).slice(0, LANGUAGES);
  if (!languages.length) return [];
  const tops = meterD1(
    await env.DB.batch(
      languages.map(({ name }) =>
        env.DB.prepare(
          `SELECT ${REPO_COLUMNS} FROM repos r ${WITH_OWNER} AND r.language = ?1
           ORDER BY r.stars DESC, r.id LIMIT ?2`
        ).bind(name, LANGUAGE_PAGES * PAGE_SIZE.repositories)
      )
    )
  );
  await putAll(
    languages.map(({ name, histogram }) => [`hist/repositories/${slug(name)}`, histogram])
  );
  return Promise.all(
    languages.map(async ({ name, histogram }, i) => ({
      name,
      slug: slug(name),
      total: histogram.total,
      pages: await publish(
        `board/repositories/${slug(name)}`,
        tops[i].results as Omit<RepoEntry, 'rank'>[],
        PAGE_SIZE.repositories
      )
    }))
  );
}

/** Leaderboards, rank histograms and a day of history, every six hours */
export async function snapshot() {
  const at = Date.now();
  const owners = (kind: number) =>
    [
      env.DB.prepare(`SELECT id, login, stars ${OWNERS} ORDER BY stars DESC, id LIMIT ?2`).bind(
        kind,
        BOARD_SIZE
      ),
      env.DB.prepare(
        `SELECT stars, COUNT(*) AS n ${OWNERS} GROUP BY stars ORDER BY stars DESC`
      ).bind(kind)
    ] as const;
  const boards = {
    users: await board('users', ...owners(0)),
    organizations: await board('organizations', ...owners(1)),
    repositories: await board(
      'repositories',
      env.DB.prepare(
        `SELECT ${REPO_COLUMNS} FROM (SELECT * FROM repos ORDER BY stars DESC, id LIMIT ?1) r
         ${WITH_OWNER} ORDER BY r.stars DESC, r.id`
      ).bind(BOARD_SIZE),
      env.DB.prepare('SELECT stars, COUNT(*) AS n FROM repos GROUP BY stars ORDER BY stars DESC')
    )
  };
  const meta: Meta = { at, boards, languages: await languageBoards() };
  await put('meta', meta);
  return meta;
}

/** A snapshot cut into pages of another size, say by an older deploy */
export const outOfShape = (meta: Meta) =>
  Object.entries(PAGE_SIZE).some(([board, size]) => meta.boards[board as Board].size !== size);

/** Off-slot runs: a snapshot out of shape, or hourly while the first sweep fills up */
export async function filling() {
  const [meta, sweep] = await Promise.all([
    get<Meta>('meta'),
    readState<{ done?: number; last?: number }>('sweep')
  ]);
  const swept = sweep?.done ?? sweep?.last;
  return !meta || outOfShape(meta) || (!swept && new Date().getUTCMinutes() < 10);
}
