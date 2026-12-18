/**
 * DesignStudio — desktop app integration (v3.40.0). Active only inside the Tauri desktop app (window.__TAURI__);
 * in a browser this file does nothing.
 *   - Downloads (exports, packages, diagnostics) open the native "Save as" dialog and write the file directly.
 *   - GIF export runs natively in Rust on all CPU cores (encode_gif_native) — same bytes as the browser export;
 *     falls back to the in-page engine on any error. Settings › Media engine off = in-page JavaScript.
 *   - body[data-desktop] for desktop-only styling; About lists the desktop build.
 */
'use strict';

const DSDesktop = (() => {
  const T = typeof window !== 'undefined' ? window.__TAURI__ : null;
  const api = {
    active: !!(T && T.core && typeof T.core.invoke === 'function'),
    info: null,
    async toBytes(data, type) {
      if (data instanceof Uint8Array) return data;
      if (data instanceof ArrayBuffer) return new Uint8Array(data);
      if (typeof Blob !== 'undefined' && data instanceof Blob) return new Uint8Array(await data.arrayBuffer());
      if (typeof data === 'string' && /^data:/.test(data)) return new Uint8Array(await (await fetch(data)).arrayBuffer());
      return new TextEncoder().encode(String(data ?? ''));
    },
    /** Native save. Resolves to the saved path, or null when cancelled. */
    async save(data, filename, type) {
      const bytes = await api.toBytes(data, type);
      return T.core.invoke('save_file', bytes, { headers: { 'x-name': encodeURIComponent(filename || 'untitled') } });
    }
  };
  if (api.active) {
    document.documentElement.dataset.desktop = '1';
    const web = Utils.download;
    Utils.download = (data, filename, type) => {
      api.save(data, filename, type).then((p) => { if (p) Utils.toast(`Saved ${p.split(/[\\/]/).pop()}`, '💾'); })
        .catch((err) => { console.warn('[DesignStudio] native save failed, using browser download', err); web(data, filename, type); });
    };
    T.core.invoke('app_info').then((i) => { api.info = i; }).catch(() => {});
    const webGIF = Media.encodeGIF.bind(Media);
    Media.encodeGIF = async function (frames, opts = {}, progress = () => {}) {
      const W = frames[0]?.canvas.width, H = frames[0]?.canvas.height, n = frames.length, size = W * H * 4;
      if (!n || !W || !H || (typeof DSWasm !== 'undefined' && !DSWasm.enabled) || size * n > 600 * 1024 * 1024) return webGIF(frames, opts, progress);
      try {
        const all = new Uint8Array(size * n);
        for (let i = 0; i < n; i++) {
          const t = this.canvas(W, H), x = this.ctx(t); x.drawImage(frames[i].canvas, 0, 0, W, H);
          all.set(x.getImageData(0, 0, W, H).data, i * size);
          if (i % 8 === 0) { progress(0.4 * (i + 1) / n); await this.yieldUI(); }
        }
        const o = { w: W, h: H, n, delays: frames.map(f => +f.delay || 0), colors: Utils.clamp(opts.colors || 256, 2, 256), dither: !!opts.dither, globalPalette: opts.globalPalette !== false, optimizeTransparency: !!opts.optimizeTransparency, lossy: +opts.lossy || 0, fuzz: +opts.fuzz || 0, loop: opts.loop ?? 0 };
        const buf = await T.core.invoke('encode_gif_native', all, { headers: { 'x-opts': JSON.stringify(o) } });
        progress(1); api.lastNative = true;
        return new Blob([buf], { type: 'image/gif' });
      } catch (err) {
        console.warn('[DesignStudio] native GIF export failed, using the in-page engine', err); api.lastNative = false;
        return webGIF(frames, opts, progress);
      }
    };
  }
  return api;
})();
