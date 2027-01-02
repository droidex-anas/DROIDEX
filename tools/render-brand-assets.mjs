// Renders the committed brand SVG sources (assets/brand/*.svg) into the raster
// assets the app and installer need:
//   electron/assets/icon.png           1024 master (non-darwin window icon)
//   electron/assets/icon-dark.png      1024 dark runtime icon
//   electron/assets/icon.icns          macOS icon (via iconutil, darwin only)
//   electron/assets/icon.ico           Windows icon
//   electron/assets/menuBarTemplate.png and @2x  macOS menu bar item
//   assets/brand/dmg-background.png    DMG window background @1x
//   assets/brand/dmg-background@2x.png DMG window background @2x
//
// Rendering is deterministic: Playwright screenshots the vector source at each
// exact pixel size (no resampling), so small sizes stay crisp. Run after
// editing a brand SVG:  node tools/render-brand-assets.mjs

import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from '@playwright/test';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const brandDir = path.join(repoRoot, 'assets', 'brand');
const electronAssets = path.join(repoRoot, 'electron', 'assets');

async function renderSvg(browser, svgPath, size, outPath) {
  const svg = readFileSync(svgPath, 'utf8');
  const page = await browser.newPage({
    viewport: { width: size.width, height: size.height },
    deviceScaleFactor: 1,
  });
  try {
    await page.setContent(
      `<!doctype html><html><head>
         <style>
           html,body{margin:0;padding:0}svg{display:block;width:100vw;height:100vh}
         </style>
       </head><body>${svg}</body></html>`,
    );
    const png = await page.screenshot({ path: outPath, omitBackground: true });
    if (outPath)
      console.log(`rendered ${path.relative(repoRoot, outPath)} (${size.width}x${size.height})`);
    return png;
  } finally {
    await page.close();
  }
}

/** An ICO file holding each square PNG as it is, which Windows reads since Vista. */
function encodeIco(frames) {
  const header = Buffer.alloc(6 + 16 * frames.length);
  header.writeUInt16LE(1, 2); // an icon, not a cursor
  header.writeUInt16LE(frames.length, 4);
  let offset = header.length;
  for (const [index, { size, png }] of frames.entries()) {
    const entry = 6 + 16 * index;
    header.writeUInt8(size % 256, entry); // 0 stands for 256
    header.writeUInt8(size % 256, entry + 1);
    header.writeUInt16LE(1, entry + 4); // colour planes
    header.writeUInt16LE(32, entry + 6); // bits per pixel
    header.writeUInt32LE(png.length, entry + 8);
    header.writeUInt32LE(offset, entry + 12);
    offset += png.length;
  }
  return Buffer.concat([header, ...frames.map(({ png }) => png)]);
}

const ICONSET_SIZES = [
  ['icon_16x16.png', 16],
  ['icon_16x16@2x.png', 32],
  ['icon_32x32.png', 32],
  ['icon_32x32@2x.png', 64],
  ['icon_128x128.png', 128],
  ['icon_128x128@2x.png', 256],
  ['icon_256x256.png', 256],
  ['icon_256x256@2x.png', 512],
  ['icon_512x512.png', 512],
  ['icon_512x512@2x.png', 1024],
];
const ICO_SIZES = [16, 32, 48, 64, 128, 256];

async function main() {
  const browser = await chromium.launch();
  try {
    const iconSvg = path.join(brandDir, 'icon.svg');
    const darkIconSvg = path.join(brandDir, 'icon-dark.svg');
    const dmgSvg = path.join(brandDir, 'dmg-background.svg');

    // macOS iconset -> iconutil -> icon.icns (darwin only; other platforms keep
    // the committed .icns).
    const iconsetDir = path.join(electronAssets, 'icon.iconset');
    rmSync(iconsetDir, { recursive: true, force: true });
    mkdirSync(iconsetDir, { recursive: true });
    for (const [name, size] of ICONSET_SIZES) {
      await renderSvg(browser, iconSvg, { width: size, height: size }, path.join(iconsetDir, name));
    }
    if (process.platform === 'darwin') {
      execFileSync(
        'iconutil',
        ['-c', 'icns', iconsetDir, '-o', path.join(electronAssets, 'icon.icns')],
        {
          stdio: 'inherit',
        },
      );
      console.log('rendered electron/assets/icon.icns');
      rmSync(iconsetDir, { recursive: true, force: true });
    } else {
      console.log('not darwin: iconset kept at electron/assets/icon.iconset, iconutil skipped');
    }

    const icoFrames = [];
    for (const size of ICO_SIZES)
      icoFrames.push({ size, png: await renderSvg(browser, iconSvg, { width: size, height: size }) });
    writeFileSync(path.join(electronAssets, 'icon.ico'), encodeIco(icoFrames));
    console.log('rendered electron/assets/icon.ico');

    // 1024 master PNG (window icon on non-darwin platforms).
    await renderSvg(
      browser,
      iconSvg,
      { width: 1024, height: 1024 },
      path.join(electronAssets, 'icon.png'),
    );
    await renderSvg(
      browser,
      darkIconSvg,
      { width: 1024, height: 1024 },
      path.join(electronAssets, 'icon-dark.png'),
    );

    // The macOS menu bar item. Electron reads the "Template" name as a template
    // image and picks up the @2x beside it.
    const menuBarSvg = path.join(brandDir, 'menu-bar.svg');
    for (const [name, size] of [
      ['menuBarTemplate.png', 18],
      ['menuBarTemplate@2x.png', 36],
    ]) {
      await renderSvg(
        browser,
        menuBarSvg,
        { width: size, height: size },
        path.join(electronAssets, name),
      );
    }

    // DMG window background, 1x + 2x (electron-builder picks the @2x up when it
    // sits next to the 1x file). Must match dmg.window in
    // electron-builder.config.cjs.
    await renderSvg(
      browser,
      dmgSvg,
      { width: 760, height: 330 },
      path.join(brandDir, 'dmg-background.png'),
    );
    await renderSvg(
      browser,
      dmgSvg,
      { width: 1520, height: 660 },
      path.join(brandDir, 'dmg-background@2x.png'),
    );
  } finally {
    await browser.close();
  }
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
