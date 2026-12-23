// Usage: node shoot.mjs [--out DIR] file.html [...]   (no files = every mockup + index)
// For each page: landing + #project view, at 1440 and 390 wide, full page (capped height).
// Prints horizontal overflow and console errors.
import { spawn } from 'node:child_process';
import { readdirSync, existsSync, mkdirSync, writeFileSync, mkdtempSync, rmSync } from 'node:fs';
import { join, resolve, relative, dirname } from 'node:path';
import { homedir, tmpdir } from 'node:os';
import { fileURLToPath, pathToFileURL } from 'node:url';
const root = dirname(fileURLToPath(import.meta.url));
const args = process.argv.slice(2);
let out = join(root, 'screenshots');
const oi = args.indexOf('--out'); if (oi >= 0) out = resolve(args.splice(oi, 2)[1]);
const files = args.length ? args.map(a => resolve(a)) : [join(root, 'index.html'),
  ...['designer', '3d', '2d'].flatMap(d => readdirSync(join(root, d)).filter(f => f.endsWith('.html')).sort().map(f => join(root, d, f)))];
const cache = join(homedir(), '.cache/ms-playwright');
const find = (d, depth = 0) => { for (const e of readdirSync(d, { withFileTypes: true })) { const p = join(d, e.name);
  if (e.isFile() && /^(chrome-)?headless[-_]shell$/.test(e.name)) return p;
  if (e.isDirectory() && depth < 3) { const r = find(p, depth + 1); if (r) return r; } } };
const dir = readdirSync(cache).filter(d => d.startsWith('chromium_headless_shell')).sort().pop();
const bin = find(join(cache, dir));
const prof = mkdtempSync(join(tmpdir(), 'shoot-'));
const proc = spawn(bin, ['--remote-debugging-port=0', `--user-data-dir=${prof}`, '--hide-scrollbars', '--no-first-run', 'about:blank'], { stdio: ['ignore', 'ignore', 'pipe'] });
const ws = new WebSocket(await new Promise((ok, no) => { let b = ''; proc.stderr.on('data', d => { b += d; const m = b.match(/ws:\/\/\S+/); if (m) ok(m[0]); }); proc.on('exit', () => no(new Error(b))); }));
await new Promise(r => ws.onopen = r);
let id = 0; const wait = new Map(); let events = [];
ws.onmessage = m => { const d = JSON.parse(m.data); if (d.id) { const w = wait.get(d.id); wait.delete(d.id); d.error ? w[1](new Error(d.error.message)) : w[0](d.result); } else events.push(d); };
const send = (method, params = {}, sessionId) => new Promise((a, b) => { wait.set(++id, [a, b]); ws.send(JSON.stringify({ id, method, params, sessionId })); });
const sleep = ms => new Promise(r => setTimeout(r, ms));
let bad = 0;
for (const f of files) {
  const rel = relative(root, f).replace(/\.html$/, '').replaceAll('/', '_');
  for (const view of rel === 'index' ? [''] : ['', '#project']) for (const w of [1440, 390]) {
    const { targetId } = await send('Target.createTarget', { url: 'about:blank' });
    const { sessionId: s } = await send('Target.attachToTarget', { targetId, flatten: true });
    events = [];
    await send('Page.enable', {}, s); await send('Runtime.enable', {}, s); await send('Log.enable', {}, s);
    const h = w === 390 ? 844 : 900, mobile = w === 390;
    await send('Emulation.setDeviceMetricsOverride', { width: w, height: h, deviceScaleFactor: 1, mobile }, s);
    await send('Page.navigate', { url: pathToFileURL(f).href + view }, s);
    await sleep(900);
    const ev = async e => (await send('Runtime.evaluate', { expression: e, returnByValue: true }, s)).result.value;
    const m = await ev(`(()=>{const d=document.documentElement,W=${w};const t=document.getElementById('project');
      const r=t&&t.getBoundingClientRect();
      const wide=[...document.querySelectorAll('body *')].filter(e=>{const b=e.getBoundingClientRect();if(!(b.width&&b.right>W+2))return false;
        for(let p=e.parentElement;p&&p!==document.body;p=p.parentElement){if(getComputedStyle(p).overflowX!=='visible')return false}return true}).slice(0,3).map(e=>e.tagName+'.'+(e.getAttribute('class')||e.id));
      return {sw:d.scrollWidth,sh:Math.max(d.scrollHeight,innerHeight),hasP:!!t,y:r?r.top+scrollY:0,vis:!!(r&&r.height),wide}})()`);
    const errs = events.filter(e => e.method === 'Runtime.exceptionThrown' || (e.method === 'Log.entryAdded' && e.params.entry.level === 'error')).map(e => e.params.exceptionDetails?.exception?.description || e.params.entry?.text);
    const y = view ? Math.max(0, Math.min(m.y, m.sh - h)) : 0;
    const clip = { x: 0, y, width: w, height: Math.min(m.sh - y, 5000), scale: 1 };
    const { data } = await send('Page.captureScreenshot', { format: 'png', clip, captureBeyondViewport: true }, s);
    mkdirSync(out, { recursive: true });
    const name = `${rel}_${view ? 'project' : 'landing'}_${w}.png`;
    writeFileSync(join(out, name), Buffer.from(data, 'base64'));
    const p = []; if (m.sw > w + 1) p.push(`OVERFLOW ${m.sw}px`); if (m.wide.length) p.push('past right edge: ' + m.wide.join(', '));
    if (view && !m.vis) p.push('#project missing or hidden'); if (errs.length) p.push('ERR ' + errs.join(' | '));
    if (p.length) bad++;
    console.log(`${p.length ? 'WARN' : 'ok  '} ${name} h=${Math.round(clip.height)} ${p.join('; ')}`);
    await send('Target.closeTarget', { targetId });
  }
}
console.log(bad ? `${bad} shot(s) with warnings` : 'all clean');
ws.close(); proc.kill(); await sleep(200); rmSync(prof, { recursive: true, force: true, maxRetries: 3 });
