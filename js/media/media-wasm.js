/**
 * DesignStudio — Rust engine (v3.39.0). Heavy Media kernels written in Rust (rust/ds-core) and compiled to
 * WebAssembly; the module is embedded as base64 in media-wasm-bin.js (regenerate with `node tools/build-wasm.mjs`).
 *
 *   Media.kern()   → the kernel set in use: Rust (WebAssembly) when available and switched on, otherwise JavaScript.
 *   Kernels        quantize · applyPalette · ditherIndex · GIFEncoder · stabilize · optTransparency · shiftBits ·
 *                  hasAlpha · pixelFx · convolve · keyColor
 *
 * Every Rust kernel returns the same result as its JavaScript twin (bit-for-bit, except effect noise), so the
 * switch is invisible. Any WebAssembly failure (blocked by policy, out of memory, trap) is caught: that call is
 * redone in JavaScript, the module is rebuilt on next use and the app keeps working.
 */
'use strict';

const DSWasm = (() => {
  let ex = null, failure = null, fails = 0;
  const FMT = { rgb565: 0, rgb444: 1, rgba4444: 2 };
  const api = {
    enabled: true,
    get error() { return failure ? String(failure.message || failure) : ''; },
    /** Instantiate once (sync, the module is ~40 KB). True when the Rust engine can run. */
    ready() {
      if (ex) return true;
      if (fails >= 3) return false; // stop retrying after repeated failures in one session
      try {
        if (typeof WebAssembly !== 'object' || typeof DS_WASM_B64 !== 'string') throw new Error('WebAssembly not available');
        const bin = Uint8Array.from(atob(DS_WASM_B64), (c) => c.charCodeAt(0));
        const e = new WebAssembly.Instance(new WebAssembly.Module(bin), {}).exports;
        if (e.ds_version() !== 1) throw new Error('Rust engine version mismatch');
        ex = e; failure = null;
      } catch (err) { api.fail(err); }
      return !!ex;
    },
    use() { return api.enabled && api.ready(); },
    fail(err) { failure = err; fails++; ex = null; if (typeof console !== 'undefined') console.warn('[DesignStudio] Rust engine fell back to JavaScript:', err && err.message || err); },
    status() { return !api.enabled ? 'off' : api.ready() ? 'active' : 'unavailable'; },
    // ---------------------------------------------------------------- memory helpers
    mem() { return new Uint8Array(ex.memory.buffer); }, // fresh view: memory can grow
    put(src) { const p = ex.ds_alloc(src.length); api.mem().set(src, p); return p; },
    palBytes(pal) { const b = new Uint8Array(pal.length * 4); pal.forEach((c, i) => { b[i * 4] = c[0]; b[i * 4 + 1] = c[1]; b[i * 4 + 2] = c[2]; b[i * 4 + 3] = c.length > 3 ? c[3] : 255; }); return b; },
    /** Run fn(ptrs) with `bufs` copied in, copy `back` buffers out, free everything. */
    run(bufs, fn, back = []) {
      const ptrs = bufs.map((b) => (b ? api.put(b) : 0));
      try {
        const r = fn(ptrs);
        const m = api.mem();
        for (const i of back) if (bufs[i]) bufs[i].set(m.subarray(ptrs[i], ptrs[i] + bufs[i].length));
        return r;
      } finally { if (ex) bufs.forEach((b, i) => { if (b) ex.ds_free(ptrs[i], b.length); }); }
    },
    // ---------------------------------------------------------------- kernels (raw)
    quantize(rgba, maxColors, opts = {}) {
      const fmt = opts.format || 'rgb565', oba = opts.oneBitAlpha === true ? 127 : typeof opts.oneBitAlpha === 'number' ? opts.oneBitAlpha : -1;
      const out = new Uint8Array(1024);
      const n = api.run([rgba, out], ([p, o]) => ex.ds_quantize(p, rgba.length, maxColors, FMT[fmt] ?? 0, oba, o), [1]);
      const pal = [];
      for (let i = 0; i < n; i++) pal.push(fmt === 'rgba4444' ? [out[i * 4], out[i * 4 + 1], out[i * 4 + 2], out[i * 4 + 3]] : [out[i * 4], out[i * 4 + 1], out[i * 4 + 2]]);
      return pal;
    },
    applyPalette(rgba, palette, format = 'rgb565') {
      const out = new Uint8Array(rgba.length >> 2), pb = api.palBytes(palette);
      api.run([rgba, pb, out], ([p, q, o]) => ex.ds_apply_palette(p, rgba.length, q, palette.length, FMT[format] ?? 0, o), [2]);
      return out;
    },
    ditherIndex(rgba, w, h, palette) {
      const out = new Uint8Array(w * h), pb = api.palBytes(palette);
      api.run([rgba, pb, out], ([p, q, o]) => ex.ds_dither(p, w, h, q, palette.length, o), [2]);
      return out;
    },
    /** Same surface as gifenc's GIFEncoder (writeFrame / finish / bytes). */
    GIFEncoder() {
      const e = ex.ds_gif_new();
      let done = null;
      return {
        writeFrame(index, width, height, o = {}) {
          const pb = o.palette ? api.palBytes(o.palette) : null;
          const ok = api.run([index, pb], ([ip, pp]) => ex.ds_gif_frame(e, ip, Math.max(0, Math.floor(width)), Math.max(0, Math.floor(height)), pp, o.palette ? o.palette.length : 0, +o.delay || 0, o.transparent ? 1 : 0, o.transparentIndex ?? 0, o.repeat ?? 0, o.dispose ?? -1));
          if (!ok) throw new Error('First frame must include a { palette } option');
        },
        finish() { ex.ds_gif_finish(e); const p = ex.ds_gif_ptr(e), n = ex.ds_gif_len(e); done = api.mem().slice(p, p + n); ex.ds_gif_drop(e); },
        bytes() { return done; }
      };
    },
    stabilize(datas, W, lossy) { let prev = null; for (const d of datas) { api.run([d, prev], ([p, q]) => ex.ds_stabilize(p, q, d.length, W, lossy), [0]); prev = d; } },
    optTransparency(d, prev, fuzz) { api.run([d, prev], ([p, q]) => ex.ds_opt_transparency(p, q, d.length, fuzz), [0, 1]); },
    shiftBits(d, shift) { if (shift) api.run([d], ([p]) => ex.ds_shift_bits(p, d.length, shift), [0]); },
    hasAlpha(d) { return !!api.run([d], ([p]) => ex.ds_has_alpha(p, d.length)); },
    pixelFx(d, { levels = 0, threshold = 0, tint = null, tintAmount = 0, noise = 0 }) {
      api.run([d], ([p]) => ex.ds_pixel_fx(p, d.length, levels, +threshold || 0, tint ? 1 : 0, tint ? tint.r : 0, tint ? tint.g : 0, tint ? tint.b : 0, +tintAmount || 0, +noise || 0, (Math.random() * 4294967295) >>> 0), [0]);
    },
    convolve(id, k, amount) { const d = id.data; api.run([d], ([p]) => ex.ds_convolve(p, id.width, id.height, ...k, amount), [0]); },
    keyColor(d, t, lim) { api.run([d], ([p]) => ex.ds_key_color(p, d.length, t.r, t.g, t.b, lim), [0]); },
    /** Whole GIF export in one call (rust/ds-core pipeline.rs; the desktop app runs the same code natively). */
    encodeGIF(datas, w, h, delays, o = {}) {
      const size = w * h * 4, all = new Uint8Array(size * datas.length); datas.forEach((d, i) => all.set(d, i * size));
      const dl = new Uint8Array(new Float64Array(delays.map(Number)).buffer);
      const fp = api.put(all), dp = ex.ds_alloc(dl.length); api.mem().set(dl, dp);
      try {
        const e = ex.ds_encode_gif(fp, datas.length, w, h, dp, o.colors || 256, o.dither ? 1 : 0, o.globalPalette === false ? 0 : 1, o.optimizeTransparency ? 1 : 0, +o.lossy || 0, +o.fuzz || 0, o.loop ?? 0);
        const p = ex.ds_gif_ptr(e), n = ex.ds_gif_len(e), out = api.mem().slice(p, p + n); ex.ds_gif_drop(e); return out;
      } finally { if (ex) { ex.ds_free(fp, all.length); ex.ds_free(dp, dl.length); } }
    }
  };
  return api;
})();

