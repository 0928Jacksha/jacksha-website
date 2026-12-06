import { copyFile, lstat, mkdir, readFile, rm } from 'node:fs/promises';
import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = new URL('../', import.meta.url);
const output = new URL('dist/', root);
const manifest = await readFile(new URL('public-files.txt', import.meta.url), 'utf8');
const files = manifest.trim().split(/\r?\n/);

if (files.length !== new Set(files).size) {
  throw new Error('The public file list contains duplicate paths');
}

for (const path of files) {
  if (!path.split('/').every((segment) => /^[A-Za-z0-9][A-Za-z0-9_.-]*$/.test(segment))) {
    throw new Error(`Invalid public path: ${path}`);
  }
  if (!(await lstat(new URL(path, root))).isFile()) {
    throw new Error(`Expected a regular public file: ${path}`);
  }
}

await rm(output, { recursive: true, force: true });
for (const path of files) {
  const destination = fileURLToPath(new URL(path, output));
  await mkdir(dirname(destination), { recursive: true });
  await copyFile(new URL(path, root), destination);
}
console.log(`Built ${files.length} public files in dist`);
