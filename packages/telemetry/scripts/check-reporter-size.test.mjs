import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { checkSize, measureGzipMinified } from './check-reporter-size.mjs';

const dir = mkdtempSync(join(tmpdir(), 'reporter-size-'));
const file = join(dir, 'sample.js');
writeFileSync(file, Array.from({ length: 200 }, (_, i) => `export const v${i} = ${i * 7919};`).join('\n'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

describe('check-reporter-size', () => {
  it('fails for a file over the limit', () => {
    const size = measureGzipMinified(file);
    expect(checkSize(file, size - 1).ok).toBe(false);
  });
  it('passes for a file at the limit', () => {
    const size = measureGzipMinified(file);
    expect(checkSize(file, size)).toEqual({ size, limit: size, ok: true });
  });
});
