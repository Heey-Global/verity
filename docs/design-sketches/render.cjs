// Render SVG sheets to PNG with sharp (librsvg): gradients, blur filters and opacity work,
// unlike ImageMagick's internal MSVG renderer. Usage: node render.cjs a.svg b.svg …
const sharp = require('sharp');
const path = require('path');
(async () => {
  for (const file of process.argv.slice(2)) {
    const out = file.replace(/\.svg$/, '.png');
    await sharp(file, { density: 96 }).png().toFile(out);
    console.log(path.basename(out));
  }
})().catch((e) => { console.error(e.message); process.exit(1); });
