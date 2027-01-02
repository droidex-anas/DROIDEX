// Serves this checkout to a phone the way production does: built, minified and
// rebuilt on every save. The dev server sends hundreds of separate modules and
// React's development build, which a phone over a tunnel takes seconds to run.
import { fileURLToPath } from 'node:url';
import { build, preview } from 'vite';

const configFile = fileURLToPath(new URL('./vite.config.ts', import.meta.url));

const watcher = await build({ configFile, logLevel: 'warn', build: { watch: {} } });
await new Promise((resolve, reject) => {
  watcher.on('event', (event) => {
    if (event.code === 'ERROR') {
      console.error(event.error);
      reject(event.error);
    }
    if (event.code !== 'END') return;
    console.log(`Built ${new Date().toLocaleTimeString()}. Reload the phone to see it.`);
    resolve();
  });
});

const server = await preview({ configFile });
server.printUrls();
console.log(`
A phone needs HTTPS. Keep one address, so it stays paired between runs:
  tailscale serve --bg 1421      private to your own devices
  cloudflared tunnel run <name>  a named tunnel; quick tunnels change address each run
Then put that address in Settings > Connections > Relay > Change… > Web client URL,
and allow it at your relay (WEB_ORIGIN takes a comma-separated list).`);
