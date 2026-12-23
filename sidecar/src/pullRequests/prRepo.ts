import { canonicalPrUrl, githubPrUrl } from '@droidex/protocol';

/** Canonical `host/owner/repo` extracted from a GitHub PR URL, lowercased. */
export function canonicalPrRepo(prUrl: string): string | undefined {
  if (!githubPrUrl.test(prUrl)) return undefined;
  const parsed = URL.parse(canonicalPrUrl(prUrl));
  if (!parsed) return undefined;
  const parts = parsed.pathname.split('/').filter(Boolean);
  if (parts.length < 4 || parts[2] !== 'pull') return undefined;
  return `${parsed.hostname.toLowerCase()}/${parts[0].toLowerCase()}/${parts[1].toLowerCase()}`;
}

/** Canonical `host/owner/repo` extracted from an HTTPS, SSH, or SCP-style git remote URL. */
export function canonicalRemoteRepo(remoteUrl: string): string | undefined {
  const trimmed = remoteUrl.trim();
  if (!trimmed) return undefined;
  const scp = /^[^@\s/]+@([^:\s/]+):(.+?)(?:\.git)?\/?$/i.exec(trimmed);
  if (scp) {
    const parts = scp[2].replace(/^\/+/, '').split('/').filter(Boolean);
    if (parts.length !== 2) return undefined;
    return `${scp[1].toLowerCase()}/${parts[0].toLowerCase()}/${parts[1].toLowerCase()}`;
  }
  const parsed = URL.parse(trimmed);
  if (!parsed?.hostname) return undefined;
  const cleaned = parsed.pathname.replace(/\/+$/, '').replace(/\.git$/i, '');
  const parts = cleaned.split('/').filter(Boolean);
  if (parts.length !== 2) return undefined;
  return `${parsed.hostname.toLowerCase()}/${parts[0].toLowerCase()}/${parts[1].toLowerCase()}`;
}
