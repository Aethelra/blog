// Copy media from a Google Drive folder into media/files/, byte for byte. Run by the "Sync from Andesine" workflow
// before the posts are synced, so a post can name a file that was just dropped into the folder.
//
//   GDRIVE_SA_KEY     the JSON key of a Google service account that can read the folder (shared with it as Viewer)
//   GDRIVE_FOLDER_ID  the folder's id (the last part of its drive.google.com/drive/folders/... address)
//   node .github/scripts/drive-media.mjs [repo dir]
//
// Rules:
//  - Lossless: a file is written only after its bytes match the MD5 that Drive reports for it.
//  - Additive: a file removed from Drive stays in media/files/ (a published post may still show it).
//  - A changed file in Drive (same name, new bytes) replaces the copy; an unchanged one is not downloaded again.
//  - A file whose bytes are already in media/ under any name (e.g. a WordPress-era hero) is not copied a second time.
//  - Google Docs/Sheets/Slides and folders are skipped (they have no bytes to copy).
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { pathToFileURL } from 'node:url';

// The name a Drive file gets in media/files/ (and in the Hero/Image lists in Andesine, as files/<name>):
// spaces become dashes, anything but letters, digits, dot, dash and underscore is dropped. "Team photo (1).JPG" ->
// "Team-photo-1.JPG".
export function mediaName(name) {
  return String(name).trim().replace(/\s+/g, '-').replace(/[^A-Za-z0-9._-]/g, '').replace(/-+/g, '-').replace(/^[-.]+/, '');
}
export const MEDIA_DIR = 'files';   // media/files/<name>, served at /wp-content/uploads/files/<name>

const API = process.env.GDRIVE_API || 'https://www.googleapis.com/drive/v3';
const COPYABLE = /^(image|video|audio)\/|^application\/pdf$/;

