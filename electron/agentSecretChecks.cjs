// Status checks for saved agent secrets: one fixed, read-only endpoint per
// known service. The value only ever travels in a request header to that
// endpoint; nothing here logs it or reads the response body.

const CHECK_TIMEOUT_MS = 10_000;

const ENDPOINTS = {
  github: {
    // Not ghr_: a refresh token cannot call the API, only be exchanged.
    looksLike: /^(ghp_|gho_|ghu_|ghs_|github_pat_)/,
    name: 'GitHub',
    url: 'https://api.github.com/user',
    headers: (value) => ({
      authorization: `Bearer ${value}`,
      accept: 'application/vnd.github+json',
      'user-agent': 'DROIDEX',
    }),
  },
  openai: {
    // Anthropic keys start with sk- too.
    looksLike: /^sk-(?!ant-)/,
    name: 'OpenAI',
    url: 'https://api.openai.com/v1/models',
    headers: (value) => ({ authorization: `Bearer ${value}` }),
  },
  anthropic: {
    looksLike: /^sk-ant-/,
    name: 'Anthropic',
    url: 'https://api.anthropic.com/v1/models',
    headers: (value) => ({ 'x-api-key': value, 'anthropic-version': '2023-06-01' }),
  },
  figma: {
    looksLike: /^figd_/,
    name: 'Figma',
    url: 'https://api.figma.com/v1/me',
    headers: (value) => ({ 'x-figma-token': value }),
    // Figma answers a token it does not accept with 403, not 401.
    refused: 403,
  },
  npm: {
    looksLike: /^npm_/,
    name: 'npm',
    url: 'https://registry.npmjs.org/-/whoami',
    headers: (value) => ({ authorization: `Bearer ${value}` }),
  },
};

function isCheckable(service) {
  return Object.hasOwn(ENDPOINTS, service);
}

/**
 * `{ status: 'working' | 'invalid', expiresAt? }` when the service answered,
 * or `{ error }`, a user-facing sentence, when it could not say; the caller
 * then keeps the status it had.
 */
async function checkSecret({ service, value }) {
  const endpoint = ENDPOINTS[service];
  // The agent names the service, so a value that is not that service's token
  // is never sent to it.
  if (!endpoint.looksLike.test(value))
    return { error: `This is not a ${endpoint.name} token, so it was not sent there to check.` };
  let response;
  try {
    response = await fetch(endpoint.url, {
      headers: endpoint.headers(value),
      // A redirect would carry the value's header to a host we did not choose.
      redirect: 'error',
      signal: AbortSignal.timeout(CHECK_TIMEOUT_MS),
    });
  } catch {
    return { error: `Could not reach ${endpoint.name}. Try again later.` };
  }
  await response.body?.cancel();
  const expiresAt = service === 'github' ? githubExpiry(response.headers) : undefined;
  if (response.status === (endpoint.refused ?? 401)) return { status: 'invalid', expiresAt };
  if (!response.ok) return { error: `${endpoint.name} could not check this secret right now.` };
  return { status: 'working', expiresAt };
}

// GitHub sends "2026-01-01 00:00:00 UTC" (or a numeric offset) for tokens that expire.
function githubExpiry(headers) {
  const at = Date.parse(headers.get('github-authentication-token-expiration') ?? '');
  return Number.isFinite(at) ? at : undefined;
}

module.exports = { checkSecret, isCheckable };
