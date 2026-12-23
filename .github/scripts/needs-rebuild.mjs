// Decide whether a sync commit needs a website rebuild. Reads the changed paths (one per line) on stdin, prints
// "true" or "false". A changed post always does. A changed media file does only if a post uses it, so a file
// dropped into the Drive folder ahead of its post is committed without a rebuild; the post's publish rebuilds.
//   git diff --cached --name-only | node .github/scripts/needs-rebuild.mjs [repo dir]
import fs from 'node:fs';
import path from 'node:path';

const repo = path.resolve(process.argv[2] || '.');
const changed = fs.readFileSync(0, 'utf8').split('\n').map((l) => l.trim()).filter(Boolean);
const postsDir = path.join(repo, 'posts');
const posts = fs.existsSync(postsDir) ? fs.readdirSync(postsDir).filter((f) => f.endsWith('.md')).map((f) => fs.readFileSync(path.join(postsDir, f), 'utf8')) : [];
const used = (rel) => posts.some((text) => text.includes(rel));
const why = changed.find((f) => f.startsWith('posts/')) || changed.find((f) => f.startsWith('media/') && used(f.slice('media/'.length)));
console.error(why ? `rebuild: ${why}` : `no rebuild: ${changed.length ? 'only media no post uses yet' : 'nothing changed'}`);
console.log(why ? 'true' : 'false');
