//! DesignStudio core — heavy Media kernels in Rust, compiled to WebAssembly (`wasm32-unknown-unknown`).
//!
//! Plain C ABI, no bindings generator: JavaScript (js/media/media-wasm.js) copies pixels into this module's memory
//! with `ds_alloc`, calls a kernel and reads the result back. Every kernel matches the JavaScript it replaces
//! (bit-for-bit where the JS is deterministic), so the app falls back to JS transparently if WebAssembly is off.
//!
//! Build: `node tools/build-wasm.mjs` (runs `cargo build --release --target wasm32-unknown-unknown` and embeds
//! the result in js/media/media-wasm.js).

pub mod fx;
pub mod gif;
pub mod palette;
pub mod pipeline;
pub mod quant;

use std::slice;

unsafe fn sl<'a>(p: *const u8, n: usize) -> &'a [u8] { if n == 0 { &[] } else { slice::from_raw_parts(p, n) } }
unsafe fn sm<'a>(p: *mut u8, n: usize) -> &'a mut [u8] { if n == 0 { &mut [] } else { slice::from_raw_parts_mut(p, n) } }
unsafe fn pal<'a>(p: *const u8, n: usize) -> &'a [[u8; 4]] { if n == 0 { &[] } else { slice::from_raw_parts(p as *const [u8; 4], n) } }

#[no_mangle]
pub extern "C" fn ds_version() -> u32 { 1 }

#[no_mangle]
pub extern "C" fn ds_alloc(n: usize) -> *mut u8 {
    let mut v: Vec<u8> = Vec::with_capacity(n.max(1));
    let p = v.as_mut_ptr();
    std::mem::forget(v);
    p
}

/// # Safety
/// `p` / `n` must come from `ds_alloc`.
#[no_mangle]
pub unsafe extern "C" fn ds_free(p: *mut u8, n: usize) { drop(Vec::from_raw_parts(p, 0, n.max(1))); }

/// # Safety
/// Pointers must address `len` / 1024 valid bytes of this module's memory.
#[no_mangle]
pub unsafe extern "C" fn ds_quantize(rgba: *const u8, len: usize, max_colors: u32, format: u32, one_bit_alpha: i32, out: *mut u8) -> u32 {
    let p = quant::quantize(sl(rgba, len), max_colors.clamp(1, 256) as usize, quant::Format::from_u32(format), one_bit_alpha);
    let n = p.len().min(256);
    let o = sm(out, n * 4);
    for (i, c) in p.iter().take(n).enumerate() { o[i * 4..i * 4 + 4].copy_from_slice(c); }
    n as u32
}

/// # Safety
/// See `ds_quantize`; `out` holds len / 4 bytes.
#[no_mangle]
pub unsafe extern "C" fn ds_apply_palette(rgba: *const u8, len: usize, p: *const u8, pn: usize, format: u32, out: *mut u8) {
    palette::apply_palette(sl(rgba, len), pal(p, pn), quant::Format::from_u32(format), sm(out, len / 4));
}

/// # Safety
/// `rgba` holds w*h*4 bytes, `out` w*h.
#[no_mangle]
pub unsafe extern "C" fn ds_dither(rgba: *const u8, w: usize, h: usize, p: *const u8, pn: usize, out: *mut u8) {
    if pn == 0 { return; }
    palette::dither_index(sl(rgba, w * h * 4), w, h, pal(p, pn), sm(out, w * h));
}

#[no_mangle]
pub extern "C" fn ds_gif_new() -> *mut gif::Encoder { Box::into_raw(Box::new(gif::Encoder::new())) }

/// # Safety
/// `e` from `ds_gif_new`; `index` holds w*h bytes; `p` holds pn*4 bytes (pn = 0: no palette).
#[no_mangle]
pub unsafe extern "C" fn ds_gif_frame(e: *mut gif::Encoder, index: *const u8, w: u32, h: u32, p: *const u8, pn: usize, delay_ms: f64, transparent: u32, tidx: i32, repeat: i32, dispose: i32) -> u32 {
    let f = gif::Frame { index: sl(index, (w * h) as usize), width: w, height: h, palette: if pn > 0 { Some(pal(p, pn)) } else { None }, delay_ms, transparent: transparent != 0, transparent_index: tidx, repeat, dispose };
    (*e).write_frame(&f) as u32
}

