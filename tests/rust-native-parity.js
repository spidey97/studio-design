// Whole-GIF parity: JavaScript export vs Rust pipeline (WebAssembly, one thread) vs Rust native (all cores, the
// desktop app path). Usage: node tests/rust-native-parity.js   (builds rust/ds-core/examples/gifcli with cargo)
const fs = require('fs'), vm = require('vm'), path = require('path'), os = require('os'), { execFileSync } = require('child_process');
const ROOT = path.join(__dirname, '..');
const ctx = { console, atob, TextEncoder, TextDecoder, DataView, ArrayBuffer, Set, Promise, Symbol, JSON, Math, performance, WebAssembly, Uint8Array, Uint8ClampedArray, Float32Array, Float64Array, Int32Array, Uint32Array, Uint16Array, Int16Array, Int8Array, Map, Array, Object, Number, String, Error, Blob, setTimeout, RegExp, Date, Infinity, NaN, BigInt, WeakMap, WeakSet };
ctx.window = ctx; ctx.globalThis = ctx; vm.createContext(ctx);
const load = (f) => vm.runInContext(fs.readFileSync(path.join(ROOT, f), 'utf8'), ctx, { filename: f });
for (const f of ['js/core/utils.js', 'js/vendor/media-libs.js', 'js/media/media-core.js', 'js/media/media-wasm-bin.js', 'js/media/media-wasm.js']) load(f);
vm.runInContext('globalThis.Utils=Utils;globalThis.Media=Media;globalThis.DSWasm=DSWasm;globalThis.KJ=MediaKernelsJS', ctx);
const { Media, DSWasm, KJ } = ctx;
execFileSync('cargo', ['build', '--release', '--example', 'gifcli', '-q'], { cwd: path.join(ROOT, 'rust', 'ds-core'), stdio: 'inherit' });
const CLI = path.join(ROOT, 'rust', 'ds-core', 'target', 'release', 'examples', process.platform === 'win32' ? 'gifcli.exe' : 'gifcli');
let seed = 99; const rnd = () => { seed ^= seed << 13; seed ^= seed >>> 17; seed ^= seed << 5; return (seed >>> 0) / 4294967296; };
const image = (w, h, t, alpha) => { const d = new Uint8ClampedArray(w * h * 4); for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) { const o = (y * w + x) * 4, c = ((x - w / 2 - t * 6) ** 2 + (y - h / 2) ** 2) < (h / 4) ** 2;
  d[o] = (x / w) * 255 + (rnd() - 0.5) * 24; d[o + 1] = c ? 230 : (y / h) * 180; d[o + 2] = c ? 40 : ((x + t * 3) % 64) * 4; d[o + 3] = alpha && x < w / 6 ? 0 : 255; } return d; };
async function jsGif(datas, w, h, o) {
  const fake = datas.map(d => ({ canvas: { width: w, height: h, d }, delay: 80 }));
  const sc = Media.canvas, sx = Media.ctx; Media.canvas = (a, b) => ({ width: a, height: b }); Media.ctx = (t) => ({ drawImage(c) { t.d = c.d; }, getImageData: () => ({ data: t.d.slice() }) });
  try { return new Uint8Array(await (await Media.encodeGIFWith(KJ, fake, o, () => {})).arrayBuffer()); } finally { Media.canvas = sc; Media.ctx = sx; }
}
const same = (a, b) => a.length === b.length && a.every((v, i) => v === b[i]);
(async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dsgif-')); let pass = 0, total = 0; const rows = [];
  for (const [w, h, n, alpha] of [[160, 120, 6, false], [97, 61, 4, true], [480, 270, 16, false]]) {
    const frames = [...Array(n)].map((_, t) => image(w, h, t, alpha));
    fs.writeFileSync(path.join(tmp, 'f.raw'), Buffer.concat(frames.map(f => Buffer.from(f.buffer))));
    for (const o of [{}, { dither: true }, { globalPalette: false, colors: 48 }, { optimizeTransparency: true, fuzz: 3 }, { lossy: 140, optimizeTransparency: true, loop: 2 }, { colors: 2, dither: true }]) {
      let t = performance.now(); const js = await jsGif(frames.map(f => f.slice()), w, h, o); const tj = performance.now() - t;
      t = performance.now(); const wa = DSWasm.ready() && DSWasm.encodeGIF(frames.map(f => f.slice()), w, h, frames.map(() => 80), o); const tw = performance.now() - t;
      t = performance.now(); execFileSync(CLI, [path.join(tmp, 'f.raw'), w, h, n, 80, o.colors || 256, o.dither ? 1 : 0, o.globalPalette === false ? 0 : 1, o.optimizeTransparency ? 1 : 0, o.lossy || 0, o.fuzz || 0, o.loop ?? 0, path.join(tmp, 'o.gif')].map(String), { stdio: 'ignore' }); const tn = performance.now() - t;
      const nat = new Uint8Array(fs.readFileSync(path.join(tmp, 'o.gif')));
      const ok = same(js, wa) && same(js, nat); total++; if (ok) pass++;
      rows.push(`${ok ? '✓' : '✗'} ${w}×${h}×${n}${alpha ? 'α' : ''} ${JSON.stringify(o)}  js ${tj.toFixed(0)}ms · wasm ${tw.toFixed(0)}ms · native ${tn.toFixed(0)}ms (incl. process start)${ok ? '' : `  sizes ${js.length}/${wa.length}/${nat.length}`}`);
    }
  }
  rows.forEach(r => console.log(r)); console.log(`GIF PIPELINE PARITY: ${pass}/${total} identical (JS = WebAssembly = native)`); process.exit(pass === total ? 0 : 1);
})();
