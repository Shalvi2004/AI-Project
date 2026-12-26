import { mkdir, readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import sharp from "sharp";

const webRoot = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "..",
);
const iconDirectory = path.join(webRoot, "public", "icons");
const sourceSvg = await readFile(path.join(webRoot, "public", "pwa-icon.svg"));

await mkdir(iconDirectory, { recursive: true });

const standardIcons = [
  { filename: "icon-192.png", size: 192 },
  { filename: "pwa-192.png", size: 192 },
  { filename: "pwa-512.png", size: 512 },
  { filename: "apple-touch-icon.png", size: 180 },
  { filename: "favicon.png", size: 32 },
];

await Promise.all(
  standardIcons.map(({ filename, size }) =>
    sharp(sourceSvg)
      .resize(size, size)
      .png()
      .toFile(path.join(iconDirectory, filename)),
  ),
);

const maskableSize = 512;
const safeLogoSize = Math.floor(maskableSize * 0.8);
const safeLogo = await sharp(sourceSvg)
  .resize(safeLogoSize, safeLogoSize)
  .png()
  .toBuffer();

await sharp({
  create: {
    width: maskableSize,
    height: maskableSize,
    channels: 4,
    background: "#0b1220",
  },
})
  .composite([
    {
      input: safeLogo,
      left: Math.floor((maskableSize - safeLogoSize) / 2),
      top: Math.floor((maskableSize - safeLogoSize) / 2),
    },
  ])
  .png()
  .toFile(path.join(iconDirectory, "pwa-maskable-512.png"));
