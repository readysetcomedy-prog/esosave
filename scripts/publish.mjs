// Puts a version where the website's Extensions page installs it from (the owner, 2026-12-15: the billers get ESO Save from the
// website, not from this repo and not from a store).
//
//   node scripts/publish.mjs            builds, and writes store/chrome/ (the files as they go into a biller's folder) and
//                                       store/release.json (the version and the list of files). Commit and push that.
//   node scripts/publish.mjs --sql "what changed, in a line"
//                                       prints the SQL that points the website's `extensions` row at the commit just pushed.
//
// store/chrome is the Chrome build with one difference: no "nativeMessaging" permission (the iPad app's scanner; Chrome has no
// such app, and background.js answers "no app" without it). The website fetches each file from this repo at that exact commit
// (raw.githubusercontent.com/<repo>/<commit>/store/chrome/...), so a publish is never a mix of two versions, and writes
// manifest.json last, so ESO Save does not see the new version until every file of it is in the folder.
import { readFileSync, writeFileSync, rmSync, cpSync, existsSync, readdirSync, statSync } from 'node:fs';
import { join, dirname, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const out = join(root, 'store', 'chrome'), REPO = 'readysetcomedy-prog/esosave';
const walk = (dir) => readdirSync(dir).flatMap(f => { const p = join(dir, f); return statSync(p).isDirectory() ? walk(p) : [relative(out, p).split('\\').join('/')]; });

if (process.argv[2] === '--sql') {
  const rel = JSON.parse(readFileSync(join(root, 'store', 'release.json'), 'utf8'));
  const sha = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: root }).toString().trim();
  const dirty = execFileSync('git', ['status', '--porcelain', 'store'], { cwd: root }).toString().trim();
  if (dirty) throw new Error('store/ has changes that are not committed: commit and push first, the website fetches the files from the commit');
  const q = (t) => `'${String(t).replace(/'/g, "''")}'`;
  console.log(`update public.extensions set version = ${q(rel.version)}, base_url = ${q(`https://raw.githubusercontent.com/${REPO}/${sha}/store/chrome/`)}, files = ${q(JSON.stringify(rel.files))}::jsonb, notes = ${q(process.argv[3] || '')}, updated_at = now() where key = 'eso-save';`);
} else {
  execFileSync('node', [join(root, 'scripts', 'build.mjs')], { stdio: 'inherit' });
  if (existsSync(out)) rmSync(out, { recursive: true });
  cpSync(join(root, 'dist', 'chrome'), out, { recursive: true });
  const manifest = JSON.parse(readFileSync(join(out, 'manifest.json'), 'utf8'));
  manifest.permissions = (manifest.permissions || []).filter(p => p !== 'nativeMessaging');
  writeFileSync(join(out, 'manifest.json'), JSON.stringify(manifest, null, 2));
  const files = walk(out).filter(f => f !== 'manifest.json').sort().concat(['manifest.json']); // the manifest last
  writeFileSync(join(root, 'store', 'release.json'), JSON.stringify({ key: 'eso-save', version: manifest.version, files }, null, 2) + '\n');
  console.log(`store/chrome is ${manifest.version}: ${files.length} files. Commit and push, then: node scripts/publish.mjs --sql "what changed"`);
}
