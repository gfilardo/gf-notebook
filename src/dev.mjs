import { readFile, readdir, stat } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { build } from './build.mjs';
import { preview } from './preview.mjs';
import { validateConfig } from './urls.mjs';

const root = process.cwd();
const site = validateConfig({
  ...JSON.parse(await readFile('site.config.json', 'utf8')),
  ...(process.env.SITE_ORIGIN !== undefined && { origin: process.env.SITE_ORIGIN }),
  ...(process.env.SITE_BASE_PATH !== undefined && { basePath: process.env.SITE_BASE_PATH })
});
const prefix = site.basePath + '/__live_reload';
const client = `
const script = document.currentScript;
async function check() {
  try {
    const response = await fetch(new URL('./revision', script.src), { cache: 'no-store' });
    if (response.ok && await response.text() !== script.dataset.revision) {
      location.reload();
      return;
    }
  } catch { /* Reconnect when the local server returns. */ }
  setTimeout(check, 750);
}
check();`;
const liveReload = {
  revision: randomUUID(),
  serve(raw, req, res) {
    const isScript = raw === prefix + '/client.js';
    if (!isScript && raw !== prefix + '/revision') return false;
    res.writeHead(200, {
      'Content-Type': isScript ? 'text/javascript' : 'text/plain',
      'Cache-Control': 'no-store'
    });
    res.end(req.method === 'HEAD' ? undefined : isScript ? client : this.revision);
    return true;
  },
  inject(html, revision) {
    return html.replace(/<\/body>/i, `<script src="${prefix}/client.js" data-revision="${revision}"></script></body>`);
  }
};

async function rebuild() {
  try {
    await build(root, site);
    liveReload.revision = randomUUID();
    console.log('Built site.');
  } catch (error) {
    console.error(error.message);
  }
}

const server = preview(root, site.basePath, liveReload);
async function snapshot() {
  const entries = [];
  for (const root of ['content', 'templates', 'static']) {
    for (const name of await readdir(root, { recursive: true })) {
      const file = root + '/' + name;
      const info = await stat(file, { bigint: true });
      if (info.isFile()) entries.push(JSON.stringify([file, String(info.mtimeNs), String(info.ctimeNs)]));
    }
  }
  return entries.sort().join('\n');
}

let previous = await snapshot();
async function monitor() {
  while (!stopping) {
    await delay(500);
    if (stopping) break;
    try {
      const current = await snapshot();
      if (current !== previous) {
        previous = current;
        await rebuild();
      }
    } catch (error) {
      // Editors can replace a file between the directory scan and stat.
      if (error.code !== 'ENOENT') console.error(error.message);
    }
  }
}
let stopping = false;
function stop() {
  stopping = true;
  if (server.listening) server.close();
}
process.on('SIGINT', stop);
process.on('SIGTERM', stop);
await rebuild();
if (!stopping) server.listen(Number(process.env.PORT ?? 8000), '127.0.0.1', () => {
  console.log(`Development: http://localhost:${server.address().port}${site.basePath}/`);
});
void monitor();
