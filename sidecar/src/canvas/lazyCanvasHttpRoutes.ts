import type { IncomingMessage, ServerResponse } from 'node:http';

import type { CanvasImages } from './canvasImageRoute.js';
import type { ProjectExportAdmission } from './projectExports.js';

interface LazyCanvasRouteOptions {
  canvasImages?: CanvasImages;
  canvasExportToken?: string;
  admitProjectExport: (appSessionId: string) => ProjectExportAdmission | null;
}

/** Canvas HTTP handlers and their implementation chunks load only when a Canvas route is hit. */
export function serveLazyCanvasRoutes(
  request: IncomingMessage,
  response: ServerResponse,
  options: LazyCanvasRouteOptions,
): boolean {
  if (
    serveLazyRoute(
      request,
      response,
      ['/canvas/import-image', '/canvas/import-kit-image', '/canvas/sanitise-svg'],
      async () => {
        const { serveCanvasImages } = await import('./canvasImageRoute.js');
        return serveCanvasImages(request, response, options.canvasImages);
      },
    )
  )
    return true;
  if (
    serveLazyRoute(request, response, ['/canvas/source-export'], async () => {
      const { serveCanvasSourceExport } = await import('./canvasExport.js');
      return serveCanvasSourceExport(
        request,
        response,
        options.canvasExportToken,
        options.admitProjectExport,
      );
    })
  )
    return true;
  if (
    serveLazyRoute(request, response, ['/canvas/design-system-export'], async () => {
      const { serveDesignSystemExport } = await import('./designSystemExport.js');
      return serveDesignSystemExport(request, response, options.canvasExportToken);
    })
  )
    return true;
  return serveLazyRoute(request, response, ['/canvas/design-system-app'], async () => {
    const { serveDesignSystemApp } = await import('./designSystemApp.js');
    return serveDesignSystemApp(request, response, options.canvasExportToken);
  });
}

function serveLazyRoute(
  request: IncomingMessage,
  response: ServerResponse,
  routes: readonly string[],
  serve: () => Promise<boolean>,
): boolean {
  if (!request.url || !routes.includes(request.url)) return false;
  void serve().then(
    (served) => {
      if (!served) response.writeHead(404).end('not found');
    },
    (error: unknown) => {
      console.error('Canvas route failed to load:', error);
      if (!response.headersSent) response.writeHead(500);
      response.end('canvas route unavailable');
    },
  );
  return true;
}
