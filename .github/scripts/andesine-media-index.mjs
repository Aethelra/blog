// Keep the Hero and Image drop-downs of the Andesine Posts, Categories and Tags schemas in step with the Drive "Media Library" folder: every
// picture copied from it into media/files/ is an option (as files/<name>), so a post picks its picture from a list. Run by the "Sync from Andesine" workflow after drive-media.mjs.
//
//   ANDESINE_SCHEMA_KEY        Andesine secret key with Collections: Write (and nothing else)
//   ANDESINE_COLLECTION        one collection path; by default /Posts, /Categories and /Tags (a missing one is skipped)
//   MEDIA_INDEX_DRY_RUN=1      print what would be added, change nothing
//   node .github/scripts/andesine-media-index.mjs [repo dir]
//
// Rules (the schema is the editor's own; this may only ever add options to two drop-downs):
//  - Options are only added, never removed or renamed, and no other part of any field changes; this is checked on the
//    finished definition before anything is sent, and the run stops instead if it does not hold.
//  - Field ids stay the same, so every entry keeps its values. Andesine asks every schema change to acknowledge
//    possible content loss; an option list that only grows cannot remove content, which the check above guarantees.
//  - If the schema has edits in progress (unapplied draft changes in Andesine), nothing is done: applying would replace
//    them. The draft's hash is sent, so an edit made meanwhile makes the apply fail rather than be overwritten.
//  - When every picture is already an option, nothing is written, so a repeated run changes nothing.
import fs from 'node:fs';
import path from 'node:path';
import { createClient } from '@andesine/sdk';
import { pathToFileURL } from 'node:url';

const repo = path.resolve(process.argv[2] || '.');
const KEY = process.env.ANDESINE_SCHEMA_KEY;
const COLLECTIONS = process.env.ANDESINE_COLLECTION ? [process.env.ANDESINE_COLLECTION] : ['/Posts', '/Categories', '/Tags'];
const DRY = process.env.MEDIA_INDEX_DRY_RUN === '1';
const FIELDS = ['Hero', 'Image'];                       // schema fields (by label) that list pictures
const PICTURE = /\.(webp|png|jpe?g|gif|avif|svg)$/i;

function pictures(dir, base = '') {
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((d) =>
    d.isDirectory() ? pictures(path.join(dir, d.name), `${base}${d.name}/`) : PICTURE.test(d.name) ? [`${base}${d.name}`] : []);
}
async function call(p, what) {
  try { const r = await p; if (r?.error) throw r.error; return r?.data ?? r; }
  catch (e) { throw new Error(`Andesine ${what} failed: ${e.status || ''} ${e.code || ''} ${e.message || e}`.trim()); }
}
// The finished definition may differ from the current one only by options appended to the listed drop-downs.
export function onlyAddsOptions(before, after) {
  if (before.length !== after.length) return 'the number of fields changed';
  for (let i = 0; i < before.length; i++) {
    const a = before[i], b = after[i];
    const { options: ao = [], ...ar } = a, { options: bo = [], ...br } = b;
    if (JSON.stringify(ar) !== JSON.stringify(br)) return `field "${a.label}" changed beyond its options`;
    if (JSON.stringify(bo.slice(0, ao.length)) !== JSON.stringify(ao)) return `field "${a.label}" lost or reordered options`;
    if (bo.length > ao.length && !FIELDS.includes(a.label)) return `field "${a.label}" is not a picture list`;
  }
  return null;
}

async function main() {
  if (!KEY) { console.log('::warning::ANDESINE_SCHEMA_KEY is not set; the Hero/Image lists were not updated.'); return; }
  const client = createClient({ apiKey: KEY });
  // Only pictures from the Drive folder (media/files/) are added; the WordPress-era lists stay as they were chosen.
  const all = pictures(path.join(repo, 'media', 'files')).map((p) => `files/${p}`).sort();
  for (const c of COLLECTIONS) await indexCollection(client, c, all);
}
async function indexCollection(client, COLLECTION, all) {
  let schema;
  try { schema = await call(client.schemas.get({ collectionPath: COLLECTION }), 'reading the schema'); }
  catch (e) { if (COLLECTION !== '/Posts' && /404|not.?found/i.test(e.message)) { console.log(`Media index: ${COLLECTION} does not exist; skipped.`); return; } throw e; }
  const local = schema?.local;
  if (!local?.draft?.fields) throw new Error(`${COLLECTION} has no schema of its own to update`);
  if (local.hasUnappliedChanges) { console.log(`::warning::the ${COLLECTION} schema has edits in progress in Andesine; the Hero/Image lists were left alone this time.`); return; }
  const before = local.draft.fields;
  // Posts has both lists; Categories and Tags have only Hero. A collection with neither is worth a warning.
  if (!FIELDS.some((label) => before.some((f) => f.label === label && f.kind === 'property' && f.type === 'select'))) console.warn(`::warning::${COLLECTION} has no ${FIELDS.join(' or ')} drop-down`);
  let added = 0;
  const after = before.map((f) => {
    if (f.kind !== 'property' || f.type !== 'select' || !FIELDS.includes(f.label)) return f;
    const missing = all.filter((p) => !f.options.includes(p));
    if (missing.length) console.log(`  ${f.label}: ${DRY ? 'would add' : 'adding'} ${missing.join(', ')}`);
    added += missing.length;
    return { ...f, options: [...f.options, ...missing] };
  });
  if (!added) { console.log(`Media index: ${COLLECTION}'s lists already name all ${all.length} pictures from the Drive folder.`); return; }
  const problem = onlyAddsOptions(before, after);
  if (problem) throw new Error(`refusing to change the schema: ${problem}`);
  if (DRY) { console.log(`Media index (dry run): ${added} option(s) would be added; nothing changed.`); return; }
  await call(client.schemas.apply({ schemaID: local.id, definition: { ...local.draft, fields: after }, expectedHash: local.draftHash ?? undefined, confirmedDataLoss: true, name: `Media index: ${added} picture(s) added to the lists` }), 'updating the schema');
  console.log(`Media index: ${COLLECTION}: added ${added} option(s); ${all.length} pictures from the Drive folder are listed.`);
}
if (import.meta.url === pathToFileURL(process.argv[1]).href) main().catch((e) => { console.error(`::error::${e.message}`); process.exit(1); });
