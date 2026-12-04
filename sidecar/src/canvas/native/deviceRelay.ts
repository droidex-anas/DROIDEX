// The native preview hub: one loopback websocket server the host apps and the
// renderer's device frames both connect to. Hosts (one per booted simulator,
// keyed by device udid) stream JPEG frames in and take input commands back;
// viewers subscribe to one device each. The relay keeps the latest frame per
// device so a viewer that joins a static screen still paints immediately.
//
// Frames never enter the bridge: they are high-volume and ephemeral, and the
// renderer may open as many viewer sockets as it mounts device frames.

import { createServer, type Server } from 'node:http';
import type { WebSocket, WebSocketServer } from 'ws';

// ws is imported lazily in start(): the frontend test harness loads this module
// through the canvas bridge with only the root install present, and a static
// import would crash that chain even though no relay ever starts there.

interface HostConnection {
  socket: WebSocket;
  udid: string;
}

export class DeviceRelay {
  private server: Server | null = null;
  private wss: WebSocketServer | null = null;
  private readonly hosts = new Map<string, HostConnection>();
  private readonly captures = new Map<string, HostConnection>();
  private readonly viewers = new Map<string, Set<WebSocket>>();
  private readonly lastFrames = new Map<string, Buffer>();
  private port: number | null = null;

  /** Starts the relay on an ephemeral loopback port; resolves with that port. */
  async start(): Promise<number> {
    if (this.port !== null) return this.port;
    const server = createServer((_req, res) => {
      res.statusCode = 404;
      res.end();
    });
    const { WebSocketServer } = await import('ws');
    const wss = new WebSocketServer({ server });
    wss.on('connection', (socket, req) => {
      this.handleConnection(socket, req.url ?? '');
    });
    this.server = server;
    this.wss = wss;
    this.port = await new Promise<number>((resolve, reject) => {
      server.once('error', reject);
      server.listen(0, '127.0.0.1', () => {
        const address = server.address();
        if (address && typeof address === 'object') resolve(address.port);
        else reject(new Error('The device relay did not bind a port.'));
      });
    });
    return this.port;
  }

  /** What a host app or viewer connects to; null before start(). */
  get listenPort(): number | null {
    return this.port;
  }

  /** Whether one device's host app is connected and could stream. */
  hasHost(udid: string): boolean {
    return this.hosts.has(udid);
  }

  /** The latest frame one device produced, for viewers that join late. */
  lastFrame(udid: string): Buffer | null {
    return this.lastFrames.get(udid) ?? null;
  }

  /** Tells one device's host to install a freshly built design revision. */
  loadDesign(udid: string, dylibPath: string, revisionId: string): boolean {
    const host = this.hosts.get(udid);
    if (!host) return false;
    host.socket.send(JSON.stringify({ type: 'load', path: dylibPath, revision: revisionId }));
    return true;
  }

  private handleConnection(socket: WebSocket, url: string): void {
    const hostMatch = /^\/host\/([A-Fa-f0-9-]+)$/.exec(url);
    const viewMatch = /^\/view\/([A-Fa-f0-9-]+)$/.exec(url);
    const captureMatch = /^\/capture\/([A-Fa-f0-9-]+)$/.exec(url);
    if (captureMatch) {
      this.attachCapture(socket, captureMatch[1]);
    } else if (hostMatch) {
      this.attachHost(socket, hostMatch[1]);
    } else if (viewMatch) {
      this.attachViewer(socket, viewMatch[1]);
    } else {
      socket.close();
    }
  }

  /** Called each time a device's host (re)connects, so late or lost loads can be replayed. */
  onHostConnect: ((udid: string) => void) | null = null;

  private attachHost(socket: WebSocket, udid: string): void {
    this.hosts.get(udid)?.socket.close();
    this.hosts.set(udid, { socket, udid });
    this.onHostConnect?.(udid);
    socket.on('message', (data: Buffer, isBinary: boolean) => {
      if (isBinary) {
        if (this.captures.has(udid)) return;
        this.lastFrames.set(udid, Buffer.from(data));
        const subscribers = this.viewers.get(udid);
        if (!subscribers) return;
        for (const viewer of subscribers) viewer.send(data, { binary: true });
      }
    });
    socket.on('close', () => {
      if (this.hosts.get(udid)?.socket === socket) this.hosts.delete(udid);
    });
    socket.on('error', () => {
      socket.close();
    });
  }

  // The capture helper streams the real simulator window, bezel and all.
  // While one is connected it is the video source and the host app's own
  // screen-only frames are dropped; input always goes to the host app.
  private attachCapture(socket: WebSocket, udid: string): void {
    this.captures.get(udid)?.socket.close();
    this.captures.set(udid, { socket, udid });
    socket.on('message', (data: Buffer, isBinary: boolean) => {
      if (!isBinary) return;
      this.lastFrames.set(udid, Buffer.from(data));
      const subscribers = this.viewers.get(udid);
      if (!subscribers) return;
      for (const viewer of subscribers) viewer.send(data, { binary: true });
    });
    socket.on('close', () => {
      if (this.captures.get(udid)?.socket === socket) this.captures.delete(udid);
    });
    socket.on('error', () => {
      socket.close();
    });
  }

  private attachViewer(socket: WebSocket, udid: string): void {
    let subscribers = this.viewers.get(udid);
    if (!subscribers) {
      subscribers = new Set();
      this.viewers.set(udid, subscribers);
    }
    subscribers.add(socket);
    const last = this.lastFrames.get(udid);
    if (last) socket.send(last, { binary: true });
    socket.on('message', (data: Buffer, isBinary: boolean) => {
      // Viewer input is JSON text forwarded verbatim to the device host.
      if (isBinary) return;
      this.hosts.get(udid)?.socket.send(data.toString());
    });
    socket.on('close', () => {
      subscribers.delete(socket);
      if (subscribers.size === 0) this.viewers.delete(udid);
    });
    socket.on('error', () => {
      socket.close();
    });
  }

  async close(): Promise<void> {
    for (const host of this.hosts.values()) host.socket.close();
    for (const capture of this.captures.values()) capture.socket.close();
    this.captures.clear();
    for (const subscribers of this.viewers.values()) {
      for (const viewer of subscribers) viewer.close();
    }
    this.hosts.clear();
    this.viewers.clear();
    this.lastFrames.clear();
    await new Promise<void>((resolve) => {
      if (!this.server) {
        resolve();
        return;
      }
      this.server.close(() => {
        resolve();
      });
    });
    this.server = null;
    this.wss = null;
    this.port = null;
  }
}
