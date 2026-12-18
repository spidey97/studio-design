//! Native GIF export from raw RGBA frames (used by tests/rust-parity.js to check the multi-core desktop path).
//! gifcli <frames.raw> <w> <h> <n> <delay_ms> <colors> <dither 0|1> <global 0|1> <optT 0|1> <lossy> <fuzz> <loop> <out.gif>
fn main() {
    let a: Vec<String> = std::env::args().collect();
    if a.len() < 14 { eprintln!("usage: gifcli frames.raw w h n delay colors dither global optT lossy fuzz loop out.gif"); std::process::exit(2); }
    let p = |i: usize| a[i].parse::<f64>().expect("number");
    let (w, h, n) = (p(2) as usize, p(3) as usize, p(4) as usize);
    let raw = std::fs::read(&a[1]).expect("read frames");
    let mut frames: Vec<Vec<u8>> = raw.chunks_exact(w * h * 4).take(n).map(|c| c.to_vec()).collect();
    let o = ds_core::pipeline::GifOptions { colors: p(6) as u32, dither: p(7) != 0.0, global_palette: p(8) != 0.0, optimize_transparency: p(9) != 0.0, lossy: p(10), fuzz: p(11), loop_count: p(12) as i32 };
    let t = std::time::Instant::now();
    let out = ds_core::pipeline::encode_gif(&mut frames, w, h, &vec![p(5); n], &o);
    eprintln!("native {} ms", t.elapsed().as_millis());
    std::fs::write(&a[13], out).expect("write gif");
}
