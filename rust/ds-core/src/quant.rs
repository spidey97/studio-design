//! Colour quantisation — a faithful port of gifenc's `pnnquant2.js` (fast pairwise nearest neighbour,
//! after PnnQuant by Mark Tyler, Dmitry Groshev and Miller Cy Chan). Same arithmetic, same order of operations,
//! so it returns exactly the palette the JavaScript version returns.

#[derive(Clone, Copy, PartialEq, Eq)]
pub enum Format {
    Rgb565,
    Rgb444,
    Rgba4444,
}

impl Format {
    pub fn from_u32(v: u32) -> Format {
        match v {
            1 => Format::Rgb444,
            2 => Format::Rgba4444,
            _ => Format::Rgb565,
        }
    }
    pub fn bincount(self) -> usize {
        if self == Format::Rgb444 { 4096 } else { 65536 }
    }
    #[inline]
    pub fn key(self, r: u32, g: u32, b: u32, a: u32) -> usize {
        (match self {
            Format::Rgb565 => ((r << 8) & 0xf800) | ((g << 2) & 0x03e0) | (b >> 3),
            Format::Rgb444 => ((r >> 4) << 8) | (g & 0xf0) | (b >> 4),
            Format::Rgba4444 => (r >> 4) | (g & 0xf0) | ((b & 0xf0) << 4) | ((a & 0xf0) << 8),
        }) as usize
    }
}

#[derive(Clone, Copy, Default)]
struct Bin {
    ac: f64,
    rc: f64,
    gc: f64,
    bc: f64,
    cnt: f64,
    nn: u32,
    fw: u32,
    bk: u32,
    tm: u32,
    mtm: u32,
    err: f64,
}

#[inline]
fn sqr(v: f64) -> f64 {
    v * v
}

/// JavaScript `Math.round` (ties toward +∞).
#[inline]
pub fn js_round(x: f64) -> f64 {
    let f = x.floor();
    if x - f >= 0.5 { f + 1.0 } else { f }
}

/// Hot loop: walk the live-bin chain from `idx` and find the merge partner with the least error increase.
/// Struct-of-arrays copy (`hot`: cnt, rc, gc, bc per bin; `fw`: next link) keeps it cache-friendly.
#[inline]
fn find_nn(bins: &mut [Bin], hot: &[[f64; 4]], fw: &[u32], idx: usize) {
    let mut nn = 0u32;
    let mut err = 1e100f64;
    let [n1, wr, wg, wb] = hot[idx];
    let mut i = fw[idx] as usize;
    while i != 0 {
        // SAFETY: links always point inside the bin arrays (built and maintained below).
        let [n2, r, g, b] = unsafe { *hot.get_unchecked(i) };
        let nerr2 = (n1 * n2) / (n1 + n2);
        if nerr2 < err {
            let mut nerr = nerr2 * sqr(r - wr);
            if nerr < err {
                nerr += nerr2 * sqr(g - wg);
                if nerr < err {
                    nerr += nerr2 * sqr(b - wb);
                    if nerr < err { err = nerr; nn = i as u32; }
                }
            }
        }
        i = unsafe { *fw.get_unchecked(i) } as usize;
    }
    bins[idx].err = err;
    bins[idx].nn = nn;
}

