# DesignStudio — desktop app (Tauri 2)

A native Windows / macOS / Linux app around the same single-file DesignStudio. It uses the system web view
(WebView2 on Windows), so the installer is small (~5–10 MB) and the app runs offline.

**Desktop extras:** a native app window with its own icon; exports and project saves open the native **Save as**
dialog and write the file directly; **GIF export runs in native Rust on all CPU cores** (same bytes as the browser). Drag-and-drop of files works as in the browser, and the Rust Media engine runs the
same way.

## Build on Windows (once per machine)

1. Install **Rust**: https://rustup.rs (default options, MSVC toolchain).
2. Install the **Visual Studio Build Tools** with *Desktop development with C++* (the Rust installer offers it).
3. Install **Node.js 20+**. WebView2 is already part of Windows 10 / 11.

## Build the installers

```bat
cd desktop
npm install
npm run build
```

The installers are written to `desktop\src-tauri\target\release\bundle\`:

- `msi\DesignStudio_<version>_x64_en-US.msi`
- `nsis\DesignStudio_<version>_x64-setup.exe`

`node tools\build-desktop.mjs --no-bundle` builds only the app (`desktop\src-tauri\target\release\designstudio.exe`).

**Without installing anything:** on GitHub, open Actions › **Desktop app** › *Run workflow*. It builds Windows,
macOS and Linux installers and attaches them to the run.

## How it is put together

| Part | What it is |
|---|---|
| `tools/build-desktop.mjs` | Single-file build → `desktop/dist/index.html` (security policy allows Tauri IPC only) → version sync → icons → `tauri build` |
| `src-tauri/src/lib.rs` | Window + commands: `save_file` (native Save as, file name sanitised), `encode_gif_native` (multi-core GIF export via `rust/ds-core`), `app_info` |
| `src-tauri/capabilities/default.json` | Permissions: core + save dialog only |
| `js/shell/desktop.js` | In the app: routes downloads to native save. It does nothing in a browser. |

**Self-test (debug build):** `DS_SELFTEST=1 src-tauri/target/debug/designstudio` prints one `DS_SELFTEST {…}` line:
desktop bridge, Rust engine, GIF export and 3D (WebGL) all checked inside the real app window.
