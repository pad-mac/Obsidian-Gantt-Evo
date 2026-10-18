import { execFileSync } from 'node:child_process';
import { readFileSync, statSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { resolve, dirname } from 'node:path';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const manifest = JSON.parse(readFileSync(resolve(root, 'manifest.json'), 'utf8'));
const pkg = JSON.parse(readFileSync(resolve(root, 'package.json'), 'utf8'));
if (manifest.id !== 'smart-gantt') throw new Error('Unexpected plugin ID');
if (manifest.version !== pkg.version) throw new Error('Manifest/package version mismatch');
if (!manifest.minAppVersion || !manifest.name) throw new Error('Missing manifest fields');
for (const filename of ['main.js', 'styles.css']) {
  if (statSync(resolve(root, filename)).size === 0) throw new Error(`${filename} is empty`);
}
execFileSync(process.execPath, ['--check', resolve(root, 'main.js')], { stdio: 'inherit' });
console.log(`OK: ${manifest.name} ${manifest.version}; main.js syntax, manifest, and source files checked.`);
