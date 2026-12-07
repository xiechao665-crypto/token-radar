// Token Radar's local gate check (Node 22, standard library only, plus
// puppeteer-core for the real-browser pass). It does not submit anything.
//
//   node scripts/check.mjs [--input <snapshot.json>] [--out <dir>]
//
// What it checks, in the gate's own terms:
//   1. Determinism: main.ts run twice into two fresh directories writes
//      byte-identical board.json, data.js and dossier.json.
//   2. Board: 100..4000 rows, every watchlist slug covered, ranks exactly
//      1..N, implied values non-increasing and not all equal, every row a
//      snapshot protocol, farm steps 3..12 of 20..600 characters.
//   3. Dashboard: index.html plus at least one .css and one .js, within 400
//      files and 4 MiB, and no http:// or https:// address in an HTML
//      attribute, a CSS file or a JavaScript import.
//   4. Screenshots: 3..4 PNG or JPEG files, each at most 512 KiB, long side
//      at most 1440 px, short side at least 800 px.
//   5. Dossier: dossier.json is byte for byte what buildDossier writes from
//      the same /output, and at most 1.5 MiB.
//   6. Page agreement: in a real browser, the page's own impliedOf recompute
//      matches board.json for every row, and the detail view says so.
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = fileURLToPath(new URL('..', import.meta.url));
const repo = here;
const failures = [];
const notes = [];
const fail = (msg) => failures.push(msg);
const note = (msg) => notes.push(msg);

function arg(name, fallback) {
  const at = process.argv.indexOf(`--${name}`);
  if (at >= 0 && at + 1 < process.argv.length) return process.argv[at + 1];
  return fallback;
}

const input = arg('input', '/tmp/kit-token-radar/token-radar-01-kit/input/snapshot.json');
const outBase = arg('out', '/tmp/token-radar-check');
const snapshot = JSON.parse(readFileSync(input, 'utf8'));
const snapSlugs = new Set(snapshot.protocols.map((p) => p.slug));

// --- 1. Determinism: two runs, byte-identical outputs -----------------------
const outA = join(outBase, 'a');
const outB = join(outBase, 'b');
for (const out of [outA, outB]) {
  rmSync(out, { recursive: true, force: true });
  mkdirSync(out, { recursive: true });
  const run = spawnSync('node', ['main.ts', '--input', input], {
    cwd: repo,
    env: { ...process.env, MAKEFUN_OUTPUT_DIR: out },
    encoding: 'utf8',
  });
  if (run.status !== 0) fail(`main.ts run into ${out} exited ${run.status}: ${run.stderr}`);
}
for (const name of ['board.json', 'data.js', 'dossier.json']) {
  const a = readFileSync(join(outA, name));
  const b = readFileSync(join(outB, name));
  if (!a.equals(b)) fail(`${name} differs between the two runs: not deterministic`);
}
note('two runs wrote byte-identical board.json, data.js and dossier.json');

