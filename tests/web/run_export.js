// Headless test of the live panel and video export. Usage:
//   node tests/web/run_export.js http://localhost:8123/ clip.webm squat 3 OUT_DIR [15] [viewport_width]
// Saves panel screenshots at a few times plus the exported video into OUT_DIR.
const { chromium } = require('playwright');
const fs = require('fs');
(async () => {
  const [url, video, lift, reps, outDir, detail, width] = process.argv.slice(2);
  const browser = await chromium.launch({ args: ['--enable-unsafe-swiftshader', '--use-gl=swiftshader', '--autoplay-policy=no-user-gesture-required'] });
  const page = await browser.newPage({ viewport: { width: +width || 420, height: 900 }, deviceScaleFactor: 1 });
  const logs = [];
  page.on('console', m => { if (m.type() === 'error') logs.push(`[error] ${m.text()}`); });
  page.on('pageerror', e => logs.push(`[pageerror] ${e.message}`));
  await page.goto(url);
  await page.setInputFiles('#file', video);
  await page.selectOption('#lift', lift);
  if (reps) { await page.click('.more summary'); await page.fill('#reps', reps); }
  if (detail) await page.selectOption('#detail', detail);
  await page.click('#go');
  // accept the plate check on the first frame
  await page.evaluate(() => setInterval(() => { if (!document.getElementById('confirm').hidden) document.getElementById('confirmYes').click(); }, 500));
  await page.waitForFunction(() => window.__lastResult || !document.getElementById('error').hidden, null, { timeout: 15 * 60 * 1000, polling: 1000 });
  const err = await page.$eval('#error', e => e.hidden ? null : e.textContent);
  if (err) { console.log('ERROR:', err, logs.join('\n')); process.exit(1); }
  for (const t of [3.0, 11.2, 14.5]) {
    await page.evaluate(t => { document.getElementById('video').currentTime = t; }, t);
    await page.waitForTimeout(1200);
    const stage = await page.$('.stage');
    await stage.screenshot({ path: `${outDir}/stage_${t}.png` });
  }
  const t0 = Date.now();
  await page.click('#export');
  await page.waitForFunction(() => window.__lastExport || !document.getElementById('error').hidden, null, { timeout: 5 * 60 * 1000, polling: 500 });
  const err2 = await page.$eval('#error', e => e.hidden ? null : e.textContent);
  if (err2) { console.log('EXPORT ERROR:', err2, logs.join('\n')); process.exit(1); }
  const info = await page.evaluate(() => window.__lastExport);
  console.log('export', JSON.stringify(info), 'seconds', ((Date.now() - t0) / 1000).toFixed(0));
  const b64 = await page.evaluate(async () => {
    const a = document.querySelector('#exportOut a'); const blob = await (await fetch(a.href)).blob();
    const buf = new Uint8Array(await blob.arrayBuffer()); let s = ''; for (let i = 0; i < buf.length; i += 0x8000) s += String.fromCharCode(...buf.subarray(i, i + 0x8000)); return btoa(s);
  });
  fs.writeFileSync(`${outDir}/export.${info.name.split('.').pop()}`, Buffer.from(b64, 'base64'));
  await page.screenshot({ path: `${outDir}/page.png`, fullPage: true });
  console.log('console errors:', logs.slice(0, 10).join('\n') || 'none');
  await browser.close();
})();
