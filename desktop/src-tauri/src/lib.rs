//! DesignStudio desktop shell (Tauri 2). Hosts the single-file app (desktop/dist/index.html, made by
//! tools/build-desktop.mjs) in the system web view (WebView2 on Windows, WKWebView on macOS, WebKitGTK on Linux)
//! and adds native features the browser can't do:
//!   save_file   native "Save as" dialog + direct write (exports, packages, projects)
//!   app_info    version / platform for About and diagnostics
//!   encode_gif_native   whole GIF export in native Rust (rust/ds-core pipeline) on all CPU cores — same bytes
//!               as the browser export; the other Media kernels run in the web view as WebAssembly.

use tauri::ipc::{InvokeBody, Request};
use tauri_plugin_dialog::DialogExt;

#[derive(serde::Serialize)]
struct AppInfo {
    version: &'static str,
    os: &'static str,
    arch: &'static str,
}

#[tauri::command]
fn app_info() -> AppInfo {
    AppInfo { version: env!("CARGO_PKG_VERSION"), os: std::env::consts::OS, arch: std::env::consts::ARCH }
}

/// Decode the `x-name` header (URI-encoded file name) and keep it to a safe single file name.
fn safe_name(raw: &str) -> String {
    let mut bytes = Vec::with_capacity(raw.len());
    let b = raw.as_bytes();
    let mut i = 0;
    while i < b.len() {
        if b[i] == b'%' && i + 2 < b.len() {
            if let Ok(v) = u8::from_str_radix(&raw[i + 1..i + 3], 16) { bytes.push(v); i += 3; continue; }
        }
        bytes.push(b[i]);
        i += 1;
    }
    let name: String = String::from_utf8_lossy(&bytes).chars().map(|c| if matches!(c, '/' | '\\' | ':' | '*' | '?' | '"' | '<' | '>' | '|') || c.is_control() { '_' } else { c }).collect();
    let name = name.trim().trim_matches('.').to_string();
    if name.is_empty() { "untitled".into() } else { name.chars().take(180).collect() }
}

/// Save bytes (raw IPC body) through the native Save dialog. Returns the saved path, or None if cancelled.
#[tauri::command]
async fn save_file(app: tauri::AppHandle, request: Request<'_>) -> Result<Option<String>, String> {
    let InvokeBody::Raw(data) = request.body() else { return Err("expected raw bytes".into()) };
    let name = safe_name(request.headers().get("x-name").and_then(|v| v.to_str().ok()).unwrap_or("untitled"));
    let mut dialog = app.dialog().file().set_file_name(&name);
    if let Some(ext) = std::path::Path::new(&name).extension().and_then(|e| e.to_str()) {
        dialog = dialog.add_filter(ext.to_uppercase(), &[ext]);
    }
    let Some(path) = dialog.blocking_save_file() else { return Ok(None) };
    let path = path.into_path().map_err(|e| e.to_string())?;
    std::fs::write(&path, data).map_err(|e| format!("Could not save: {e}"))?;
    Ok(Some(path.to_string_lossy().into_owned()))
}

/// Debug builds only: `DS_SELFTEST=1` runs an in-app check after start-up and prints one JSON line
/// (`DS_SELFTEST {...}`) — used by the automated desktop test; release builds ignore it.
#[tauri::command]
fn selftest_report(report: serde_json::Value) {
    if cfg!(debug_assertions) { println!("DS_SELFTEST {report}"); }
}