export async function accessToken(key) {
  const b64 = (o) => Buffer.from(typeof o === 'string' ? o : JSON.stringify(o)).toString('base64url');
  const now = Math.floor(Date.now() / 1000);
  const tokenUri = key.token_uri || 'https://oauth2.googleapis.com/token';
  const unsigned = `${b64({ alg: 'RS256', typ: 'JWT' })}.${b64({ iss: key.client_email, scope: 'https://www.googleapis.com/auth/drive.readonly', aud: tokenUri, iat: now, exp: now + 600 })}`;
  const jwt = `${unsigned}.${crypto.sign('RSA-SHA256', Buffer.from(unsigned), key.private_key).toString('base64url')}`;
  const r = await fetch(tokenUri, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer', assertion: jwt }) });
  const body = await r.json().catch(() => ({}));
  if (!r.ok || !body.access_token) throw new Error(`Google sign-in failed (${r.status}): ${body.error_description || body.error || 'no token'}`);
  return body.access_token;
}

async function listFolder(token, folderId) {
  const files = [];
  let pageToken = '';
  do {
    const q = new URLSearchParams({ q: `'${folderId}' in parents and trashed = false`, fields: 'nextPageToken, files(id, name, mimeType, md5Checksum, size, createdTime)', pageSize: '1000', supportsAllDrives: 'true', includeItemsFromAllDrives: 'true' });
    if (pageToken) q.set('pageToken', pageToken);
    const r = await fetch(`${API}/files?${q}`, { headers: { authorization: `Bearer ${token}` } });
    const body = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(`Drive listing failed (${r.status}): ${body.error?.message || ''} (is the folder shared with the service account?)`);
    files.push(...(body.files || []));
    pageToken = body.nextPageToken || '';
  } while (pageToken);
  return files;
}

const md5 = (buf) => crypto.createHash('md5').update(buf).digest('hex');

export async function syncDriveMedia(repo) {
  const rawKey = process.env.GDRIVE_SA_KEY, folderId = process.env.GDRIVE_FOLDER_ID;
  if (!rawKey || !folderId) { console.log('::warning::GDRIVE_SA_KEY or GDRIVE_FOLDER_ID is not set; no media copied from Drive.'); return { copied: 0, unchanged: 0, skipped: 0 }; }
  let key;
  try { key = JSON.parse(rawKey); } catch { throw new Error('GDRIVE_SA_KEY is not the JSON key file of a service account'); }
  if (!key.client_email || !key.private_key) throw new Error('GDRIVE_SA_KEY has no client_email/private_key');
  const token = await accessToken(key);
  const dir = path.join(repo, 'media', MEDIA_DIR);
  fs.mkdirSync(dir, { recursive: true });
  const files = await listFolder(token, folderId);
  const byName = new Map();
  // Every file already in media/, by size; hashed only when a Drive file of the same size asks, at most once each.
  // Drive reports each file's MD5 and size in the listing, so a duplicate is recognised without downloading it.
  const bySize = new Map();
  const walk = (d) => { for (const e of fs.readdirSync(d, { withFileTypes: true })) { const p = path.join(d, e.name); if (e.isDirectory()) walk(p); else { const n = fs.statSync(p).size; bySize.set(n, [...(bySize.get(n) || []), p]); } } };
  walk(path.join(repo, 'media'));
  const hashes = new Map();
  const hashOf = (p) => { if (!hashes.has(p)) hashes.set(p, md5(fs.readFileSync(p))); return hashes.get(p); };
  const sameBytes = (f, except) => (bySize.get(Number(f.size)) || []).find((p) => p !== except && f.md5Checksum && hashOf(p) === f.md5Checksum);
  let copied = 0, unchanged = 0, skipped = 0, already = 0;
  // Every file in the folder now -> where its bytes are below media/ (its own copy, or an identical file that was
  // already there) and when it was uploaded to Drive. Written to media/.drive.json for the build and the sync.
  const inFolder = {};
  const note = (f, rel) => { inFolder[f.name] = { path: rel, ...(f.createdTime ? { uploaded: f.createdTime } : {}) }; };
  for (const f of files) {
    if (!COPYABLE.test(f.mimeType || '')) { console.log(`  skipped "${f.name}" (${f.mimeType}): not an image, video, audio or PDF file`); skipped++; continue; }
    const name = mediaName(f.name);
    if (!name || !/\.[A-Za-z0-9]+$/.test(name)) { console.warn(`::warning::skipped "${f.name}": the name needs a file extension such as .jpg`); skipped++; continue; }
    if (byName.has(name.toLowerCase())) { console.warn(`::warning::skipped "${f.name}": "${byName.get(name.toLowerCase())}" already gives the name ${name}`); skipped++; continue; }
    byName.set(name.toLowerCase(), f.name);
    const target = path.join(dir, name);
    if (fs.existsSync(target) && fs.statSync(target).size === Number(f.size) && f.md5Checksum && hashOf(target) === f.md5Checksum) { unchanged++; note(f, `${MEDIA_DIR}/${name}`); continue; }
    const dup = sameBytes(f, target);
    if (dup) { const rel = path.relative(path.join(repo, 'media'), dup).split(path.sep).join('/'); console.log(`  "${f.name}" is already in media/ as ${rel}; not copied again`); note(f, rel); already++; continue; }
    const r = await fetch(`${API}/files/${encodeURIComponent(f.id)}?alt=media&supportsAllDrives=true`, { headers: { authorization: `Bearer ${token}` } });
    if (!r.ok) throw new Error(`Drive download of "${f.name}" failed (${r.status})`);
    const buf = Buffer.from(await r.arrayBuffer());
    if (!f.md5Checksum || md5(buf) !== f.md5Checksum) throw new Error(`"${f.name}": the downloaded bytes do not match Drive's checksum; nothing written`);
    fs.writeFileSync(target, buf);
    note(f, `${MEDIA_DIR}/${name}`);
    copied++;
    console.log(`  copied media/${MEDIA_DIR}/${name} (${buf.length} bytes, md5 ${f.md5Checksum})`);
  }
  // Upload times of the files in the folder now (for the labels of the GIF stills), only when the listing answered.
  if (files.length) {
    const file = path.join(repo, 'media', '.drive.json');
    const text = JSON.stringify(Object.fromEntries(Object.entries(inFolder).sort(([a], [b]) => a.localeCompare(b))), null, 2) + '\n';
    if (!fs.existsSync(file) || fs.readFileSync(file, 'utf8') !== text) fs.writeFileSync(file, text);
  }
  console.log(`Drive media: ${copied} copied, ${unchanged} unchanged, ${already} already in media/, ${skipped} skipped (${files.length} in the folder)`);
  return { copied, unchanged, already, skipped };
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  syncDriveMedia(path.resolve(process.argv[2] || '.')).catch((e) => { console.error(`::error::${e.message}`); process.exit(1); });
}
