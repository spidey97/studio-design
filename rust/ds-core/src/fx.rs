//! Per-pixel Media kernels from media-core.js (pixel effects, sharpen, colour key, lossy stabilise,
//! transparency optimisation, low-bit posterise). Writes follow Uint8ClampedArray rules (clamp, round half to even).

use crate::quant::js_round;

#[inline]
pub fn clamped(x: f64) -> u8 {
    if !(x > 0.0) { 0 } else if x >= 255.0 { 255 } else { x.round_ties_even() as u8 }
}

/// Posterise / threshold / tint / noise pass of `effects()`.
pub fn pixel_fx(d: &mut [u8], levels: u32, threshold: f64, tint: Option<(f64, f64, f64)>, ta: f64, noise: f64, seed: u32) {
    let mut s = seed | 1;
    let mut rnd = move || { s ^= s << 13; s ^= s >> 17; s ^= s << 5; (s as f64) / 4294967296.0 };
    let lv = levels as f64 - 1.0;
    for px in d.chunks_exact_mut(4) {
        if levels >= 2 {
            for k in 0..3 { px[k] = js_round(js_round((px[k] as f64 / 255.0) * lv) / lv * 255.0) as u8; }
        }
        if threshold != 0.0 {
            let l = 0.299 * px[0] as f64 + 0.587 * px[1] as f64 + 0.114 * px[2] as f64;
            let v = if l >= threshold { 255 } else { 0 };
            px[0] = v; px[1] = v; px[2] = v;
        }
        if let Some((tr, tg, tb)) = tint {
            if ta != 0.0 {
                px[0] = clamped(px[0] as f64 + (tr - px[0] as f64) * ta);
                px[1] = clamped(px[1] as f64 + (tg - px[1] as f64) * ta);
                px[2] = clamped(px[2] as f64 + (tb - px[2] as f64) * ta);
            }
        }
        if noise != 0.0 {
            let r = (rnd() - 0.5) * noise * 2.55;
            px[0] = clamped(px[0] as f64 + r);
            px[1] = clamped(px[1] as f64 + r);
            px[2] = clamped(px[2] as f64 + r);
        }
    }
}

/// 3×3 convolution blended by `amount` (edges untouched), as `convolve()`.
pub fn convolve(d: &mut [u8], w: usize, h: usize, k: &[f64; 9], amount: f64) {
    if w < 3 || h < 3 { return; }
    let src = d.to_vec();
    for y in 1..h - 1 {
        for x in 1..w - 1 {
            for c in 0..3 {
                let mut s = 0.0f64;
                let mut i = 0;
                for ky in 0..3 {
                    let row = (y + ky - 1) * w;
                    for kx in 0..3 { s += src[(row + x + kx - 1) * 4 + c] as f64 * k[i]; i += 1; }
                }
                let o = (y * w + x) * 4 + c;
                d[o] = clamped(src[o] as f64 + (s - src[o] as f64) * amount);
            }
        }
    }
}

/// Make pixels within `lim` (RGB distance) of the key colour transparent.
pub fn key_color(d: &mut [u8], r: f64, g: f64, b: f64, lim: f64) {
    for px in d.chunks_exact_mut(4) {
        let (dr, dg, db) = (px[0] as f64 - r, px[1] as f64 - g, px[2] as f64 - b);
        if (dr * dr + dg * dg + db * db).sqrt() <= lim { px[3] = 0; }
    }
}

/// Lossy pre-pass for one frame (`stabilize()`); `prev` is the already-stabilised previous frame.
pub fn stabilize(d: &mut [u8], prev: Option<&[u8]>, w: usize, lossy: f64) {
    let th = lossy * 0.5;
    let n = d.len();
    let mut p = 0;
    while p < n {
        if let Some(pv) = prev {
            if d[p + 3] > 127 && pv[p + 3] > 127 {
                let s = (d[p] as i32 - pv[p] as i32).abs() + (d[p + 1] as i32 - pv[p + 1] as i32).abs() + (d[p + 2] as i32 - pv[p + 2] as i32).abs();
                if s as f64 <= th { d[p] = pv[p]; d[p + 1] = pv[p + 1]; d[p + 2] = pv[p + 2]; p += 4; continue; }
            }
        }
        if (p / 4) % w != 0 && d[p + 3] > 127 && d[p - 1] > 127 {
            let s = (d[p] as i32 - d[p - 4] as i32).abs() + (d[p + 1] as i32 - d[p - 3] as i32).abs() + (d[p + 2] as i32 - d[p - 2] as i32).abs();
            if s as f64 <= th * 0.6 { d[p] = d[p - 4]; d[p + 1] = d[p - 3]; d[p + 2] = d[p - 2]; }
        }
        p += 4;
    }
}

/// Unchanged pixels (within `fuzz`) become transparent; changed ones update `prev` (encodeGIF optimizeTransparency).
pub fn opt_transparency(d: &mut [u8], prev: &mut [u8], fuzz: f64) {
    for (px, pv) in d.chunks_exact_mut(4).zip(prev.chunks_exact_mut(4)) {
        let s = (px[0] as i32 - pv[0] as i32).abs() + (px[1] as i32 - pv[1] as i32).abs() + (px[2] as i32 - pv[2] as i32).abs();
        if s as f64 <= fuzz { px[3] = 0; } else { pv[0] = px[0]; pv[1] = px[1]; pv[2] = px[2]; }
    }
}

/// Drop the low `shift` bits of RGB (encodeGIF lossy prep).
pub fn shift_bits(d: &mut [u8], shift: u32) {
    if shift == 0 { return; }
    for px in d.chunks_exact_mut(4) { for k in 0..3 { px[k] = (px[k] >> shift) << shift; } }
}

/// True if any sampled pixel (every 4th) is transparent (encodeGIF hasAlphaIn).
pub fn has_alpha(d: &[u8]) -> bool {
    let mut i = 3;
    while i < d.len() { if d[i] < 128 { return true; } i += 16; }
    false
}
