#!/usr/bin/env node
/**
 * DesignStudio — desktop app build (Tauri 2). Needs Rust + Node; on Windows also the WebView2 runtime (built in on
 * Windows 10/11) and the MSVC build tools; see desktop/README.md.
 *
 *   cd desktop && npm install      # once (Tauri CLI)
 *   npm run build                  # → installers in desktop/src-tauri/target/release/bundle/
 *   node tools/build-desktop.mjs --no-bundle   # just the app binary (faster)
 *   node tools/build-desktop.mjs --prepare     # only make desktop/dist (no Rust build)
 *
 * Steps: single-file build (tools/build.mjs) → desktop/dist/index.html with the security policy widened only for
 * Tauri's IPC (connect-src ipc: http://ipc.localhost) → version synced into tauri.conf.json / Cargo.toml →
 * icons generated from brand/icon-512.png when missing → `tauri build`.
 */
import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync, mkdirSync, existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DESK = path.join(ROOT, 'desktop'), TAURI = path.join(DESK, 'src-tauri');
const args = new Set(process.argv.slice(2));
const run = (cmd, a, cwd) => execFileSync(cmd, a, { cwd, stdio: 'inherit', shell: process.platform === 'win32' });

const version = /APP_VERSION = '([^']+)'/.exec(readFileSync(path.join(ROOT, 'js/core/version.js'), 'utf8'))[1];
run('node', [path.join('tools', 'build.mjs')], ROOT);
let html = readFileSync(path.join(ROOT, 'release', `DesignStudio-${version}.html`), 'utf8');
const before = html;
html = html.replace(/connect-src ([^;"]*)/, (m, list) => `connect-src ${list} ipc: http://ipc.localhost`);
if (html === before) throw new Error('CSP connect-src not found');
mkdirSync(path.join(DESK, 'dist'), { recursive: true });
writeFileSync(path.join(DESK, 'dist', 'index.html'), html);

const confPath = path.join(TAURI, 'tauri.conf.json'), conf = JSON.parse(readFileSync(confPath, 'utf8'));
if (conf.version !== version) { conf.version = version; writeFileSync(confPath, JSON.stringify(conf, null, 2) + '\n'); }
const cargoPath = path.join(TAURI, 'Cargo.toml');
writeFileSync(cargoPath, readFileSync(cargoPath, 'utf8').replace(/^version = "[^"]+"/m, `version = "${version}"`));
console.log(`desktop/dist/index.html ready (DesignStudio ${version})`);
if (args.has('--prepare')) process.exit(0);

if (!existsSync(path.join(TAURI, 'icons', 'icon.ico'))) run('npx', ['tauri', 'icon', path.join('..', 'brand', 'icon-512.png'), '-o', path.join('src-tauri', 'icons')], DESK);
run('npx', ['tauri', 'build', ...(args.has('--no-bundle') ? ['--no-bundle'] : []), ...(args.has('--dev') ? ['--debug'] : [])], DESK);
