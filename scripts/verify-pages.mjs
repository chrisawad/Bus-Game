import assert from 'node:assert/strict';
import { readFile, stat } from 'node:fs/promises';

const root = new URL('../dist/', import.meta.url);
const read = file => readFile(new URL(file, root), 'utf8');
assert(process.env.PWA_BASE_URL, 'Set PWA_BASE_URL to the GitHub Pages deployment URL.');
const site = new URL(process.env.PWA_BASE_URL.replace(/\/?$/, '/'));
const html = await read('index.html');
const href = html.match(/<link\b[^>]*rel="manifest"[^>]*href="([^"]+)"/)?.[1];
assert(href, 'Missing manifest link');
const manifestURL = new URL(href, site);
assert.equal(manifestURL.href, new URL('manifest.webmanifest', site).href);
const manifest = JSON.parse(await read('manifest.webmanifest'));

// Existing Chromium installs use the origin-root identity even for project Pages.
assert.equal(manifest.id, './');
assert.equal(new URL(manifest.scope, manifestURL).href, site.href);
assert.equal(new URL(manifest.start_url, manifestURL).href, site.href);
assert.equal(manifest.short_name, 'Bus Jam');
assert(manifest.related_applications.some(app => app.platform === 'webapp'
  && app.id === site.origin + '/' && new URL(app.url, manifestURL).href === manifestURL.href),
  'Bus Jam must identify the installed app using the production origin and manifest');
const sw = await read('sw.js');
const urls = [...manifest.icons.map(icon => icon.src), 'index.html',
  ...Array.from(html.matchAll(/(?:href|src)="([^"]+\.(?:js|css|svg|png))"/g), m => m[1])];
for (const url of urls) {
  const absolute = new URL(url, site).href;
  assert(absolute.startsWith(site.href), 'Asset outside the Pages scope: ' + url);
  const file = absolute.slice(site.href.length);
  assert((await stat(new URL(file, root))).isFile(), 'Missing ' + file);
  assert(sw.includes(file), 'Missing from offline precache: ' + file);
}
console.log('Verified Bus Jam manifest, install identity and offline shell at ' + site.href);