/** JavaScript kernels — the original implementations (fallback, and the reference the Rust ones are tested against). */
const MediaKernelsJS = {
  name: 'js',
  quantize: (...a) => MediaLibs.quantize(...a),
  applyPalette: (...a) => MediaLibs.applyPalette(...a),
  ditherIndex: (d, w, h, p) => Media.ditherIndex(d, w, h, p),
  GIFEncoder: () => MediaLibs.GIFEncoder(),
  stabilize: (datas, W, lossy) => Media.stabilize(datas, W, lossy),
  optTransparency(d, prev, fuzz) {
    for (let p = 0; p < d.length; p += 4) {
      if (Math.abs(d[p] - prev[p]) + Math.abs(d[p + 1] - prev[p + 1]) + Math.abs(d[p + 2] - prev[p + 2]) <= fuzz) d[p + 3] = 0;
      else { prev[p] = d[p]; prev[p + 1] = d[p + 1]; prev[p + 2] = d[p + 2]; }
    }
  },
  shiftBits(d, shift) { if (shift) for (let i = 0; i < d.length; i += 4) { d[i] = (d[i] >> shift) << shift; d[i + 1] = (d[i + 1] >> shift) << shift; d[i + 2] = (d[i + 2] >> shift) << shift; } },
  hasAlpha(d) { for (let i = 3; i < d.length; i += 16) if (d[i] < 128) return true; return false; },
  pixelFx(d, { levels = 0, threshold = 0, tint = null, tintAmount = 0, noise = 0 }) {
    const t = tint, ta = tintAmount;
    for (let i = 0; i < d.length; i += 4) {
      if (levels) for (let k = 0; k < 3; k++) d[i + k] = Math.round(Math.round((d[i + k] / 255) * (levels - 1)) / (levels - 1) * 255);
      if (threshold) { const l = 0.299 * d[i] + 0.587 * d[i + 1] + 0.114 * d[i + 2]; const v = l >= threshold ? 255 : 0; d[i] = d[i + 1] = d[i + 2] = v; }
      if (t && ta) { d[i] += (t.r - d[i]) * ta; d[i + 1] += (t.g - d[i + 1]) * ta; d[i + 2] += (t.b - d[i + 2]) * ta; }
      if (noise) { const r = (Math.random() - 0.5) * noise * 2.55; d[i] += r; d[i + 1] += r; d[i + 2] += r; }
    }
  },
  convolve: (id, k, amount) => Media.convolveJS(id, k, amount),
  keyColor(d, t, lim) { for (let i = 0; i < d.length; i += 4) if (Math.hypot(d[i] - t.r, d[i + 1] - t.g, d[i + 2] - t.b) <= lim) d[i + 3] = 0; }
};

/** Rust kernels with a per-call JavaScript fallback (the stateful GIF encoder is guarded by its caller). */
const MediaKernelsRust = { name: 'rust', GIFEncoder: () => DSWasm.GIFEncoder() };
for (const k of ['quantize', 'applyPalette', 'ditherIndex', 'stabilize', 'optTransparency', 'shiftBits', 'hasAlpha', 'pixelFx', 'convolve', 'keyColor']) {
  MediaKernelsRust[k] = (...a) => {
    if (DSWasm.ready()) { try { return DSWasm[k](...a); } catch (err) { DSWasm.fail(err); } }
    return MediaKernelsJS[k](...a);
  };
}

Object.assign(Media, {
  /** Kernel set for heavy work: Rust (WebAssembly) when on and available, else JavaScript. */
  kern() { return DSWasm.use() ? MediaKernelsRust : MediaKernelsJS; }
});
