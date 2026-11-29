// From the repository root: node scripts/render-design-sketches.mjs .cache/design-sketches/*.svg
import { createRequire } from 'node:module';
import { basename } from 'node:path';
import { argv, stdout } from 'node:process';
import { URL } from 'node:url';

const serverRequire = createRequire(new URL('../packages/server/package.json', import.meta.url));
/** @type {unknown} */
const sharpModule = serverRequire('sharp');
const sharp =
  /** @type {(file: string, options: { density: number }) => { png(): { toFile(path: string): Promise<unknown> } }} */ (
    sharpModule
  );

for (const file of argv.slice(2)) {
  const out = file.replace(/\.svg$/, '.png');
  await sharp(file, { density: 96 }).png().toFile(out);
  stdout.write(`${basename(out)}\n`);
}
