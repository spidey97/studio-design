//! Whole GIF export in one call — a port of `Media.encodeGIFWith` (media-core.js) with the same steps in the same
//! order, so the bytes are identical to the JavaScript / per-kernel WebAssembly export. Natively (desktop app) the
//! per-frame colour work runs on all CPU cores; in WebAssembly it runs on one thread.

use crate::{fx, gif, palette, quant};
use quant::Format;

#[derive(Clone, Debug)]
pub struct GifOptions {
    pub colors: u32,
    pub dither: bool,
    pub global_palette: bool,
    pub optimize_transparency: bool,
    pub lossy: f64,
    pub fuzz: f64,
    pub loop_count: i32,
}

impl Default for GifOptions {
    fn default() -> Self {
        GifOptions { colors: 256, dither: false, global_palette: true, optimize_transparency: false, lossy: 0.0, fuzz: 0.0, loop_count: 0 }
    }
}

fn make_palette(d: &[u8], n: usize, format: Format, any_alpha: bool) -> Vec<[u8; 4]> {
    let mut p = quant::quantize(d, n, format, 127);
    if any_alpha && !p.iter().any(|c| c[3] == 0) { p.push([0, 0, 0, 0]); }
    p
}

/// Run `f(i)` for every frame, on all cores natively, in order on wasm.
fn for_frames<T: Send, F: Fn(usize) -> T + Sync>(n: usize, f: F) -> Vec<T> {
    #[cfg(not(target_arch = "wasm32"))]
    {
        let threads = std::thread::available_parallelism().map(|v| v.get()).unwrap_or(1).min(n.max(1)).min(16);
        if threads > 1 {
            let mut out: Vec<Option<T>> = (0..n).map(|_| None).collect();
            let next = std::sync::atomic::AtomicUsize::new(0);
            let slots = std::sync::Mutex::new(&mut out);
            std::thread::scope(|s| {
                for _ in 0..threads {
                    s.spawn(|| loop {
                        let i = next.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
                        if i >= n { break; }
                        let v = f(i);
                        slots.lock().unwrap()[i] = Some(v);
                    });
                }
            });
            return out.into_iter().map(|v| v.expect("frame result")).collect();
        }
    }
    (0..n).map(f).collect()
}

/// `frames`: RGBA, w*h*4 bytes each (modified in place, like the JS export). `delays`: ms per frame.
pub fn encode_gif(frames: &mut [Vec<u8>], w: usize, h: usize, delays: &[f64], o: &GifOptions) -> Vec<u8> {
    let n = frames.len();
    if n == 0 || w == 0 || h == 0 { return Vec::new(); }
    let colors = o.colors.clamp(2, 256) as usize;
    let shift = if o.lossy != 0.0 { ((o.lossy / 80.0).floor() as i64).clamp(0, 2) as u32 } else { 0 };
    for d in frames.iter_mut() { fx::shift_bits(d, shift); }
    if o.lossy != 0.0 {
        for i in 0..n {
            let (before, rest) = frames.split_at_mut(i);
            fx::stabilize(&mut rest[0], before.last().map(|v| v.as_slice()), w, o.lossy);
        }
    }
    let real_alpha = frames.iter().any(|d| fx::has_alpha(d));
    let opt_t = o.optimize_transparency && !real_alpha && n > 1;
    let any_alpha = opt_t || real_alpha;
    let format = if any_alpha { Format::Rgba4444 } else { Format::Rgb565 };
    let want = if any_alpha { colors - 1 } else { colors };
    let global = if o.global_palette {
        let step = (n / 24).max(1);
        let mut sample = Vec::new();
        for (i, d) in frames.iter().enumerate() { if i % step == 0 { sample.extend_from_slice(d); } }
        Some(make_palette(&sample, want, format, any_alpha))
    } else { None };
    // sequential: unchanged pixels become transparent against the running previous frame
    let fuzz = (o.fuzz + if o.lossy != 0.0 { o.lossy / 10.0 } else { 0.0 }) * 4.41;
    if opt_t {
        let mut prev = frames[0].clone();
        for d in frames.iter_mut().skip(1) { fx::opt_transparency(d, &mut prev, fuzz); }
    }
    // parallel: palette (local) + index map per frame
    let frames_ref: &[Vec<u8>] = frames;
    let mapped: Vec<(Option<Vec<[u8; 4]>>, Vec<u8>)> = for_frames(n, |i| {
        let d = &frames_ref[i];
        let local = if global.is_none() { Some(make_palette(d, want, format, any_alpha)) } else { None };
        let pal = local.as_deref().or(global.as_deref()).unwrap();
        let mut index = vec![0u8; w * h];
        if o.dither { palette::dither_index(d, w, h, pal, &mut index); } else { palette::apply_palette(d, pal, format, &mut index); }
        (local, index)
    });
    let mut enc = gif::Encoder::new();
    for (i, (local, index)) in mapped.iter().enumerate() {
        let pal = local.as_deref().or(global.as_deref()).unwrap();
        let ti = pal.iter().position(|c| c[3] == 0).map(|v| v as i32).unwrap_or(-1);
        enc.write_frame(&gif::Frame {
            index,
            width: w as u32,
            height: h as u32,
            palette: if i == 0 || global.is_none() { Some(pal) } else { None },
            delay_ms: delays.get(i).copied().unwrap_or(100.0),
            transparent: ti >= 0,
            transparent_index: ti.max(0),
            repeat: if i == 0 { o.loop_count } else { 0 },
            dispose: if opt_t { 1 } else { 2 },
        });
    }
    enc.finish();
    enc.out
}

#[cfg(test)]
mod tests {
    use super::*;
    fn frames(n: usize, w: usize, h: usize) -> Vec<Vec<u8>> {
        (0..n).map(|t| { let mut d = vec![0u8; w * h * 4]; for (i, px) in d.chunks_exact_mut(4).enumerate() { let (x, y) = (i % w, i / w); px.copy_from_slice(&[(x * 255 / w) as u8, ((y + t * 3) * 7 % 256) as u8, ((x ^ y) as u8).wrapping_mul(3), 255]); } d }).collect()
    }
    #[test]
    fn valid_gif_and_deterministic_across_threads() {
        for o in [GifOptions::default(), GifOptions { dither: true, ..Default::default() }, GifOptions { global_palette: false, colors: 16, ..Default::default() }, GifOptions { optimize_transparency: true, lossy: 90.0, ..Default::default() }] {
            let a = encode_gif(&mut frames(9, 64, 40), 64, 40, &[80.0; 9], &o);
            let b = encode_gif(&mut frames(9, 64, 40), 64, 40, &[80.0; 9], &o);
            assert_eq!(&a[..6], b"GIF89a"); assert_eq!(*a.last().unwrap(), 0x3b); assert_eq!(a, b);
        }
    }
    #[test]
    fn empty_input_is_empty_output() { assert!(encode_gif(&mut [], 10, 10, &[], &GifOptions::default()).is_empty()); }
}
