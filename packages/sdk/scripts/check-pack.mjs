// Verifies what `npm publish` would upload: the built files and docs, and nothing else (no sources, tests, secrets).
import { execSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const cwd = fileURLToPath(new URL('..', import.meta.url));
const [pack] = JSON.parse(execSync('npm pack --dry-run --json', { cwd }).toString());
const files = pack.files.map((f) => f.path.split('\\').join('/'));
console.log(`${pack.name}@${pack.version}: ${files.length} files, ${pack.size} bytes packed`);
for (const f of files) console.log(`  ${f}`);

const required = [
  'dist/index.js',
  'dist/index.cjs',
  'dist/index.d.ts',
  'dist/index.d.cts',
  'README.md',
  'LICENSE',
  'CHANGELOG.md',
  'package.json',
];
const sourceMaps = ['dist/index.js.map', 'dist/index.cjs.map'];
const missing = required.filter((f) => !files.includes(f));
const unexpected = files.filter((f) => !required.includes(f) && !sourceMaps.includes(f));
if (missing.length || unexpected.length) {
  console.error('Package contents are wrong:', { missing, unexpected });
  process.exit(1);
}
