import { createReadStream, statSync } from 'node:fs';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { pipeline } from 'node:stream';
import { sameBridgeToken } from '../bridgeToken.js';
import type { LibraryService } from './LibraryService.js';

const ROUTE_RE = /^\/library\/objects\/([a-zA-Z0-9_-]+)$/;

/**
 * Token-gated HTTP route serving Library artifact blobs (images, PDFs, files)
 * so both Electron and paired Remote clients can display and download them safely.
 */
export function serveLibraryObjects(
  request: IncomingMessage,
  response: ServerResponse,
  token: string,
  library: LibraryService | undefined,
): boolean {
  const url = new URL(request.url ?? '/', 'http://127.0.0.1');
  const match = ROUTE_RE.exec(url.pathname);
  if (!match) return false;

  if (request.method !== 'GET') {
    response.writeHead(405).end('method not allowed');
    return true;
  }

  const queryToken = url.searchParams.get('token');
  const authOk =
    sameBridgeToken(request.headers.authorization, `Bearer ${token}`) ||
    (queryToken !== null && sameBridgeToken(queryToken, token));
  if (!authOk) {
    response.writeHead(401).end('unauthorized');
    return true;
  }

  if (!library) {
    response.writeHead(503).end('library unavailable');
    return true;
  }

  const versionParam = url.searchParams.get('version');
  const version = versionParam ? Number.parseInt(versionParam, 10) : undefined;
  const resolved = library.resolveObjectFile(
    match[1],
    Number.isFinite(version) && (version ?? 0) > 0 ? version : undefined,
  );
  if (!resolved) {
    response.writeHead(404).end('not found');
    return true;
  }

  try {
    const stat = statSync(resolved.path);
    const isDownload = url.searchParams.get('download') === '1';
    const headers: Record<string, string | number> = {
      'content-type': resolved.mimeType,
      'content-length': stat.size,
      'cache-control': 'private, max-age=300',
      'x-content-type-options': 'nosniff',
      'content-security-policy': "default-src 'none'; sandbox",
    };
    // Electron's file renderer has an opaque origin. Workbook previews need
    // readable bytes, unlike images that can be displayed via <img>.
    if (!isDownload && resolved.path.endsWith('.xlsx')) {
      headers.vary = 'Origin';
      const origin = request.headers.origin;
      if (
        origin &&
        (origin === 'null' || /^http:\/\/(?:127\.0\.0\.1|localhost):\d+$/.test(origin))
      ) {
        headers['access-control-allow-origin'] = origin;
      }
    }
    if (isDownload) {
      headers['content-disposition'] =
        `attachment; filename="${resolved.filename.replaceAll('"', '')}"`;
    }
    response.writeHead(200, headers);
    // It also closes the file when the client leaves early, which is no failure.
    pipeline(createReadStream(resolved.path), response, (error) => {
      if (error && error.code !== 'ERR_STREAM_PREMATURE_CLOSE')
        console.error('A Library file could not be sent:', error);
    });
  } catch {
    if (!response.headersSent) response.writeHead(404);
    response.end('not found');
  }
  return true;
}