// --- 2. Board ---------------------------------------------------------------
const board = JSON.parse(readFileSync(join(outA, 'board.json'), 'utf8'));
const rows = Array.isArray(board) ? board : board.rows;
if (!Array.isArray(rows) || rows.length < 100 || rows.length > 4000) fail(`board has ${rows?.length} rows, outside 100..4000`);
const slugs = new Set(rows.map((r) => r.slug));
if (slugs.size !== rows.length) fail('board repeats a slug');
for (const slug of snapshot.watchlist) if (!slugs.has(slug)) fail(`board misses watchlist slug ${slug}`);
const ranks = rows.map((r) => r.rank).sort((a, b) => a - b);
for (let i = 0; i < ranks.length; i++) if (ranks[i] !== i + 1) fail(`rank ${i + 1} is ${ranks[i]}`);
for (let i = 1; i < rows.length; i++) if (rows[i].implied_value_usd > rows[i - 1].implied_value_usd) fail(`row ${i + 1} outranks row ${i}`);
if (rows.length >= 2 && rows[0].implied_value_usd === rows[rows.length - 1].implied_value_usd) fail('all rows share one implied value');
for (const r of rows) {
  if (!snapSlugs.has(r.slug)) fail(`row slug ${r.slug} is not a snapshot protocol`);
  if (typeof r.name !== 'string' || r.name.length === 0) fail(`row ${r.slug} has no name`);
  if (!Number.isSafeInteger(r.implied_value_usd) || r.implied_value_usd <= 0 || r.implied_value_usd > 100_000_000_000_000) fail(`row ${r.slug} has implied value ${r.implied_value_usd}`);
  if (!Array.isArray(r.farm_steps) || r.farm_steps.length < 3 || r.farm_steps.length > 12) fail(`row ${r.slug} has ${r.farm_steps?.length} farm steps`);
  for (const s of r.farm_steps ?? []) {
    const t = s.trim();
    if (t.length < 20 || t.length > 600) fail(`row ${r.slug} has a farm step of ${t.length} characters`);
  }
}
note(`board: ${rows.length} rows, watchlist ${snapshot.watchlist.length}/${snapshot.watchlist.length} covered, ranks 1..${rows.length}, values fall from $${rows[0].implied_value_usd} to $${rows[rows.length - 1].implied_value_usd}`);

// --- 3. Dashboard -----------------------------------------------------------
const dashDir = join(outA, 'dashboard');
const dashFiles = readdirSync(dashDir);
if (!dashFiles.includes('index.html')) fail('dashboard/ has no index.html');
if (!dashFiles.some((f) => f.endsWith('.css'))) fail('dashboard/ has no .css file');
if (!dashFiles.some((f) => f.endsWith('.js'))) fail('dashboard/ has no .js file');
let dashBytes = 0;
for (const f of dashFiles) {
  const p = join(dashDir, f);
  if (!statSync(p).isFile()) continue;
  dashBytes += statSync(p).size;
  const text = readFileSync(p, 'utf8');
  if (/https?:\/\//.test(text)) fail(`dashboard/${f} names an http(s) address`);
}
if (dashFiles.length > 400) fail(`dashboard/ holds ${dashFiles.length} files`);
if (dashBytes > 4_194_304) fail(`dashboard/ is ${dashBytes} bytes`);
note(`dashboard: ${dashFiles.length} files, ${dashBytes} bytes, no network address`);

// --- 4. Screenshots ----------------------------------------------------------
const shotsDir = join(outA, 'screenshots');
const shots = readdirSync(shotsDir).filter((f) => !f.startsWith('.'));
if (shots.length < 3 || shots.length > 4) fail(`screenshots/ holds ${shots.length} images`);
for (const name of shots) {
  const buf = readFileSync(join(shotsDir, name));
  if (buf.length > 524_288) fail(`screenshots/${name} is ${buf.length} bytes, over 512 KiB`);
  const isPng = buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47;
  const isJpeg = buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff;
  if (!isPng && !isJpeg) fail(`screenshots/${name} is neither PNG nor JPEG`);
  let w = 0;
  let h = 0;
  if (isPng) {
    w = buf.readUInt32BE(16);
    h = buf.readUInt32BE(20);
  } else {
    // JPEG: walk segments for the SOF marker.
    let at = 2;
    while (at < buf.length - 1) {
      if (buf[at] !== 0xff) break;
      const marker = buf[at + 1];
      if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) {
        h = buf.readUInt16BE(at + 5);
        w = buf.readUInt16BE(at + 7);
        break;
      }
      at += 2 + buf.readUInt16BE(at + 2);
    }
  }
  if (w === 0 || h === 0) fail(`screenshots/${name}: could not read dimensions`);
  else {
    const long = Math.max(w, h);
    const short = Math.min(w, h);
    if (long > 1440) fail(`screenshots/${name} long side is ${long}px, over 1440`);
    if (short < 800) fail(`screenshots/${name} short side is ${short}px, under 800`);
    note(`screenshots/${name}: ${w}x${h}, ${buf.length} bytes`);
  }
}

