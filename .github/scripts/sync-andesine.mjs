// Sync published Andesine entries into posts/*.md. Run by the "Sync from Andesine" workflow.
//
//   ANDESINE_PUBLISHABLE_KEY  read-only key (reads published content only)
//   ANDESINE_COLLECTION       collection path, default /Posts
//
// It also syncs the Categories and Tags collections (each entry is a category or tag by name, with an optional Hero
// and Description) into categories/<slug>.md and tags/<slug>.md, and writes scheduled-posts.json: the posts dated
// after today (Singapore time). When a post's day comes it leaves that list, and the changed file rebuilds the site.
//   node .github/scripts/sync-andesine.mjs [repo dir]
//
// Rules (so the sync can never damage what it does not own):
//  - Only entries published in Andesine are written. A post that is not in Andesine is never touched.
//  - Front matter keys Andesine does not manage are kept as they are (e.g. a WordPress-era post's id, align).
//  - A post is deleted only if it carries andesine_id and that entry is no longer published.
//  - Heroes come from media/ via the Hero field. A picture inserted in the body with Andesine's Image block is shown as
//    the Drive Media Library original it matches (Andesine re-encodes uploads, so its copy is never the original file);
//    one that matches no Drive picture is stored once as Andesine's copy in media/andesine/<asset id>.<ext>. A file in
//    media/andesine/ that no post uses any more is deleted, so no copy is ever left behind.
//  - Nothing is written when nothing changed, so a repeated webhook makes no commit.
import fs from 'node:fs';
import path from 'node:path';
import YAML from 'yaml';
import TurndownService from 'turndown';
import { gfm } from 'turndown-plugin-gfm';
import { toHTML } from '@andesine/converters/html';
import { publishedContentOptions } from '@andesine/converters';
import sharp from 'sharp';
import crypto from 'node:crypto';

const repo = path.resolve(process.argv[2] || '.');
const KEY = process.env.ANDESINE_PUBLISHABLE_KEY;
const COLLECTION = process.env.ANDESINE_COLLECTION || '/Posts';
const API = 'https://api.andesine.app';
if (!KEY) {
  // Not set up yet (or the secret was removed): skip quietly instead of failing every scheduled run.
  console.log('::warning::ANDESINE_PUBLISHABLE_KEY is not set; nothing was synced.');
  process.exit(0);
}
const postsDir = path.join(repo, 'posts');

// Every request to Andesine is counted: the free plan stops the API for the rest of the month at 50,000 calls.
let apiCalls = 0;
async function api(pathAndQuery) {
  apiCalls++;
  const r = await fetch(API + pathAndQuery, { headers: { Authorization: `Bearer ${KEY}` } });
  const body = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(`Andesine ${r.status} on ${pathAndQuery}: ${body.message || ''}`);
  return body;
}

