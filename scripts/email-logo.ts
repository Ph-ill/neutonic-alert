// Run from the repository root with npx tsx scripts/email-logo.ts
import { chromium } from 'playwright';
import { eye, eyeDefs } from '../src/ui/eye.js';

const browser = await chromium.launch();
try {
  const page = await browser.newPage({ viewport: { width: 96, height: 96 }, deviceScaleFactor: 2 });
  await page.setContent(`<style>
    body { margin: 6px; }
    .eye-defs { position: absolute; }
    .eye { display: block; width: 84px; color: #0fb0c3; filter: drop-shadow(0 3px 2px #67283466); }
    .squint { display: none; }
  </style>${eyeDefs}${eye}`);
  await page.screenshot({ path: 'src/ui/assets/email-logo.png', omitBackground: true });
} finally {
  await browser.close();
}
