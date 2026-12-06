<script lang="ts">
  import { tick } from 'svelte';
  import Actions from '#lib/components/profile/Actions.svelte';
  import Badges from '#lib/components/profile/Badges.svelte';
  import Forget from '#lib/components/profile/Forget.svelte';
  import Layout from '#lib/components/profile/Layout.svelte';
  import Neighbours from '#lib/components/profile/Neighbours.svelte';
  import Portfolio from '#lib/components/profile/Portfolio.svelte';
  import QuickStats from '#lib/components/profile/QuickStats.svelte';
  import Schedule from '#lib/components/profile/Schedule.svelte';
  import Spread from '#lib/components/profile/Spread.svelte';
  import Stats from '#lib/components/profile/Stats.svelte';
  import Pager from '#lib/components/Pager.svelte';
  import RankTable from '#lib/components/RankTable.svelte';
  import Seo from '#lib/components/Seo.svelte';
  import { about, avatar, count, month, number, place } from '#lib/format.ts';

  const { data, form } = $props();
  const owner = $derived(data.owner);
  const noun = $derived(owner.kind ? 'organization' : 'user');
  const counted = $derived(owner.refreshed_at > 0);
  const side = $derived(counted || data.neighbours || data.self);
  const PER_PAGE = 10;
  // each profile opens on its first page of repos
  let turned = $state({ id: 0, page: 1 });
  const repoPage = $derived(turned.id === owner.id ? turned.page : 1);
  const pages = $derived(Math.ceil(data.repos.length / PER_PAGE));
  const shelf = $derived(data.repos.slice((repoPage - 1) * PER_PAGE, repoPage * PER_PAGE));
  const description = $derived(
    `${owner.login} has ${number(owner.stars)} stars on GitHub` +
      (data.rank
        ? `, ranked ${place(data.rank.rank, data.rank.rough, 'long')} of ` +
          `${about(data.rank.of, data.rank.roughOf, 'long')} ${noun}s with stars`
        : '') +
      '. See their most starred repositories.'
  );
  const schema = $derived({
    '@context': 'https://schema.org',
    '@type': 'ProfilePage',
    mainEntity: {
      '@type': owner.kind ? 'Organization' : 'Person',
      name: owner.name ?? owner.login,
      alternateName: owner.name ? owner.login : undefined,
      url: `https://github.com/${owner.login}`,
      image: avatar(owner.id, 256)
    }
  });

  let reposHeading = $state<HTMLElement>();

  // Next vanishes on the last page, so focus goes to the heading instead
  async function turn(page: number) {
    turned = { id: owner.id, page };
    await tick();
    reposHeading?.focus();
  }
</script>

<Seo title="{owner.login}'s GitHub stars and rank" {description} {schema} />

{#snippet title()}
  <h1>{owner.login}</h1>
  <p class="dotted">
    {#if owner.name}<span class="name">{owner.name}</span>{/if}
    {#if owner.joined_at}<span>Joined {month(owner.joined_at * 1000)}</span>{/if}
    {#if owner.followers !== null}<span>{count(owner.followers, 'follower')}</span>{/if}
    <span><a href="https://github.com/{owner.login}" rel="external">View on GitHub</a></span>
  </p>
{/snippet}

{#snippet actions()}
  <Actions login={owner.login} self={data.self} queued={form?.queued} />
{/snippet}

{#snippet aside()}
  {#if counted}
    <Badges login={owner.login} />
  {/if}
  {#if data.neighbours}
    <Neighbours board={owner.kind ? 'organizations' : 'users'} {...data.neighbours} me={owner.id} />
  {/if}
  {#if data.self}<Forget login={owner.login} unsure={form?.unsure} />{/if}
{/snippet}

{#snippet footer()}
  {#if data.schedule}<Schedule counted={owner.refreshed_at * 1000} {...data.schedule} />{/if}
{/snippet}

<Layout
  avatarId={owner.id}
  {title}
  actions={data.user ? actions : undefined}
  aside={side ? aside : undefined}
  footer={data.schedule ? footer : undefined}
>
  {#if !counted}
    <p class="note">
      We've spotted this account in a search but haven't counted all its stars yet. It's near the
      front of the queue.
    </p>
  {/if}

  <Stats {owner} rank={data.rank} moved={data.moved} />

  <section aria-labelledby="repos">
    <h2 id="repos" tabindex="-1" bind:this={reposHeading}>
      Repositories with {data.minStars}+ stars
    </h2>
    {#if data.repos.length}
      <RankTable
        rows={shelf.map((repo) => ({ ...repo, rank: repo.rank ?? 0, login: owner.login }))}
        caption="{owner.login}'s repositories with their overall rank{pages > 1
          ? `, page ${repoPage} of ${pages}`
          : ''}"
        heading="Repository"
        owned
      />
      <Pager page={repoPage} {pages} go={turn} />
    {:else}
      <p class="note">None yet. Forks don't count, and smaller repos still add to the total.</p>
    {/if}
  </section>

  {#if data.rank && data.spread}
    <Spread
      name={owner.login}
      avatarId={owner.id}
      stars={owner.stars}
      {noun}
      rank={data.rank}
      {...data.spread}
    />
  {/if}

  {#if data.repos.length}
    <Portfolio {owner} repos={data.repos} languages={data.languages} />
  {/if}

  <QuickStats
    {owner}
    next={data.next}
    milestone={data.milestone}
    repos={data.repos}
    languages={data.languages}
    tiers={data.tiers}
  />
</Layout>

<style>
  .name {
    color: var(--text);
    font-weight: 600;
  }

  .note {
    color: var(--text-muted);
    max-width: var(--measure);
  }

  section {
    display: grid;
    gap: var(--space-3);
    min-width: 0;
  }
</style>