// Every published entry of the collection, from one snapshot (so a publish in the middle cannot mix versions).
// Posts live in COLLECTION and in its type folders (Posts/Blog, Posts/News). Andesine lists only a collection's own
// entries, not its subcollections', so each folder is asked for separately; a folder that does not exist (or has
// nothing published) answers 404 and adds nothing. The folder sets the post's type; the Type field is the fallback
// for a post outside the folders.
const TYPE_FOLDERS = { Blog: 'blog', News: 'news' };
async function publishedEntries() {
  const out = await publishedEntriesOf(COLLECTION);
  for (const folder of Object.keys(TYPE_FOLDERS)) {
    try { out.push(...(await publishedEntriesOf(`${COLLECTION}/${folder}`))); }
    catch (e) { if (!/^Andesine 404 /.test(e.message)) throw e; }
  }
  return out;
}
const folderType = (e) => { const m = String(e.path || '').match(/^\/[^/]+\/([^/]+)\//); return m && TYPE_FOLDERS[m[1]] ? TYPE_FOLDERS[m[1]] : null; };
async function publishedEntriesOf(collection) {
  const out = [];
  let q = `/content/entries?channel=published&collectionPath=${encodeURIComponent(collection)}&includeContent=true&limit=50`;
  for (;;) {
    const page = await api(q);
    out.push(...page.data);
    if (!page.pagination?.hasMore) return out;
    q = `/content/entries?snapshotID=${page.snapshotID}&cursor=${encodeURIComponent(page.pagination.nextCursor)}&collectionPath=${encodeURIComponent(collection)}&includeContent=true&limit=50`;
  }
}

// Andesine names keys in camelCase ("Button URL" -> buttonUrl); the posts use snake_case (button_url).
const snake = (k) => k.replace(/([a-z0-9])([A-Z])/g, '$1_$2').replace(/([A-Z])([A-Z][a-z])/g, '$1_$2').toLowerCase();

const td = new TurndownService({
  // A paragraph holding only a non-breaking space is a deliberate vertical gap (a WordPress-era spacer): keep it.
  blankReplacement: (content, node) => (node.nodeName === 'P' && node.textContent.includes('\u00a0') ? '\n\n&nbsp;\n\n' : node.isBlock ? '\n\n' : ''),
  headingStyle: 'atx', bulletListMarker: '-', emDelimiter: '*', strongDelimiter: '**', codeBlockStyle: 'fenced' });
td.use(gfm);
td.keep(['abbr', 'sup', 'sub', 'u']);
td.addRule('noImages', { filter: 'img', replacement: () => '' });
// Andesine wraps each list item's text in <p>. An item's only paragraph is just its text, so the list stays tight
// (no blank lines), also when the item holds a nested list.
td.addRule('tightItem', {
  filter: (n) => n.nodeName === 'P' && n.parentNode.nodeName === 'LI' && Array.from(n.parentNode.childNodes).filter((c) => c.nodeName === 'P').length === 1,
  replacement: (content) => content,
});

// ---------- pictures in the body ----------
// Andesine names an uploaded picture only by an asset id and re-encodes it, so it is recognised by its content: a 16x16
// greyscale fingerprint of Andesine's thumbnail against each Drive picture of the same shape (the same picture differs
// by about 1 in 255 per pixel, a different one by tens). FINGERPRINT_MAX sits far between the two.
const FINGERPRINT_MAX = 8;
const fingerprint = async (input) => sharp(input).resize(16, 16, { fit: 'fill' }).greyscale().raw().toBuffer();
const fpDistance = (a, b) => a.reduce((sum, v, i) => sum + Math.abs(v - b[i]), 0) / a.length;
let drivePictures;   // [{ rel, ratio, fp }], read once
// The Drive folder's files below media/: media/files/, and any file media/.drive.json says the folder holds elsewhere
// (a Drive upload identical to a file that was already in the repo is not copied twice).
function driveMediaPaths() {
  const out = new Set();
  const dir = path.join(repo, 'media', 'files');
  for (const f of fs.existsSync(dir) ? fs.readdirSync(dir) : []) out.add(`files/${f}`);
  const list = path.join(repo, 'media', '.drive.json');
  if (fs.existsSync(list)) for (const v of Object.values(JSON.parse(fs.readFileSync(list, 'utf8')))) if (v?.path && fs.existsSync(path.join(repo, 'media', v.path))) out.add(v.path);
  return [...out].sort();
}
async function drivePictureList() {
  if (drivePictures) return drivePictures;
  drivePictures = [];
  for (const rel of driveMediaPaths().filter((r) => /\.(jpe?g|png|webp|avif|gif)$/i.test(r))) {
    try {
      const file = path.join(repo, 'media', rel);
      const m = await sharp(file).metadata();
      drivePictures.push({ rel, ratio: m.width / m.height, fp: await fingerprint(file) });
    } catch (e) { console.warn(`  media/${rel}: not readable as a picture (${e.message})`); }
  }
  return drivePictures;
}
// A GIF still from the site's /stills/gif/ page carries a code naming its GIF (website build.mjs, gifStill): a black
// band of STILL_BAND of the height at the bottom, whose last STILL_CODE holds STILL_CELLS black/white blocks:
// guards 1,0 · the first 32 bits of the GIF's SHA-256 · the 8-bit sum of those 4 bytes · guards 0,1. The same numbers
// as the build: they are the format.
// The still's corners are rounded by 2em (the em: STILL_EM of the label row's height) and the code row is inset by that.
const STILL_BAND = 0.16, STILL_CODE = 0.06, STILL_CELLS = 44, STILL_EM = 0.55, STILL_RADIUS_EM = 2;
async function readStillCode(bytes) {
  const { data, info } = await sharp(bytes).flatten({ background: '#ffffff' }).greyscale().raw().toBuffer({ resolveWithObject: true });
  const { width: w, height: h } = info;
  const code = Math.round(h * STILL_CODE);
  const label = Math.round(h * STILL_BAND) - code, em = Math.round(label * STILL_EM);
  const r = Math.min(Math.round(STILL_RADIUS_EM * em), Math.floor(w / 4)), span = w - 2 * r;
  if (code < 3 || span < STILL_CELLS * 3) return null;
  const y0 = h - code + Math.floor(code / 4), y1 = h - Math.floor(code / 4);
  const bits = [];
  for (let i = 0; i < STILL_CELLS; i++) {
    const x0 = Math.floor(r + (i * span) / STILL_CELLS + span / STILL_CELLS / 4), x1 = Math.ceil(r + ((i + 1) * span) / STILL_CELLS - span / STILL_CELLS / 4);
    let sum = 0, n = 0;
    for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) { sum += data[y * w + x]; n++; }
    const mean = sum / n;
    if (mean > 64 && mean < 192) return null;   // neither black nor white: not a code
    bits.push(mean >= 128 ? 1 : 0);
  }
  if (bits[0] !== 1 || bits[1] !== 0 || bits[42] !== 0 || bits[43] !== 1) return null;
  const byte = (k) => bits.slice(2 + k * 8, 10 + k * 8).reduce((v, b) => (v << 1) | b, 0);
  const id = [0, 1, 2, 3].map(byte);
  if (((id[0] + id[1] + id[2] + id[3]) & 255) !== byte(4)) return null;
  return id.map((b) => b.toString(16).padStart(2, '0')).join('');
}
let driveGifIds;   // first 32 bits of SHA-256 (hex) -> media path, for the Drive GIFs
function driveGifs() {
  if (driveGifIds) return driveGifIds;
  driveGifIds = new Map();
  for (const rel of driveMediaPaths().filter((r) => /\.gif$/i.test(r))) {
    const id = crypto.createHash('sha256').update(fs.readFileSync(path.join(repo, 'media', rel))).digest('hex').slice(0, 8);
    if (!driveGifIds.has(id)) driveGifIds.set(id, rel);
  }
  return driveGifIds;
}
const andesineDir = path.join(repo, 'media', 'andesine');
const EXT = { jpeg: 'jpg', png: 'png', webp: 'webp', gif: 'gif', avif: 'avif' };
async function assetBytes(a) {
  apiCalls++;
  const r = await fetch(a.url, { headers: { Authorization: `Bearer ${KEY}` } });
  if (!r.ok) throw new Error(`Andesine ${r.status} downloading asset ${a.assetID} (${a.variant})`);
  return Buffer.from(await r.arrayBuffer());
}
// Each picture is looked up once: posts/.andesine-pictures.json remembers which media file every Andesine picture is
// shown from (committed with the posts). A picture shown from Andesine's copy is looked at again only when the Drive
// folder's list of pictures changed, in case its original has arrived since. Entries no post uses are dropped.
const cacheFile = path.join(postsDir, '.andesine-pictures.json');
const cache = fs.existsSync(cacheFile) ? JSON.parse(fs.readFileSync(cacheFile, 'utf8')) : {};
const cacheUsed = new Set();
const driveListKey = () => driveMediaPaths().join('\n');
const DRIVE_KEY = crypto.createHash('sha256').update(driveListKey()).digest('hex').slice(0, 16);

// The media path (below media/) a body picture is shown from.
async function pictureFor(entry, assetID) {
  cacheUsed.add(assetID);
  const hit = cache[assetID];
  if (hit && fs.existsSync(path.join(repo, 'media', hit.rel)) && (!hit.rel.startsWith('andesine/') || hit.drive === DRIVE_KEY)) return hit.rel;
  const rel = await lookUpPicture(entry, assetID);
  cache[assetID] = rel.startsWith('andesine/') ? { rel, drive: DRIVE_KEY } : { rel };
  return rel;
}
async function lookUpPicture(entry, assetID) {
  const variants = (entry.assets || []).filter((a) => a.assetID === assetID);
  const source = variants.find((a) => a.variant === 'source');
  if (!source) throw new Error(`${entry.path}: picture ${assetID} has no source file in Andesine`);
  const probe = variants.find((a) => a.variant === 'thumbnail') || source;
  const probeBytes = await assetBytes(probe);
  // A GIF still says which GIF it stands for; the code is exact, so it wins over comparing pictures.
  let gifId = await readStillCode(probeBytes);
  if (!gifId && probe !== source) gifId = await readStillCode(await assetBytes(source));
  if (gifId) {
    if (driveGifs().has(gifId)) return driveGifs().get(gifId);
    console.log(`::warning::${entry.path}: a GIF still names a GIF that is not in the Drive folder any more (code ${gifId}); the still itself is shown`);
  }
  const fp = await fingerprint(probeBytes);
  const ratio = source.width / source.height;
  const matches = [];
  for (const d of await drivePictureList()) {
    if (Math.abs(d.ratio - ratio) / ratio > 0.01) continue;
    const dist = fpDistance(fp, d.fp);
    if (dist <= FINGERPRINT_MAX) matches.push({ rel: d.rel, dist });
  }
  matches.sort((a, b) => a.dist - b.dist);
  // Two Drive pictures that look alike (e.g. GIFs that start on the same frame) cannot be told apart reliably: the
  // closest is used, and the run says so, naming both.
  if (matches.length > 1 && matches[1].dist - matches[0].dist < 2) {
    console.log(`::warning::${entry.path}: a picture looks like more than one Drive picture (${matches.slice(0, 3).map((m) => `media/${m.rel}`).join(', ')}); using media/${matches[0].rel}. If it is the wrong one, make one of the GIFs start on a different frame.`);
  }
  if (matches.length) return matches[0].rel;
  const rel = `andesine/${assetID}.${EXT[source.format] || source.format}`;
  const file = path.join(repo, 'media', rel);
  if (!fs.existsSync(file)) {
    fs.mkdirSync(andesineDir, { recursive: true });
    fs.writeFileSync(file, await assetBytes(source));
    console.log(`  ${entry.path}: picture ${assetID} is not in the Drive folder; stored Andesine's copy as media/${rel}`);
  }
  return rel;
}
const usedAndesine = new Set();   // media/andesine/ files the published posts use

async function bodyMarkdown(entry) {
  // The body is the "Content" fragment (a schema-less entry has only its whole document).
  const doc = structuredClone(entry.fragments?.content?.content ?? entry.content);
  // Each picture becomes a placeholder paragraph, replaced after the conversion by the site's picture line
  // [image: <media path> | <alt> | <caption>] (so the conversion cannot escape or drop it).
  const pictures = [];
  async function swap(node) {
    if (!node || !Array.isArray(node.content)) return;
    for (let i = 0; i < node.content.length; i++) {
      const c = node.content[i];
      if (c?.type === 'image' && c.attrs?.assetID) {
        const rel = await pictureFor(entry, c.attrs.assetID);
        if (rel.startsWith('andesine/')) usedAndesine.add(rel.slice('andesine/'.length));
        const clean = (t) => String(t || '').replace(/[\]|\n]+/g, ' ').trim();
        pictures.push(`[image: ${rel} | ${clean(c.attrs.alt)} | ${clean(c.attrs.caption)}]`);
        node.content[i] = { type: 'paragraph', content: [{ type: 'text', text: `XRPICTURE${pictures.length - 1}X` }] };
      } else await swap(c);
    }
  }
  await swap(doc);
  let html = await toHTML(doc, { ...publishedContentOptions(entry), title: 'omit' });
  if (/<img\b/i.test(html)) console.warn(`  ${entry.path}: a picture in the body has no Andesine asset and was left out`);
  html = html.replace(/ id="[^"]*"/g, '');   // heading anchors; the site adds none
  // Table cells: Andesine writes the default spans and wraps each cell's text in <p>; a plain cell is just its text.
  html = html.replace(/<(td|th) colspan="1" rowspan="1">/g, '<$1>');
  html = html.replace(/<(td|th)([^>]*)><p>([\s\S]*?)<\/p><\/\1>/g, (m, tag, attrs, inner) => (inner.includes('<p>') ? m : `<${tag}${attrs}>${inner}</${tag}>`));
  return td.turndown(html).replace(/XRPICTURE(\d+)X/g, (m, n) => pictures[Number(n)]).replace(/\n{3,}/g, '\n\n').trim() + '\n';
}

