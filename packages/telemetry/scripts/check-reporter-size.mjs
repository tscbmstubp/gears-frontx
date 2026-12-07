// Size check for the reporter entry: minifies the module build with esbuild, gzips it and fails
// when the result is above LIMIT.
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { gzipSync } from 'node:zlib';
import { transformSync } from 'esbuild';

// The first measured size (663 bytes), rounded up to a multiple of 100 bytes. The DESIGN's 2 kB is the target.
export const LIMIT = 700;

export function measureGzipMinified(path) {
  const { code } = transformSync(readFileSync(path, 'utf8'), { minify: true, format: 'esm' });
  return gzipSync(code).length;
}

export function checkSize(path, limit) {
  const size = measureGzipMinified(path);
  return { size, limit, ok: size <= limit };
}

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const { size, limit, ok } = checkSize(join(root, 'dist/reporter.js'), LIMIT);
  console.log(`check-reporter-size: dist/reporter.js is ${size} bytes minified and gzipped; limit ${limit}.`);
  if (!ok) {
    console.error('check-reporter-size: the reporter is above its limit.');
    process.exit(1);
  }
}
