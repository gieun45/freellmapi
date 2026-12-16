// Frame renderer: drives engine/index.html in headless Chromium and streams JPEG frames to stdout
// or writes stills.  usage:
//   node render.js <baseUrl> <tlUrl> frames <scale> <startFrame> <endFrame>   > raw mjpeg on stdout
//   node render.js <baseUrl> <tlUrl> stills <scale> <outDir> <t1> <t2> ...
const { chromium } = require(process.env.PLAYWRIGHT_MODULE || 'playwright');
const fs = require('fs');
(async () => {
  const [base, tl, mode, scaleS, ...rest] = process.argv.slice(2);
  const scale = Number(scaleS || 1);
  // CPU WebGL (SwiftShader) works everywhere; BLOCKREEL_GPU=1 lets Chromium use the real GPU when it can (much faster).
  const args = process.env.BLOCKREEL_GPU === '1'
    ? ['--enable-gpu', '--ignore-gpu-blocklist', '--use-angle=default', '--no-sandbox']
    : ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist', '--no-sandbox'];
  const launch = { args };
  if (process.env.CHROMIUM_PATH) launch.executablePath = process.env.CHROMIUM_PATH;
  const b = await chromium.launch(launch);
  const tlj = await (await fetch(tl)).json();
  const W = Math.round(tlj.width * scale), H = Math.round(tlj.height * scale);
  const p = await b.newPage({ viewport: { width: W, height: H }, deviceScaleFactor: 1 });
  p.on('console', m => { if (m.type() === 'error') process.stderr.write('PAGE: ' + m.text() + '\n'); });
  let ready = false;
  p.on('pageerror', e => { process.stderr.write('PAGEERR: ' + e.message + '\n'); if (!ready) { b.close().finally(() => process.exit(2)); } });
  await p.goto(`${base}/engine/index.html?tl=${encodeURIComponent(tl)}&scale=${scale}`);
  await p.waitForFunction('window.READY === true', null, { timeout: 180000 });
  ready = true;
  const shoot = async (t) => { await p.evaluate(t => window.renderFrame(t), t); return p.screenshot({ type: 'jpeg', quality: 92 }); };
  if (mode === 'stills') {
    const [out, ...ts] = rest; fs.mkdirSync(out, { recursive: true });
    for (const t of ts.map(Number)) fs.writeFileSync(`${out}/t_${t.toFixed(2)}.jpg`, await shoot(t));
  } else {
    const [a, z] = rest.map(Number);
    for (let f = a; f < z; f++) {
      const buf = await shoot(f / tlj.fps);
      if (!process.stdout.write(buf)) await new Promise(r => process.stdout.once('drain', r));
      if (f % 15 === 0) process.stderr.write(`FRAME ${f}\n`);
    }
  }
  await b.close();
})().catch(e => { console.error(e); process.exit(1); });