function readPost(file) {
  const text = fs.readFileSync(file, 'utf8');
  const m = text.match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/);
  return m ? { fm: YAML.parse(m[1]) || {}, body: m[2] } : { fm: {}, body: text };
}
function writePost(file, fm, body) {
  const yaml = YAML.stringify(fm, { lineWidth: 0 }).trimEnd();
  fs.writeFileSync(file, `---\n${yaml}\n---\n${body}`);
}

const entries = await publishedEntries();
console.log(`Andesine ${COLLECTION}: ${entries.length} published entr${entries.length === 1 ? 'y' : 'ies'}`);
fs.mkdirSync(postsDir, { recursive: true });
const existing = new Map();   // andesine_id or slug -> file
for (const f of fs.readdirSync(postsDir).filter((f) => f.endsWith('.md'))) {
  const { fm } = readPost(path.join(postsDir, f));
  existing.set(`slug:${fm.slug || f.slice(0, -3)}`, f);
  if (fm.andesine_id) existing.set(`id:${fm.andesine_id}`, f);
}

const seen = new Set();
let written = 0, unchanged = 0, removed = 0;
for (const e of entries) {
  const props = Object.fromEntries(Object.entries(e.properties || {}).map(([k, v]) => [snake(k), v?.value ?? null]));
  const slug = (props.slug || e.slugPath.split('/').pop()).trim();
  if (!/^[a-z0-9-]+$/.test(slug)) { console.warn(`  skipped ${e.path}: slug "${slug}" may only use a-z, 0-9 and -`); continue; }
  const file = existing.get(`id:${e.id}`) || existing.get(`slug:${slug}`) || `${slug}.md`;
  const full = path.join(postsDir, file);
  const old = fs.existsSync(full) ? readPost(full) : { fm: {}, body: '' };
  // Managed keys: the entry's title and every field it has; empty fields are dropped (as on a new post).
  const managed = { title: e.name, ...props, andesine_id: e.id };
  const typeFromFolder = folderType(e);
  if (typeFromFolder) {
    if (props.type && props.type !== typeFromFolder) console.log(`  ${e.path}: its Type says "${props.type}" but it is in the ${typeFromFolder} folder; the folder wins`);
    managed.type = typeFromFolder;
  }
  delete managed.slug;
  if (managed.date && old.fm.date && String(old.fm.date).startsWith(managed.date)) managed.date = old.fm.date; // keep the time of day
  else if (managed.date) managed.date = `${managed.date}T09:00:00+08:00`;
  const fm = { ...old.fm, ...managed, slug };
  // A post's type comes from its folder (Posts/Blog, Posts/News). One with none (e.g. created at the top of Posts) is
  // skipped with a warning instead of written, because the website cannot build a post without a type.
  if (!Object.values(TYPE_FOLDERS).includes(fm.type)) {
    console.log(`::warning::${e.path}: not in Posts/Blog or Posts/News, so it has no type; move it into one of those folders. Skipped.`);
    if (fs.existsSync(full)) seen.add(file);
    continue;
  }
  for (const [k, v] of Object.entries(fm)) if (v === null || v === '' || (Array.isArray(v) && !v.length)) delete fm[k];
  const body = await bodyMarkdown(e);
  // modified (the article's dateModified and the sitemap's lastmod) moves only when the post itself changed: to the
  // time its Andesine version was saved. A new post has none; a republish with no change keeps the old one.
  const withoutModified = (f, b) => YAML.stringify({ ...f, modified: undefined }, { lineWidth: 0 }) + b;
  if (fs.existsSync(full) && withoutModified(fm, body) !== withoutModified(old.fm, old.body)) {
    fm.modified = e.version?.createdAt || new Date().toISOString();
  }
  const before = fs.existsSync(full) ? fs.readFileSync(full, 'utf8') : null;
  writePost(full, fm, body);
  if (before === fs.readFileSync(full, 'utf8')) unchanged++;
  else { written++; console.log(`  ${before === null ? 'added' : 'updated'} posts/${file}`); }
  seen.add(file);
}
// An empty answer never deletes anything: a wrong collection path or an API hiccup must not wipe the blog.
for (const f of entries.length ? fs.readdirSync(postsDir).filter((f) => f.endsWith('.md')) : []) {
  const { fm } = readPost(path.join(postsDir, f));
  if (fm.andesine_id && !seen.has(f)) { fs.rmSync(path.join(postsDir, f)); removed++; console.log(`  removed posts/${f} (no longer published in Andesine)`); }
}
console.log(`done: ${written} written, ${unchanged} unchanged, ${removed} removed`);
// No orphans: a stored Andesine copy that no published post uses any more is deleted, and so is its cache entry
// (never on an empty answer).
if (entries.length) {
  for (const id of Object.keys(cache)) if (!cacheUsed.has(id)) delete cache[id];
  const text = Object.keys(cache).length ? JSON.stringify(Object.fromEntries(Object.entries(cache).sort()), null, 2) + '\n' : null;
  if (text === null) { if (fs.existsSync(cacheFile)) fs.rmSync(cacheFile); }
  else if (!fs.existsSync(cacheFile) || fs.readFileSync(cacheFile, 'utf8') !== text) fs.writeFileSync(cacheFile, text);
}
if (entries.length && fs.existsSync(andesineDir)) {
  // In use = named by any post file now in posts/ (also one this run skipped), not only by the posts just written.
  const postTexts = fs.readdirSync(postsDir).filter((f) => f.endsWith('.md')).map((f) => fs.readFileSync(path.join(postsDir, f), 'utf8'));
  for (const f of fs.readdirSync(andesineDir)) {
    if (usedAndesine.has(f) || postTexts.some((t) => t.includes(`andesine/${f}`))) continue;
    fs.rmSync(path.join(andesineDir, f));
    console.log(`  removed media/andesine/${f} (no post uses it any more)`);
  }
}

