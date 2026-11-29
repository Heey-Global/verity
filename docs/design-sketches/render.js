// Render SVG sheets to PNG with sharp (librsvg): gradients, blur filters and opacity work,
// unlike ImageMagick's internal MSVG renderer. Usage: node render.js a.svg b.svg …
/* global console */
import { createRequire } from 'node:module';
import { basename } from 'node:path';
import process from 'node:process';

// require() rather than import: it honours NODE_PATH, which the README uses to find
// the repository's sharp when rendering into a directory outside the repository.
const sharp = createRequire(import.meta.url)('sharp');

try {
  for (const file of process.argv.slice(2)) {
    if (!/\.svg$/i.test(file)) throw new Error(`not an SVG file: ${file}`);
    const out = file.replace(/\.svg$/i, '.png');
    await sharp(file, { density: 96 }).png().toFile(out);
    console.log(basename(out));
  }
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error));
  process.exit(1);
}
