//! Palette mapping: gifenc `applyPalette` (cached nearest colour per packed key) and DesignStudio's
//! Floyd–Steinberg `ditherIndex` / `makeNearest` (media-core.js). Same maths as the JavaScript versions.

use crate::quant::Format;

#[inline]
fn sq(v: i64) -> i64 {
    v * v
}

fn nearest_rgba(r: i64, g: i64, b: i64, a: i64, pal: &[[u8; 4]]) -> u8 {
    let (mut k, mut mind) = (0usize, i64::MAX);
    for (i, p) in pal.iter().enumerate() {
        let mut d = sq(p[3] as i64 - a);
        if d > mind { continue; }
        d += sq(p[0] as i64 - r);
        if d > mind { continue; }
        d += sq(p[1] as i64 - g);
        if d > mind { continue; }
        d += sq(p[2] as i64 - b);
        if d > mind { continue; }
        mind = d;
        k = i;
    }
    k as u8
}

fn nearest_rgb(r: i64, g: i64, b: i64, pal: &[[u8; 4]]) -> u8 {
    let (mut k, mut mind) = (0usize, i64::MAX);
    for (i, p) in pal.iter().enumerate() {
        let mut d = sq(p[0] as i64 - r);
        if d > mind { continue; }
        d += sq(p[1] as i64 - g);
        if d > mind { continue; }
        d += sq(p[2] as i64 - b);
        if d > mind { continue; }
        mind = d;
        k = i;
    }
    k as u8
}

/// gifenc applyPalette.
pub fn apply_palette(rgba: &[u8], pal: &[[u8; 4]], format: Format, out: &mut [u8]) {
    let mut cache = vec![-1i16; format.bincount()];
    for (i, px) in rgba.chunks_exact(4).enumerate() {
        let (r, g, b, a) = (px[0] as u32, px[1] as u32, px[2] as u32, px[3] as u32);
        let key = format.key(r, g, b, a);
        let c = cache[key];
        out[i] = if c >= 0 { c as u8 } else {
            let v = if format == Format::Rgba4444 { nearest_rgba(r as i64, g as i64, b as i64, a as i64, pal) } else { nearest_rgb(r as i64, g as i64, b as i64, pal) };
            cache[key] = v as i16;
            v
        };
    }
}

/// DesignStudio makeNearest (weighted RGB distance, transparent entries matched only by transparent pixels).
pub struct Nearest<'a> {
    pal: &'a [[u8; 4]],
    cache: Vec<i16>,
    cache_t: i16,
}

impl<'a> Nearest<'a> {
    pub fn new(pal: &'a [[u8; 4]]) -> Self {
        Nearest { pal, cache: vec![-1; 1 << 18], cache_t: -1 }
    }
    pub fn get(&mut self, r: i32, g: i32, b: i32, a: i32) -> usize {
        if a < 128 {
            if self.cache_t >= 0 { return self.cache_t as usize; }
            let mut best = 0usize;
            for (i, p) in self.pal.iter().enumerate() { if p[3] == 0 { best = i; break; } }
            self.cache_t = best as i16;
            return best;
        }
        let key = (((r >> 2) << 12) | ((g >> 2) << 6) | (b >> 2)) as usize;
        let c = self.cache[key];
        if c >= 0 { return c as usize; }
        let (mut best, mut bd) = (0usize, f64::INFINITY);
        for (i, p) in self.pal.iter().enumerate() {
            if p[3] == 0 { continue; }
            let (dr, dg, db) = ((p[0] as i32 - r) as f64, (p[1] as i32 - g) as f64, (p[2] as i32 - b) as f64);
            let d = dr * dr * 0.3 + dg * dg * 0.59 + db * db * 0.11;
            if d < bd { bd = d; best = i; }
        }
        self.cache[key] = best as i16;
        best
    }
}

/// Floyd–Steinberg dither to palette indices (media-core.js ditherIndex).
pub fn dither_index(data: &[u8], w: usize, h: usize, pal: &[[u8; 4]], out: &mut [u8]) {
    let mut near = Nearest::new(pal);
    let mut buf: Vec<f32> = data.iter().map(|&v| v as f32).collect();
    let spread = |buf: &mut [f32], x: isize, y: usize, er: f64, eg: f64, eb: f64, f: f64| {
        if x < 0 || x as usize >= w || y >= h { return; }
        let o = (y * w + x as usize) * 4;
        if data[o + 3] < 128 { return; }
        buf[o] = (buf[o] as f64 + er * f) as f32;
        buf[o + 1] = (buf[o + 1] as f64 + eg * f) as f32;
        buf[o + 2] = (buf[o + 2] as f64 + eb * f) as f32;
    };
    for y in 0..h {
        for x in 0..w {
            let o = (y * w + x) * 4;
            let r = (buf[o] as f64).clamp(0.0, 255.0);
            let g = (buf[o + 1] as f64).clamp(0.0, 255.0);
            let b = (buf[o + 2] as f64).clamp(0.0, 255.0);
            let a = data[o + 3] as i32;
            let idx = near.get(r as i32, g as i32, b as i32, a);
            out[y * w + x] = idx as u8;
            if a < 128 { continue; }
            let p = pal[idx];
            let (er, eg, eb) = (r - p[0] as f64, g - p[1] as f64, b - p[2] as f64);
            let xi = x as isize;
            spread(&mut buf, xi + 1, y, er, eg, eb, 7.0 / 16.0);
            spread(&mut buf, xi - 1, y + 1, er, eg, eb, 3.0 / 16.0);
            spread(&mut buf, xi, y + 1, er, eg, eb, 5.0 / 16.0);
            spread(&mut buf, xi + 1, y + 1, er, eg, eb, 1.0 / 16.0);
        }
    }
}
