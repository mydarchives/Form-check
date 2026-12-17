// Headless browser test of the web app (docs/). Usage:
//   (cd docs && python3 -m http.server 8123) &
//   node tests/web/run.js http://localhost:8123/ clip.webm squat 3 out.png [15]
// Prints tracking/scene/set summary and per-rep numbers; compare with the Python CLI.
const { chromium } = require('playwright');
(async () => {
  const [url, video, lift, reps, shot, detail] = process.argv.slice(2);
  const browser = await chromium.launch({ args: ['--enable-unsafe-swiftshader', '--use-gl=swiftshader'] });
  const page = await browser.newPage({ viewport: { width: 420, height: 900 }, deviceScaleFactor: 1 });
  const logs = [];
  page.on('console', m => { if (['error', 'warning'].includes(m.type())) logs.push(`[${m.type()}] ${m.text()}`); });
  page.on('pageerror', e => logs.push(`[pageerror] ${e.message}`));
  await page.goto(url);
  await page.setInputFiles('#file', video);
  await page.selectOption('#lift', lift);
  if (reps) { await page.click('.more summary'); await page.fill('#reps', reps); }
  if (detail) await page.selectOption('#detail', detail);
  const t0 = Date.now();
  await page.click('#go');
  // accept the plate check on the first frame
  await page.evaluate(() => setInterval(() => { if (!document.getElementById('confirm').hidden) document.getElementById('confirmYes').click(); }, 500));
  let last = '';
  const timer = setInterval(async () => { try { const t = await page.textContent('#ptext'); if (t !== last) { last = t; } } catch {} }, 2000);
  try {
    await page.waitForFunction(() => window.__lastResult || !document.getElementById('error').hidden, null, { timeout: 15 * 60 * 1000, polling: 1000 });
  } finally { clearInterval(timer); }
  const err = await page.$eval('#error', e => e.hidden ? null : e.textContent);
  if (err) { console.log('ERROR:', err); console.log(logs.join('\n')); await browser.close(); process.exit(1); }
  const r = await page.evaluate(() => {
    const r = window.__lastResult; const { _overlay, ...d } = r;
    return JSON.parse(JSON.stringify(d, (k, v) => (typeof v === 'number' && !Number.isFinite(v) ? null : v)));
  });
  console.log('seconds:', ((Date.now() - t0) / 1000).toFixed(0));
  console.log(JSON.stringify({ tracking: r.tracking, scene: r.scene, set: r.set, warnings: r.warnings }, null, 1));
  for (const x of r.reps) console.log(x.start, x.turn, x.end, 'rom', x.rom_m?.toFixed(3), 'mcv', x.mean_con_vel?.toFixed(3), 'drift', x.drift_range_m?.toFixed(3), 'score', x.score, x.checks.map(c => c.key + ':' + c.status).join(' '));
  // seek into rep 2 for the screenshot
  await page.evaluate(() => { const v = document.getElementById('video'); v.currentTime = 11.2; });
  await page.waitForTimeout(1500);
  await page.screenshot({ path: shot, fullPage: true });
  console.log('console:', logs.slice(0, 15).join('\n'));
  await browser.close();
})();
