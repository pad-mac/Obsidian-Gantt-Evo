import { cpSync, mkdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { resolve, dirname } from 'node:path';
import { execFileSync } from 'node:child_process';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
execFileSync(process.execPath, [resolve(root, 'scripts/check.mjs')], { stdio: 'inherit' });
const dist = resolve(root, 'dist');
mkdirSync(dist, { recursive: true });
for (const filename of ['main.js', 'manifest.json', 'styles.css']) {
  cpSync(resolve(root, filename), resolve(dist, filename));
}
console.log('Prepared dist/ for installation into .obsidian/plugins/smart-gantt/.');