/// # Safety
/// `e` from `ds_gif_new`.
#[no_mangle]
pub unsafe extern "C" fn ds_gif_finish(e: *mut gif::Encoder) { (*e).finish(); }
/// # Safety
/// `e` from `ds_gif_new`.
#[no_mangle]
pub unsafe extern "C" fn ds_gif_ptr(e: *mut gif::Encoder) -> *const u8 { (*e).out.as_ptr() }
/// # Safety
/// `e` from `ds_gif_new`.
#[no_mangle]
pub unsafe extern "C" fn ds_gif_len(e: *mut gif::Encoder) -> usize { (*e).out.len() }
/// # Safety
/// `e` from `ds_gif_new`, not used afterwards.
#[no_mangle]
pub unsafe extern "C" fn ds_gif_drop(e: *mut gif::Encoder) { drop(Box::from_raw(e)); }

/// # Safety
/// `d` holds `len` bytes.
#[no_mangle]
pub unsafe extern "C" fn ds_pixel_fx(d: *mut u8, len: usize, levels: u32, threshold: f64, has_tint: u32, tr: f64, tg: f64, tb: f64, ta: f64, noise: f64, seed: u32) {
    fx::pixel_fx(sm(d, len), levels, threshold, if has_tint != 0 { Some((tr, tg, tb)) } else { None }, ta, noise, seed);
}

/// # Safety
/// `d` holds w*h*4 bytes.
#[no_mangle]
pub unsafe extern "C" fn ds_convolve(d: *mut u8, w: usize, h: usize, k0: f64, k1: f64, k2: f64, k3: f64, k4: f64, k5: f64, k6: f64, k7: f64, k8: f64, amount: f64) {
    fx::convolve(sm(d, w * h * 4), w, h, &[k0, k1, k2, k3, k4, k5, k6, k7, k8], amount);
}

/// # Safety
/// `d` holds `len` bytes.
#[no_mangle]
pub unsafe extern "C" fn ds_key_color(d: *mut u8, len: usize, r: f64, g: f64, b: f64, lim: f64) { fx::key_color(sm(d, len), r, g, b, lim); }

/// # Safety
/// `d` and `prev` (null = none) hold `len` bytes.
#[no_mangle]
pub unsafe extern "C" fn ds_stabilize(d: *mut u8, prev: *const u8, len: usize, w: usize, lossy: f64) {
    fx::stabilize(sm(d, len), if prev.is_null() { None } else { Some(sl(prev, len)) }, w.max(1), lossy);
}

/// # Safety
/// `d` and `prev` hold `len` bytes.
#[no_mangle]
pub unsafe extern "C" fn ds_opt_transparency(d: *mut u8, prev: *mut u8, len: usize, fuzz: f64) { fx::opt_transparency(sm(d, len), sm(prev, len), fuzz); }

/// # Safety
/// `d` holds `len` bytes.
#[no_mangle]
pub unsafe extern "C" fn ds_shift_bits(d: *mut u8, len: usize, shift: u32) { fx::shift_bits(sm(d, len), shift); }

/// # Safety
/// `d` holds `len` bytes.
#[no_mangle]
pub unsafe extern "C" fn ds_has_alpha(d: *const u8, len: usize) -> u32 { fx::has_alpha(sl(d, len)) as u32 }

/// Whole GIF export (see `pipeline::encode_gif`). `frames`: n frames of w*h*4 bytes back to back (modified);
/// `delays`: n f64 in ms. Returns an encoder handle: read with `ds_gif_ptr` / `ds_gif_len`, free with `ds_gif_drop`.
/// # Safety
/// Pointers must address the sizes above.
#[no_mangle]
pub unsafe extern "C" fn ds_encode_gif(frames: *mut u8, n: usize, w: usize, h: usize, delays: *const f64, colors: u32, dither: u32, global: u32, opt_t: u32, lossy: f64, fuzz: f64, loop_count: i32) -> *mut gif::Encoder {
    let size = w * h * 4;
    let all = sm(frames, size * n);
    let mut list: Vec<Vec<u8>> = all.chunks_exact(size.max(1)).take(n).map(|c| c.to_vec()).collect();
    let d = if n == 0 { &[][..] } else { slice::from_raw_parts(delays, n) };
    let o = pipeline::GifOptions { colors, dither: dither != 0, global_palette: global != 0, optimize_transparency: opt_t != 0, lossy, fuzz, loop_count };
    let mut e = gif::Encoder::new();
    e.out = pipeline::encode_gif(&mut list, w, h, d, &o);
    Box::into_raw(Box::new(e))
}
