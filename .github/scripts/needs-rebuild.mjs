// Decide whether a sync commit needs a website rebuild. Reads the changed paths (one per line) on stdin, prints
// "true" or "false". A changed post, category, tag or schedule (scheduled-posts.json: a post's day came) always does. A changed media file does only if a post uses it, so a file
// dropped into the Drive folder ahead of its post is committed without a rebuild; the post's publish rebuilds.
//   git diff --cached --name-only | node .github/scripts/needs-rebuild.mjs [repo dir]
import fs from 'node:fs';
import path from 'node:path';

const repo = path.resolve(process.argv[2] || '.');
const changed = fs.readFileSync(0, 'utf8').split('\n').map((l) => l.trim()).filter(Boolean);
const postsDir = path.join(repo, 'posts');
const textsIn = (dir) => (fs.existsSync(dir) ? fs.readdirSync(dir).filter((f) => f.endsWith('.md')).map((f) => fs.readFileSync(path.join(dir, f), 'utf8')) : []);
// a media file is in use when a post, a category or a tag names it (a category's or tag's hero)
const posts = [postsDir, path.join(repo, 'categories'), path.join(repo, 'tags')].flatMap(textsIn);
const used = (rel) => posts.some((text) => text.includes(rel));
// A GIF in the Drive folder also rebuilds: the site's /stills/gif/ page lists each one with its still.
const why = changed.find((f) => /^(posts|categories|tags|pages)\//.test(f) || f === 'scheduled-posts.json' || /^media\/(files\/[^/]+\.gif|\.drive\.json)$/i.test(f)) || changed.find((f) => f.startsWith('media/') && used(f.slice('media/'.length)));
console.error(why ? `rebuild: ${why}` : `no rebuild: ${changed.length ? 'only media no post uses yet' : 'nothing changed'}`);
console.log(why ? 'true' : 'false');
