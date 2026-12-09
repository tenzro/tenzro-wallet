// Packs the host: dist/ holds server.mjs (everything it needs bundled), the
// static export under public/, and how Furcate starts it. No install step.
import { cp, mkdir, rm, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

const web = fileURLToPath(new URL('..', import.meta.url));
const dist = `${web}dist`;
await rm(dist, { recursive: true, force: true });
await mkdir(dist, { recursive: true });
await build({
  entryPoints: [`${web}server/server.ts`],
  outfile: `${dist}/server.mjs`,
  bundle: true,
  platform: 'node',
  format: 'esm',
  target: 'node20',
  banner: { js: "import { createRequire } from 'node:module'; const require = createRequire(import.meta.url);" },
  legalComments: 'none',
});
await cp(`${web}out`, `${dist}/public`, { recursive: true });
// Furcate starts `node` for a Node project: one with nothing to install.
const host = { name: 'tenzro-wallet-host', version: '1.0.0' };
await writeFile(`${dist}/package.json`, `${JSON.stringify({ ...host, private: true, type: 'module' }, null, 2)}\n`);
await writeFile(`${dist}/package-lock.json`, `${JSON.stringify({ ...host, lockfileVersion: 3, requires: true, packages: { '': host } }, null, 2)}\n`);
await writeFile(`${dist}/furcate-deploy.json`, `${JSON.stringify({ start: ['node', 'server.mjs'] }, null, 2)}\n`);
console.log('host packed in apps/web/dist');
