// Keep Google Drive notifying the website about new media. Run daily by the "Renew Drive notifications" workflow.
//
// Drive notifications are a subscription ("channel") that expires (at most 7 days for changes) and that Google never
// extends, so this subscribes again every day and then stops the previous channel; there are always days of slack.
// The channel watches the changes the media service account can see; only the "Media Library" folder is shared with it.
// Google sends each notification to https://aethelra.com/api/drive/ with the token below, and that receiver starts
// the sync.
//
//   GDRIVE_SA_KEY         the service account's JSON key (as for drive-media.mjs)
//   DRIVE_CHANNEL_TOKEN   a random token, also set in the website's Vercel settings; notifications must carry it
//   DRIVE_WEBHOOK_URL     default https://aethelra.com/api/drive/
//   node .github/scripts/drive-watch.mjs [repo dir]
//
// The current channel's id, resource id and expiry (none of them secret) are kept in .github/drive-channel.json so the
// next run can stop it.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { accessToken } from './drive-media.mjs';

const API = process.env.GDRIVE_API || 'https://www.googleapis.com/drive/v3';
const repo = path.resolve(process.argv[2] || '.');
const STATE = path.join(repo, '.github', 'drive-channel.json');
const ADDRESS = process.env.DRIVE_WEBHOOK_URL || 'https://aethelra.com/api/drive/';
const LIFETIME_MS = 7 * 24 * 3600 * 1000;   // the most Google allows for a changes channel

async function api(token, method, url, body) {
  const r = await fetch(url, { method, headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
  const text = await r.text();
  if (!r.ok) throw new Error(`Drive ${method} ${url.replace(API, '')} failed (${r.status}): ${text.slice(0, 300)}`);
  return text ? JSON.parse(text) : {};
}

async function main() {
  const rawKey = process.env.GDRIVE_SA_KEY, channelToken = process.env.DRIVE_CHANNEL_TOKEN;
  if (!rawKey || !channelToken) { console.log('::warning::GDRIVE_SA_KEY or DRIVE_CHANNEL_TOKEN is not set; Drive notifications were not renewed.'); return; }
  const token = await accessToken(JSON.parse(rawKey));
  const old = fs.existsSync(STATE) ? JSON.parse(fs.readFileSync(STATE, 'utf8')) : null;

  // 1. Subscribe again (a new channel id each time, as Google requires).
  const { startPageToken } = await api(token, 'GET', `${API}/changes/startPageToken?supportsAllDrives=true`);
  const q = new URLSearchParams({ pageToken: startPageToken, supportsAllDrives: 'true', includeItemsFromAllDrives: 'true' });
  const ch = await api(token, 'POST', `${API}/changes/watch?${q}`, { id: crypto.randomUUID(), type: 'web_hook', address: ADDRESS, token: channelToken, expiration: String(Date.now() + LIFETIME_MS) });
  const expires = new Date(Number(ch.expiration)).toISOString();
  console.log(`Drive notifications: new channel ${ch.id} until ${expires} -> ${ADDRESS}`);

  // 2. Only then stop the previous channel (an overlap is fine: duplicate notifications are harmless).
  if (old?.id && old?.resourceId && old.id !== ch.id) {
    try { await api(token, 'POST', `${API}/channels/stop`, { id: old.id, resourceId: old.resourceId }); console.log(`  stopped the previous channel ${old.id}`); }
    catch (e) { console.log(`  the previous channel ${old.id} was already gone (${e.message.slice(0, 80)})`); }
  }
  fs.writeFileSync(STATE, JSON.stringify({ id: ch.id, resourceId: ch.resourceId, expiration: expires, address: ADDRESS }, null, 2) + '\n');
}
main().catch((e) => { console.error(`::error::${e.message}`); process.exit(1); });