#[cfg(debug_assertions)]
const SELFTEST_JS: &str = r#"(async () => { const r = {}; try {
  r.desktop = DSDesktop.active; r.engine = DSWasm.status(); r.kern = Media.kern().name; r.version = APP_VERSION;
  r.info = await window.__TAURI__.core.invoke('app_info');
  const c = Media.canvas(120, 80), x = c.getContext('2d'); x.fillStyle = '#3a8bff'; x.fillRect(0, 0, 120, 80); x.fillStyle = '#ffc21a'; x.fillRect(20, 20, 40, 30);
  const b = new Uint8Array(await (await Media.encodeGIF([{ canvas: c, delay: 100 }, { canvas: c, delay: 100 }], { dither: true })).arrayBuffer());
  r.gif = String.fromCharCode(...b.slice(0, 6)) + ':' + b.length;
  const fr = [0, 1, 2, 3].map(i => { const k = Media.canvas(320, 180), q = k.getContext('2d'); const g = q.createLinearGradient(0, 0, 320, 180); g.addColorStop(0, '#ff3355'); g.addColorStop(1, '#2244ff'); q.fillStyle = g; q.fillRect(0, 0, 320, 180); q.fillStyle = '#ffc21a'; q.beginPath(); q.arc(60 + i * 50, 90, 40, 0, 7); q.fill(); return { canvas: k, delay: 80 }; });
  const same = (a, z) => a.length === z.length && a.every((v, i) => v === z[i]); r.nativeGif = {};
  for (const o of [{}, { dither: true }, { globalPalette: false, colors: 32 }, { optimizeTransparency: true, lossy: 100 }]) { let t = performance.now(); const nb = new Uint8Array(await (await Media.encodeGIF(fr, o)).arrayBuffer()); const tn = performance.now() - t; t = performance.now(); const jb = new Uint8Array(await (await Media.encodeGIFWith(MediaKernelsJS, fr, o, () => {})).arrayBuffer()); r.nativeGif[JSON.stringify(o)] = (same(nb, jb) ? 'same' : 'DIFF') + ` native ${Math.round(tn)}ms js ${Math.round(performance.now() - t)}ms`; }
  { const big = [...Array(12)].map((_, i) => { const k = Media.canvas(640, 360), q = k.getContext('2d'); for (let j = 0; j < 160; j++) { q.fillStyle = `hsl(${(j * 37 + i * 11) % 360},70%,${30 + (j % 5) * 10}%)`; q.fillRect((j * 53) % 640, (j * 29 + i * 7) % 360, 60, 40); } return { canvas: k, delay: 80 }; });
    let t = performance.now(); const nb = new Uint8Array(await (await Media.encodeGIF(big, { dither: true })).arrayBuffer()); const tn = performance.now() - t;
    t = performance.now(); const wb = new Uint8Array(await (await Media.encodeGIFWith(MediaKernelsRust, big, { dither: true }, () => {})).arrayBuffer()); const tw = performance.now() - t;
    t = performance.now(); const jb = new Uint8Array(await (await Media.encodeGIFWith(MediaKernelsJS, big, { dither: true }, () => {})).arrayBuffer()); const tj = performance.now() - t;
    r.bench640x360x12 = { native: Math.round(tn), wasm: Math.round(tw), js: Math.round(tj), same: same(nb, jb) && same(wb, jb) }; }
  r.nativeUsed = DSDesktop.lastNative;
  r.tools = document.querySelectorAll('#tool-palette .tool-btn').length; r.dim = !!document.getElementById('dim-switch');
  studioApp.setSection('3d'); for (let i = 0; i < 200 && !studioApp.s3?.ready; i++) await new Promise(z => setTimeout(z, 100)); r.webgl3d = !!studioApp.s3?.ready; studioApp.setSection('design');
} catch (e) { r.error = String(e && e.stack || e); } window.__TAURI__.core.invoke('selftest_report', { report: r }); })();"#;

#[derive(serde::Deserialize)]
#[serde(rename_all = "camelCase")]
struct GifOpts {
    w: usize,
    h: usize,
    n: usize,
    delays: Vec<f64>,
    #[serde(default = "default_colors")]
    colors: u32,
    #[serde(default)]
    dither: bool,
    #[serde(default = "yes")]
    global_palette: bool,
    #[serde(default)]
    optimize_transparency: bool,
    #[serde(default)]
    lossy: f64,
    #[serde(default)]
    fuzz: f64,
    #[serde(default)]
    r#loop: i32,
}
fn default_colors() -> u32 { 256 }
fn yes() -> bool { true }

/// Native GIF export. Body: n RGBA frames of w*h*4 bytes back to back; header `x-opts`: JSON GifOpts.
#[tauri::command]
async fn encode_gif_native(request: Request<'_>) -> Result<tauri::ipc::Response, String> {
    let InvokeBody::Raw(data) = request.body() else { return Err("expected raw frames".into()) };
    let o: GifOpts = serde_json::from_str(request.headers().get("x-opts").and_then(|v| v.to_str().ok()).unwrap_or("{}")).map_err(|e| format!("bad options: {e}"))?;
    let size = o.w.checked_mul(o.h).and_then(|v| v.checked_mul(4)).ok_or("frame too large")?;
    if o.w == 0 || o.h == 0 || o.n == 0 || o.w > 16384 || o.h > 16384 { return Err("bad frame size".into()); }
    if data.len() != size * o.n { return Err(format!("expected {} bytes, got {}", size * o.n, data.len())); }
    let mut frames: Vec<Vec<u8>> = data.chunks_exact(size).map(|c| c.to_vec()).collect();
    let opts = ds_core::pipeline::GifOptions { colors: o.colors, dither: o.dither, global_palette: o.global_palette, optimize_transparency: o.optimize_transparency, lossy: o.lossy, fuzz: o.fuzz, loop_count: o.r#loop };
    let (w, h, delays) = (o.w, o.h, o.delays);
    let out = tauri::async_runtime::spawn_blocking(move || ds_core::pipeline::encode_gif(&mut frames, w, h, &delays, &opts)).await.map_err(|e| e.to_string())?;
    Ok(tauri::ipc::Response::new(out))
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .setup(|_app| {
            #[cfg(debug_assertions)]
            if std::env::var_os("DS_SELFTEST").is_some() {
                use tauri::Manager;
                if let Some(w) = _app.get_webview_window("main") {
                    std::thread::spawn(move || { std::thread::sleep(std::time::Duration::from_secs(8)); let _ = w.eval(SELFTEST_JS); });
                }
            }
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![app_info, save_file, encode_gif_native, selftest_report])
        .run(tauri::generate_context!())
        .expect("error while running DesignStudio");
}

#[cfg(test)]
mod tests {
    use super::safe_name;
    #[test]
    fn names_are_sanitised() {
        assert_eq!(safe_name("My%20Design.gif"), "My Design.gif");
        assert_eq!(safe_name("..%2F..%2Fetc%2Fpasswd"), "_.._etc_passwd");
        assert_eq!(safe_name("a:b*c?.png"), "a_b_c_.png");
        assert_eq!(safe_name(""), "untitled");
        assert_eq!(safe_name("%E2%9C%93 ok.json"), "✓ ok.json");
    }
}