/// Quantise RGBA pixels to at most `max_colors`. Palette entries are written as RGBA (alpha 255 for RGB formats).
/// `one_bit_alpha` < 0 = off, otherwise the threshold. Returns the palette.
pub fn quantize(rgba: &[u8], max_colors: usize, format: Format, one_bit_alpha: i32) -> Vec<[u8; 4]> {
    let has_alpha = format == Format::Rgba4444;
    let bincount = format.bincount();
    let mut table: Vec<Bin> = vec![Bin::default(); bincount];
    let mut used = vec![false; bincount];
    for px in rgba.chunks_exact(4) {
        let (r, g, b, a) = (px[0] as u32, px[1] as u32, px[2] as u32, px[3] as u32);
        let k = format.key(r, g, b, a);
        let bin = &mut table[k];
        used[k] = true;
        bin.rc += r as f64;
        bin.gc += g as f64;
        bin.bc += b as f64;
        if has_alpha { bin.ac += a as f64; }
        bin.cnt += 1.0;
    }
    // cluster non-empty bins at one end
    let mut bins: Vec<Bin> = Vec::with_capacity(bincount);
    for k in 0..bincount {
        if used[k] {
            let mut bin = table[k];
            let d = 1.0 / bin.cnt;
            if has_alpha { bin.ac *= d; }
            bin.rc *= d;
            bin.gc *= d;
            bin.bc *= d;
            bins.push(bin);
        }
    }
    drop(table);
    let maxbins = bins.len();
    if maxbins == 0 { return Vec::new(); }
    let mut use_sqrt = true;
    if sqr(max_colors as f64) / (maxbins as f64) < 0.022 { use_sqrt = false; }
    let mut i = 0usize;
    while i + 1 < maxbins {
        bins[i].fw = (i + 1) as u32;
        bins[i + 1].bk = i as u32;
        if use_sqrt { bins[i].cnt = bins[i].cnt.sqrt(); }
        i += 1;
    }
    if use_sqrt { bins[i].cnt = bins[i].cnt.sqrt(); }

    let mut hot: Vec<[f64; 4]> = bins.iter().map(|b| [b.cnt, b.rc, b.gc, b.bc]).collect();
    let mut fwv: Vec<u32> = bins.iter().map(|b| b.fw).collect();
    let bincount_minus_one = (bincount - 1) as u32;
    let mut heap = vec![0u32; bincount + 1];
    for i in 0..maxbins {
        find_nn(&mut bins, &hot, &fwv, i);
        let err = bins[i].err;
        heap[0] += 1;
        let mut l = heap[0] as usize;
        while l > 1 {
            let l2 = l >> 1;
            let h = heap[l2];
            if bins[h as usize].err <= err { break; }
            heap[l] = h;
            l = l2;
        }
        heap[l] = i as u32;
    }

    let extbins = maxbins as i64 - max_colors as i64;
    let mut i: u32 = 0;
    while (i as i64) < extbins {
        let mut b1;
        loop {
            b1 = heap[1] as usize;
            let tb = bins[b1];
            if tb.tm >= tb.mtm && bins[tb.nn as usize].mtm <= tb.tm { break; }
            if tb.mtm == bincount_minus_one {
                let last = heap[0] as usize;
                heap[1] = heap[last];
                heap[0] -= 1;
                b1 = heap[1] as usize;
            } else {
                find_nn(&mut bins, &hot, &fwv, b1);
                bins[b1].tm = i;
            }
            let err = bins[b1].err;
            let mut l = 1usize;
            loop {
                let mut l2 = l + l;
                if l2 > heap[0] as usize { break; }
                if l2 < heap[0] as usize && bins[heap[l2] as usize].err > bins[heap[l2 + 1] as usize].err { l2 += 1; }
                let h = heap[l2];
                if err <= bins[h as usize].err { break; }
                heap[l] = h;
                l = l2;
            }
            heap[l] = b1 as u32;
        }
        let tbi = b1;
        let nbi = bins[tbi].nn as usize;
        let tb = bins[tbi];
        let nb = bins[nbi];
        let n1 = tb.cnt;
        let n2 = nb.cnt;
        let d = 1.0 / (n1 + n2);
        let t = &mut bins[tbi];
        if has_alpha { t.ac = d * (n1 * tb.ac + n2 * nb.ac); }
        t.rc = d * (n1 * tb.rc + n2 * nb.rc);
        t.gc = d * (n1 * tb.gc + n2 * nb.gc);
        t.bc = d * (n1 * tb.bc + n2 * nb.bc);
        t.cnt += nb.cnt;
        i += 1;
        t.mtm = i;
        hot[tbi] = [t.cnt, t.rc, t.gc, t.bc];
        bins[nb.bk as usize].fw = nb.fw;
        fwv[nb.bk as usize] = nb.fw;
        bins[nb.fw as usize].bk = nb.bk;
        bins[nbi].mtm = bincount_minus_one;
    }

    let mut palette: Vec<[u8; 4]> = Vec::new();
    let mut i = 0usize;
    loop {
        let b = bins[i];
        let c = |v: f64| js_round(v).clamp(0.0, 255.0) as u8;
        let (mut r, mut g, mut bl) = (c(b.rc), c(b.gc), c(b.bc));
        let mut a = 255u8;
        if has_alpha {
            a = c(b.ac);
            if one_bit_alpha >= 0 { a = if (a as i32) <= one_bit_alpha { 0 } else { 255 }; }
            if a == 0 { r = 0; g = 0; bl = 0; } // clearAlpha (threshold 0, colour 0)
        }
        let col = [r, g, bl, a];
        if !palette.iter().any(|p| *p == col) { palette.push(col); }
        i = b.fw as usize;
        if i == 0 { break; }
    }
    palette
}
