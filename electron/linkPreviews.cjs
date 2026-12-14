/**
 * What a linked page says about itself, for the card shown while a link in a
 * message is hovered: its title, description and preview image. A GitHub pull
 * request is read from the GitHub API through `gh` instead, so a private one
 * works with the user's own sign-in and the card is drawn from its data rather
 * than GitHub's white share picture.
 *
 * Pages are read with the favicon module's guarded fetch, so hovering a link
 * reaches only public HTTPS hosts on the default port, checks every redirect
 * the same way, and reads the page only as far as its <head>. A plain HTTP link
 * is not fetched. Answers, failures included, are kept in memory for the
 * session, so hovering a link again does not ask its site again.
 *
 * Kept free of `require('electron')` so it runs under plain Node.
 */

const dns = require('node:dns/promises');
const { MAX_PAGE_BYTES, attributeOf, fetchFollowing } = require('./favicons.cjs');

const CACHE_LIMIT = 256;
// A pull request moves (merged, more commits) while the app stays open, so its
// answer is asked again after a minute; a page's is kept for the session.
const PULL_REQUEST_FRESH_MS = 60_000;
const NAMED_ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' };

function decodeEntities(text) {
  return text.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (entity, name) => {
    if (!name.startsWith('#')) return NAMED_ENTITIES[name.toLowerCase()] ?? entity;
    const hex = name[1] === 'x' || name[1] === 'X';
    const code = Number.parseInt(name.slice(hex ? 2 : 1), hex ? 16 : 10);
    return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : entity;
  });
}

function cleanText(text) {
  return decodeEntities(text).replace(/\s+/g, ' ').trim();
}

// The page's <head>, where its preview is declared. Cutting at the body keeps
// tag-like text in the page's scripts out of the card.
function headOf(html) {
  const end = html.search(/<\/head\b|<body\b/i);
  return end === -1 ? html : html.slice(0, end);
}

// Each `<name ...>` tag, found with plain index scans: a regex over a page of
// unclosed tags backtracks quadratically, and this runs on the main process.
function tagsNamed(html, name) {
  const lower = html.toLowerCase();
  const open = `<${name}`;
  const tags = [];
  for (let at = lower.indexOf(open); at !== -1; at = lower.indexOf(open, at + 1)) {
    const end = lower.indexOf('>', at);
    if (end === -1) break;
    if (/[\s/>]/.test(lower[at + open.length])) tags.push({ tag: html.slice(at, end + 1), end });
  }
  return tags;
}

function titleOf(html) {
  const [open] = tagsNamed(html, 'title');
  if (!open) return '';
  const close = html.toLowerCase().indexOf('</title', open.end);
  return close === -1 ? '' : cleanText(html.slice(open.end + 1, close));
}

/**
 * The preview a page declares in its <head>: Open Graph first, then Twitter
 * cards, then the plain <title> and description. Null when it names no title,
 * since a card without one says nothing the link does not.
 */
function pagePreview(page, pageUrl) {
  const html = headOf(page);
  const meta = new Map();
  for (const { tag } of tagsNamed(html, 'meta')) {
    const key = (attributeOf(tag, 'property') || attributeOf(tag, 'name')).toLowerCase();
    const content = cleanText(attributeOf(tag, 'content'));
    if (key && content && !meta.has(key)) meta.set(key, content);
  }
  const first = (...keys) => keys.map((key) => meta.get(key)).find(Boolean) ?? null;
  const title = first('og:title', 'twitter:title') || titleOf(html) || null;
  if (!title) return null;
  const imageHref = first('og:image', 'og:image:secure_url', 'twitter:image', 'twitter:image:src');
  // The renderer loads the image through `droidex-favicon://`, which serves
  // public HTTPS images only.
  const image = imageHref && URL.canParse(imageHref, pageUrl) ? new URL(imageHref, pageUrl) : null;
  return {
    kind: 'page',
    title,
    description: first('og:description', 'twitter:description', 'description'),
    image: image?.protocol === 'https:' ? image.href : null,
  };
}