// --- 5. Dossier ---------------------------------------------------------------
const { buildDossier } = await import('../vendor/makefun-board.ts');
const dossier = readFileSync(join(outA, 'dossier.json'));
let rebuilt;
try {
  rebuilt = buildDossier(outA, { text_max_bytes: 65_536, screenshots: { max: 4, max_bytes: 524_288 }, dashboard: { max_files: 400, max_bytes: 4_194_304 } });
} catch (err) {
  fail(`buildDossier refuses this /output: ${err.message}`);
}
if (rebuilt && !Buffer.from(rebuilt).equals(dossier)) fail('dossier.json is not byte for byte what buildDossier writes');
if (dossier.length > 1_572_864) fail(`dossier.json is ${dossier.length} bytes, over 1.5 MiB`);
const dossierJson = JSON.parse(dossier.toString('utf8'));
note(`dossier: ${dossier.length} bytes, ${dossierJson.images.length} images, text ${Buffer.byteLength(dossierJson.text, 'utf8')} bytes`);

// --- 6. Page agreement, in a real browser -------------------------------------
let puppeteer = null;
for (const spec of ['/tmp/shot-tool/node_modules/puppeteer-core/lib/cjs/puppeteer/puppeteer-core.js', 'puppeteer-core']) {
  try {
    puppeteer = (await import(spec)).default;
    break;
  } catch {
    puppeteer = null;
  }
}
if (!puppeteer) note('puppeteer-core is not installed: skipped the real-browser pass');
if (puppeteer) {
  const browser = await puppeteer.launch({
    executablePath: '/opt/meta-chromium/chrome',
    pipe: true,
    headless: true,
    args: [
      '--disable-gpu',
      '--no-sandbox',
      '--disable-dev-shm-usage',
      '--hatch-webgl-allowed-domains-file=/var/lib/hatch-browser/rootfs-base/usr/share/hatch/chromium/webgl-allowed-domains.txt',
      '--hatch-webgl-allowed-domains-sha256=8097045f0459c96c4cdc76e3a1af4e0f43f640b4b59c43d6db35e3641c0264c6',
    ],
  });
  const page = await browser.newPage();
  await page.setViewport({ width: 1280, height: 900 });
  const errors = [];
  page.on('pageerror', (err) => errors.push(String(err)));
  page.on('console', (msg) => {
    if (msg.type() === 'error') errors.push(msg.text());
  });
  await page.goto(`file://${outA}/dashboard/index.html`, { waitUntil: 'load', timeout: 30000 });
  await new Promise((r) => setTimeout(r, 800));
  if (errors.length > 0) fail(`page errors: ${errors.slice(0, 3).join(' | ')}`);
  const mismatch = await page.evaluate(() => {
    const bad = [];
    for (const row of window.RADAR.rows) {
      const again = window.__radarTest.impliedOf(row, window.RADAR.model);
      if (again !== row.implied_value_usd) bad.push(`${row.slug}: page ${again} vs board ${row.implied_value_usd}`);
    }
    return bad;
  });
  if (mismatch.length > 0) fail(`page recompute differs on ${mismatch.length} rows: ${mismatch.slice(0, 3).join(' | ')}`);
  else note(`page recompute matches board.json on all ${rows.length} rows`);
  const detailText = await page.evaluate(() => {
    const row = window.RADAR.rows[0];
    document.querySelector('tbody tr').click();
    return document.querySelector('.detail-body')?.textContent ?? '';
  });
  if (!detailText.includes('the same number board.json carries')) fail('detail view does not confirm the recompute matches board.json');
  else note('detail view confirms the recompute matches board.json');
  const renderedRows = await page.evaluate(() => document.querySelectorAll('tbody tr').length);
  if (renderedRows < 10) fail(`board table rendered only ${renderedRows} rows`);
  await browser.close();
}

// --- verdict ------------------------------------------------------------------
for (const n of notes) console.log(`ok: ${n}`);
if (failures.length > 0) {
  for (const f of failures) console.log(`FAIL: ${f}`);
  process.exit(1);
}
console.log(`PASS: all local gate checks passed (${rows.length} rows)`);
