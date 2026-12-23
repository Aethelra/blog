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
//  - Images are never taken from Andesine (it re-encodes them); heroes come from media/ via the Hero field.
//  - Nothing is written when nothing changed, so a repeated webhook makes no commit.
import fs from 'node:fs';
import path from 'node:path';
import YAML from 'yaml';
import TurndownService from 'turndown';
import { gfm } from 'turndown-plugin-gfm';
import { toHTML } from '@andesine/converters/html';
import { publishedContentOptions } from '@andesine/converters';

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

async function api(pathAndQuery) {
  const r = await fetch(API + pathAndQuery, { headers: { Authorization: `Bearer ${KEY}` } });
  const body = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(`Andesine ${r.status} on ${pathAndQuery}: ${body.message || ''}`);
  return body;
}

// Every published entry of the collection, from one snapshot (so a publish in the middle cannot mix versions).
async function publishedEntries() { return publishedEntriesOf(COLLECTION); }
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

async function bodyMarkdown(entry) {
  // The body is the "Content" fragment (a schema-less entry has only its whole document).
  const doc = entry.fragments?.content?.content ?? entry.content;
  let html = await toHTML(doc, { ...publishedContentOptions(entry), title: 'omit' });
  if (/<img\b/i.test(html)) console.warn(`  ${entry.path}: images in the body are not published (they come from media/ via the Hero/Image fields)`);
  html = html.replace(/ id="[^"]*"/g, '');   // heading anchors; the site adds none
  // Table cells: Andesine writes the default spans and wraps each cell's text in <p>; a plain cell is just its text.
  html = html.replace(/<(td|th) colspan="1" rowspan="1">/g, '<$1>');
  html = html.replace(/<(td|th)([^>]*)><p>([\s\S]*?)<\/p><\/\1>/g, (m, tag, attrs, inner) => (inner.includes('<p>') ? m : `<${tag}${attrs}>${inner}</${tag}>`));
  return td.turndown(html).replace(/\n{3,}/g, '\n\n').trim() + '\n';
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
  delete managed.slug;
  if (managed.date && old.fm.date && String(old.fm.date).startsWith(managed.date)) managed.date = old.fm.date; // keep the time of day
  else if (managed.date) managed.date = `${managed.date}T09:00:00+08:00`;
  const fm = { ...old.fm, ...managed, slug };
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
