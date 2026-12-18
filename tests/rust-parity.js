// Usage: node tests/rust-parity.js   (Node 18+; no browser needed)
// Parity + speed: Rust (WebAssembly) kernels vs the JavaScript originals, on random and image-like data.
const fs = require('fs'), vm = require('vm'), path = require('path');
const ROOT = process.argv[2] || path.join(__dirname, '..');
const ctx = { console, atob, TextEncoder, TextDecoder, DataView, ArrayBuffer, Set, WeakSet, WeakMap, Promise, Symbol, JSON, Date, Infinity, NaN, BigInt, Uint16Array, Int16Array, Float64Array, Int8Array, RegExp, Math, performance, WebAssembly, Uint8Array, Uint8ClampedArray, Float32Array, Int32Array, Uint32Array, Map, Array, Object, Number, String, Error, Blob, setTimeout };
ctx.window = ctx; ctx.globalThis = ctx; vm.createContext(ctx);
const load = (f) => vm.runInContext(fs.readFileSync(path.join(ROOT, f), 'utf8') + '\n;globalThis.__x=1;', ctx, { filename: f });
load('js/core/utils.js'); vm.runInContext('globalThis.Utils=Utils', ctx);
load('js/vendor/media-libs.js');
load('js/media/media-core.js'); vm.runInContext('globalThis.Media=Media', ctx);
load('js/media/media-wasm-bin.js'); load('js/media/media-wasm.js');
vm.runInContext('globalThis.DSWasm=DSWasm;globalThis.KJ=MediaKernelsJS;globalThis.KR=MediaKernelsRust', ctx);
const { DSWasm, KJ, KR } = ctx;
if (!DSWasm.ready()) { console.log('WASM not ready', DSWasm.error); process.exit(1); }
let seed = 12345; const rnd = () => { seed ^= seed << 13; seed ^= seed >>> 17; seed ^= seed << 5; return (seed >>> 0) / 4294967296; };
function image(w, h, { alpha = false, noise = 30 } = {}) { // smooth gradients + shapes + noise: image-like
  const d = new Uint8ClampedArray(w * h * 4);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) { const o = (y * w + x) * 4, c = ((x - w / 2) ** 2 + (y - h / 3) ** 2) < (w / 5) ** 2;
    d[o] = (x / w) * 255 + (rnd() - 0.5) * noise; d[o + 1] = c ? 220 : (y / h) * 200 + (rnd() - 0.5) * noise; d[o + 2] = ((x + y) % 97) * 2.6; d[o + 3] = alpha && (x + y * 3) % 7 === 0 ? 0 : 255; }
  return d;
}
const eq = (a, b) => { if (a.length !== b.length) return `len ${a.length} vs ${b.length}`; let n = 0, first = -1; for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) { n++; if (first < 0) first = i; } return n ? `${n} diffs (first @${first}: ${a[first]} vs ${b[first]})` : ''; };
const palEq = (a, b) => JSON.stringify(a) === JSON.stringify(b) ? '' : `palette differs (${a.length} vs ${b.length})`;
const results = []; let fails = 0;
const check = (name, err) => { results.push([name, err || 'ok']); if (err) fails++; };
const time = (fn, n = 3) => { fn(); const t = performance.now(); for (let i = 0; i < n; i++) fn(); return (performance.now() - t) / n; };
const cases = [[64, 48, {}], [320, 240, {}], [257, 131, { alpha: true }], [400, 300, { noise: 255 }], [1, 1, {}], [3, 2, { alpha: true }]];
for (const [w, h, o] of cases) {
  const d = image(w, h, o), tag = `${w}×${h}${o.alpha ? ' α' : ''}${o.noise === 255 ? ' noise' : ''}`;
  for (const fmt of ['rgb565', 'rgb444', 'rgba4444']) for (const n of [2, 16, 255, 256]) for (const oba of [true, false]) {
    const a = KJ.quantize(d, n, { format: fmt, oneBitAlpha: oba }), b = KR.quantize(d, n, { format: fmt, oneBitAlpha: oba });
    check(`quantize ${tag} ${fmt} ${n} oba=${oba}`, palEq(a, b));
    if (oba && (n === 16 || n === 256)) {
      check(`applyPalette ${tag} ${fmt} ${n}`, eq(KJ.applyPalette(d, a, fmt), KR.applyPalette(d, a, fmt)));
      if (fmt !== 'rgb444') { const p = a.slice(); if (fmt === 'rgba4444' && !p.some(c => c[3] === 0)) p.push([0, 0, 0, 0]); check(`dither ${tag} ${fmt} ${n}`, eq(KJ.ditherIndex(d, w, h, p), KR.ditherIndex(d, w, h, p))); }
    }
  }
  for (const lossy of [20, 100, 200]) { const a = [d.slice(), image(w, h, o)], b = a.map(x => x.slice()); KJ.stabilize(a, w, lossy); KR.stabilize(b, w, lossy); check(`stabilize ${tag} ${lossy}`, eq(a[0], b[0]) || eq(a[1], b[1])); }
  { const a = d.slice(), pa = image(w, h, o), b = a.slice(), pb = pa.slice(); KJ.optTransparency(a, pa, 40); KR.optTransparency(b, pb, 40); check(`optTransparency ${tag}`, eq(a, b) || eq(pa, pb)); }
  for (const sh of [1, 2]) { const a = d.slice(), b = d.slice(); KJ.shiftBits(a, sh); KR.shiftBits(b, sh); check(`shiftBits ${tag} ${sh}`, eq(a, b)); }
  check(`hasAlpha ${tag}`, KJ.hasAlpha(d) === KR.hasAlpha(d) ? '' : 'differs');
  for (const fx of [{ levels: 4 }, { threshold: 128 }, { tint: { r: 255, g: 40, b: 90 }, tintAmount: 0.37 }, { levels: 7, threshold: 90, tint: { r: 0, g: 200, b: 255 }, tintAmount: 0.5 }]) { const a = d.slice(), b = d.slice(); KJ.pixelFx(a, fx); KR.pixelFx(b, fx); check(`pixelFx ${tag} ${JSON.stringify(fx)}`, eq(a, b)); }
  { const a = d.slice(), b = d.slice(); KR.pixelFx(b, { noise: 50 }); let diff = 0; for (let i = 0; i < a.length; i++) diff += Math.abs(a[i] - b[i]); const avg = diff / a.length; check(`pixelFx noise ${tag} (changes pixels, bounded)`, (w * h < 10 || avg > 1) && avg < 64 ? '' : `avg ${avg}`); }
  for (const amt of [0.3, 1]) { const a = { width: w, height: h, data: d.slice() }, b = { width: w, height: h, data: d.slice() }; KJ.convolve(a, [0, -1, 0, -1, 5, -1, 0, -1, 0], amt); KR.convolve(b, [0, -1, 0, -1, 5, -1, 0, -1, 0], amt); check(`convolve ${tag} ${amt}`, eq(a.data, b.data)); }
  for (const lim of [0, 44.1, 120, 441]) { const a = d.slice(), b = d.slice(); KJ.keyColor(a, { r: 255, g: 255, b: 255 }, lim); KR.keyColor(b, { r: 255, g: 255, b: 255 }, lim); check(`keyColor ${tag} ${lim}`, eq(a, b)); }
}
// full GIF byte parity (multi-frame, global + local palettes, transparency, dither)
async function gifBytes(K, frames, W, H, opts) {
  const M = ctx.Media; const fake = frames.map(d => ({ canvas: { width: W, height: H, d }, delay: 70 }));
  const save = M.canvas, saveCtx = M.ctx; M.canvas = (w, h) => ({ width: w, height: h }); M.ctx = (t) => ({ drawImage(c) { t.d = c.d; }, getImageData: () => ({ data: t.d.slice() }) });
  try { const b = await M.encodeGIFWith(K, fake, opts, () => {}); return new Uint8Array(await b.arrayBuffer()); } finally { M.canvas = save; M.ctx = saveCtx; }
}
(async () => {
  const W = 160, H = 120, frames = [0, 1, 2, 3, 4].map(() => image(W, H, {})), framesA = [0, 1, 2].map(() => image(W, H, { alpha: true }));
  for (const opts of [{}, { dither: true }, { globalPalette: false }, { optimizeTransparency: true, fuzz: 5 }, { lossy: 120, optimizeTransparency: true }, { colors: 16, dither: true, loop: 3 }, { colors: 2 }]) {
    const a = await gifBytes(KJ, frames.map(f => f.slice()), W, H, opts), b = await gifBytes(KR, frames.map(f => f.slice()), W, H, opts);
    check(`GIF bytes ${JSON.stringify(opts)}`, eq(a, b));
  }
  { const a = await gifBytes(KJ, framesA.map(f => f.slice()), W, H, { dither: true }), b = await gifBytes(KR, framesA.map(f => f.slice()), W, H, { dither: true }); check('GIF bytes alpha+dither', eq(a, b)); }
  // decode check: our GIF decodes with gifuct and frame count matches
  { const b = await gifBytes(KR, frames.map(f => f.slice()), W, H, {}); const g = ctx.MediaLibs.parseGIF(b.buffer); const fr = ctx.MediaLibs.decompressFrames(g, true); check('GIF decodes (gifuct)', fr.length === 5 && fr[0].dims.width === W ? '' : `frames ${fr.length}`); }
  // speed
  const big = image(1280, 720, {}), bigA = image(800, 600, { alpha: true });
  const pal = KJ.quantize(big, 256, { format: 'rgb565', oneBitAlpha: true });
  const bench = [
    ['quantize 1280×720 → 256', () => KJ.quantize(big, 256, { format: 'rgb565', oneBitAlpha: true }), () => KR.quantize(big, 256, { format: 'rgb565', oneBitAlpha: true })],
    ['applyPalette 1280×720', () => KJ.applyPalette(big, pal), () => KR.applyPalette(big, pal)],
    ['dither 1280×720', () => KJ.ditherIndex(big, 1280, 720, pal), () => KR.ditherIndex(big, 1280, 720, pal)],
    ['sharpen 1280×720', () => KJ.convolve({ width: 1280, height: 720, data: big.slice() }, [0, -1, 0, -1, 5, -1, 0, -1, 0], 0.5), () => KR.convolve({ width: 1280, height: 720, data: big.slice() }, [0, -1, 0, -1, 5, -1, 0, -1, 0], 0.5)],
    ['effects pass 1280×720', () => KJ.pixelFx(big.slice(), { levels: 5, tint: { r: 200, g: 0, b: 0 }, tintAmount: 0.3 }), () => KR.pixelFx(big.slice(), { levels: 5, tint: { r: 200, g: 0, b: 0 }, tintAmount: 0.3 })],
    ['colour key 800×600', () => KJ.keyColor(bigA.slice(), { r: 255, g: 255, b: 255 }, 100), () => KR.keyColor(bigA.slice(), { r: 255, g: 255, b: 255 }, 100)]
  ];
  const fr20 = [...Array(12)].map(() => image(480, 270, {}));
  bench.push(['GIF 12 frames 480×270 (dither)', null, null, async (K) => gifBytes(K, fr20.map(f => f.slice()), 480, 270, { dither: true })]);
  bench.push(['GIF 12 frames 480×270 (lossy+opt)', null, null, async (K) => gifBytes(K, fr20.map(f => f.slice()), 480, 270, { lossy: 100, optimizeTransparency: true })]);
  const speed = [];
  for (const [name, js, rs, asy] of bench) {
    let tj, tr;
    if (asy) { await asy(KJ); let t = performance.now(); await asy(KJ); tj = performance.now() - t; await asy(KR); t = performance.now(); await asy(KR); tr = performance.now() - t; }
    else { tj = time(js); tr = time(rs); }
    speed.push([name, tj.toFixed(1), tr.toFixed(1), (tj / tr).toFixed(1) + '×']);
  }
  console.log(`PARITY: ${results.length - fails}/${results.length} pass`); results.filter(r => r[1] !== 'ok').slice(0, 25).forEach(r => console.log('  ✗', r[0], '—', r[1]));
  console.log('SPEED (ms)  JS  Rust  speed-up'); speed.forEach(r => console.log('  ' + r.join('  ')));
  fs.writeFileSync(path.join(__dirname, 'rust-parity.json'), JSON.stringify({ parity: { pass: results.length - fails, total: results.length, fails: results.filter(r => r[1] !== 'ok') }, speed }, null, 1));
  process.exit(fails ? 1 : 0);
})();