// ---------- Categories and Tags ----------
// The slug is the site's own (build.mjs termSlug): a category "Hiring Tips" is /category/hiring-tips/.
const termSlug = (name) => String(name).normalize('NFKD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
async function syncTerms(collection, dirName) {
  const dir = path.join(repo, dirName);
  fs.mkdirSync(dir, { recursive: true });
  let list;
  try { list = await publishedEntriesOf(collection); }
  catch (e) {
    // Andesine answers 404 for a collection with nothing published (or none at all): there is nothing to sync.
    if (/^Andesine 404 /.test(e.message)) { console.log(`Andesine ${collection}: nothing published`); return; }
    console.log(`::warning::${collection}: ${e.message}; left as it was`); return;
  }
  const kept = new Set();
  let changed = 0;
  for (const e of list) {
    const slug = termSlug(e.name);
    if (!slug) { console.warn(`  skipped ${e.path}: its name has no letters or digits`); continue; }
    const props = Object.fromEntries(Object.entries(e.properties || {}).map(([k, v]) => [snake(k), v?.value ?? null]));
    const fm = { name: e.name.trim(), hero: props.hero || undefined, description: String(props.description || '').trim() || undefined, andesine_id: e.id };
    const file = path.join(dir, `${slug}.md`);
    const text = `---\n${YAML.stringify(fm, { lineWidth: 0 }).trimEnd()}\n---\n`;
    if (!fs.existsSync(file) || fs.readFileSync(file, 'utf8') !== text) { fs.writeFileSync(file, text); changed++; console.log(`  wrote ${dirName}/${slug}.md`); }
    kept.add(`${slug}.md`);
  }
  // Like posts: an empty answer deletes nothing, and only files this sync wrote (with andesine_id) are ever removed.
  for (const f of list.length ? fs.readdirSync(dir).filter((f) => f.endsWith('.md')) : []) {
    if (kept.has(f)) continue;
    if (readPost(path.join(dir, f)).fm.andesine_id) { fs.rmSync(path.join(dir, f)); changed++; console.log(`  removed ${dirName}/${f} (no longer published in Andesine)`); }
  }
  console.log(`Andesine ${collection}: ${list.length} published, ${changed} file(s) changed`);
}
await syncTerms('/Categories', 'categories');
await syncTerms('/Tags', 'tags');
// About 1,500 scheduled runs a month: warn while there is still room under the free plan's 50,000.
console.log(`Andesine API calls this run: ${apiCalls}`);
if (apiCalls * 1500 > 35000) console.log(`::warning::${apiCalls} Andesine API calls in one run would be about ${apiCalls * 1500} a month, close to the free plan's 50,000 limit`);

// ---------- scheduled posts ----------
const sgDay = (d) => new Date(new Date(d).getTime() + 8 * 3600e3).toISOString().slice(0, 10);
const today = sgDay(Date.now());
const scheduled = fs.readdirSync(postsDir).filter((f) => f.endsWith('.md'))
  .map((f) => ({ post: f, day: sgDay(readPost(path.join(postsDir, f)).fm.date) }))
  .filter((x) => x.day > today).sort((a, b) => a.day.localeCompare(b.day) || a.post.localeCompare(b.post));
const scheduleFile = path.join(repo, 'scheduled-posts.json');
const scheduleText = JSON.stringify(scheduled, null, 2) + '\n';
if (!fs.existsSync(scheduleFile) || fs.readFileSync(scheduleFile, 'utf8') !== scheduleText) {
  fs.writeFileSync(scheduleFile, scheduleText);
  console.log(`scheduled-posts.json: ${scheduled.length ? scheduled.map((x) => `${x.post} on ${x.day}`).join(', ') : 'none waiting'}`);
}