// github.com/{owner}/{repo}/pull/{n}, with any deeper path.
const PULL_REQUEST_PATH = /^\/([^/]+)\/([^/]+)\/pull\/([^/]+)(?:\/|$)/;
// GitHub's own name rules, so nothing else reaches the gh command line.
const OWNER = /^[a-z\d][a-z\d-]{0,38}$/i;
const REPO = /^(?!\.\.?$)[\w.-]{1,100}$/;
const NUMBER = /^[1-9]\d{0,9}$/;

function pullRequestOf(url) {
  if (url.hostname.replace(/^www\./, '') !== 'github.com') return null;
  const match = PULL_REQUEST_PATH.exec(url.pathname);
  return match ? { owner: match[1], repo: match[2], number: match[3] } : null;
}

function pullRequestState(pr) {
  if (pr.merged_at) return 'merged';
  if (pr.state === 'closed') return 'closed';
  return pr.draft ? 'draft' : 'open';
}

async function fetchPullRequest({ owner, repo, number }, runGh) {
  if (!OWNER.test(owner) || !REPO.test(repo) || !NUMBER.test(number)) return null;
  const result = await runGh(process.cwd(), [
    'api',
    '--hostname',
    'github.com',
    `repos/${owner}/${repo}/pulls/${number}`,
  ]);
  if (result.code !== 0) return null;
  const pr = JSON.parse(result.stdout);
  // `owner/repo` as GitHub spells it; a link may carry it in any case.
  const fullName = pr.base?.repo?.full_name;
  const counts = [pr.additions, pr.deletions, pr.changed_files];
  if (typeof pr.title !== 'string' || typeof fullName !== 'string') return null;
  if (!counts.every(Number.isSafeInteger)) return null;
  return {
    kind: 'pull-request',
    repo: fullName,
    number: Number(number),
    title: pr.title,
    state: pullRequestState(pr),
    additions: pr.additions,
    deletions: pr.deletions,
    changedFiles: pr.changed_files,
  };
}

function createLinkPreviews({ userAgent, runGh, fetchImpl = fetch, lookup = dns.lookup }) {
  const settled = new Map();
  const inFlight = new Map();
  const request = {
    fetchImpl,
    lookup,
    userAgent,
    accept: 'text/html',
    maxBytes: MAX_PAGE_BYTES,
    truncate: true,
  };

  async function fetchPreview(url) {
    // A pull request never falls back to its page: GitHub's share picture for
    // it is the glaring white card this replaces.
    const pullRequest = pullRequestOf(url);
    if (pullRequest) return fetchPullRequest(pullRequest, runGh);
    const page = await fetchFollowing(url, request);
    if (!page.contentType.includes('html')) return null;
    return pagePreview(page.body.toString('utf8'), page.url);
  }

  // Newest in, oldest out.
  function remember(key, preview) {
    settled.delete(key);
    settled.set(key, { preview, at: Date.now() });
    if (settled.size > CACHE_LIMIT) settled.delete(settled.keys().next().value);
  }

  /** The preview for a link, or null when there is none to show. Never rejects. */
  function load(href) {
    if (typeof href !== 'string' || !URL.canParse(href)) return Promise.resolve(null);
    const url = new URL(href);
    url.hash = '';
    const pullRequest = pullRequestOf(url);
    // `/pull/12`, `/pull/12/files` and any casing are the same pull request.
    const key = pullRequest
      ? `${pullRequest.owner}/${pullRequest.repo}#${pullRequest.number}`.toLowerCase()
      : url.href;
    const known = settled.get(key);
    if (known && (!pullRequest || Date.now() - known.at < PULL_REQUEST_FRESH_MS)) {
      return Promise.resolve(known.preview);
    }
    let pending = inFlight.get(key);
    if (!pending) {
      // A refused host, a private page, a 404 or no network all leave the link
      // with its compact card, which is the answer to show for it.
      pending = fetchPreview(url)
        .catch(() => null)
        .then((preview) => {
          remember(key, preview);
          return preview;
        })
        .finally(() => inFlight.delete(key));
      inFlight.set(key, pending);
    }
    return pending;
  }

  return { load };
}

module.exports = { createLinkPreviews };
