// Makes the package for the Chrome Web Store: store/eso-save-chrome-<version>.zip, the Chrome build with manifest.json at the
// top of the zip. One thing differs from dist/chrome: no "nativeMessaging" permission (that is the iPad app's scanner; Chrome
// has no such app, and background.js answers "no app" without it). The zip of the version before is taken away.
import { readFileSync, writeFileSync, mkdirSync, rmSync, cpSync, existsSync, readdirSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
execFileSync('node', [join(root, 'scripts', 'build.mjs')], { stdio: 'inherit' });
const from = join(root, 'dist', 'chrome'), out = join(root, 'dist', 'store');
if (existsSync(out)) rmSync(out, { recursive: true });
cpSync(from, out, { recursive: true });
const manifest = JSON.parse(readFileSync(join(out, 'manifest.json'), 'utf8'));
manifest.permissions = (manifest.permissions || []).filter(p => p !== 'nativeMessaging');
writeFileSync(join(out, 'manifest.json'), JSON.stringify(manifest, null, 2));
const dir = join(root, 'store');
mkdirSync(dir, { recursive: true });
for (const f of readdirSync(dir)) if (/^eso-save-chrome-.*\.zip$/.test(f)) rmSync(join(dir, f));
const zip = join(dir, `eso-save-chrome-${manifest.version}.zip`);
execFileSync('zip', ['-r', '-q', '-X', zip, '.'], { cwd: out });
console.log('store package', zip, 'permissions', manifest.permissions.join(', '));
