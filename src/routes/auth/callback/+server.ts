import { error, redirect } from '@sveltejs/kit';
import { waitUntil } from 'cloudflare:workers';
import { exchange, revoke } from '#lib/server/auth.ts';
import { refreshSelf } from '#lib/server/crawl.ts';
import { report } from '#lib/server/report.ts';
import { writeSession } from '#lib/server/session.ts';

function readSignIn(cookie = 'null') {
  try {
    return JSON.parse(cookie) as { state: string; next: string } | null;
  } catch {
    return null;
  }
}

export const GET = async ({ url, cookies, request }) => {
  const saved = readSignIn(cookies.get('sign-in'));
  cookies.delete('sign-in', { path: '/auth' });
  if (url.searchParams.get('error') === 'access_denied') redirect(303, saved?.next ?? '/');
  const code = url.searchParams.get('code');
  if (!saved || !code || url.searchParams.get('state') !== saved.state) {
    error(400, 'That sign-in link has gone stale. Give signing in another go.');
  }
  const token = await exchange(code);
  try {
    const me = await refreshSelf(token);
    await writeSession(cookies, { id: me.id, login: me.login });
    redirect(303, saved.next === '/' ? `/${me.login}` : saved.next);
  } finally {
    waitUntil(revoke(token).catch((error) => report(error, request)));
  }
};
