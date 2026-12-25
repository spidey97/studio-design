// Usage: node tests/click-audit.js [app-url] [contexts,comma,separated]   → tests/click-audit.json (bugs, dead clicks, unlabeled icons)
// Click audit: every visible clickable in each app state, clicked one at a time on a fresh page.
// Reports page errors, clicks with no visible effect, and icon / label problems.
const { chromium } = require('playwright');
const fs = require('fs');
const APP = process.argv[2] || require('url').pathToFileURL(require('path').join(__dirname, '..', 'index.html')).href;
const ONLY = process.argv[3] ? process.argv[3].split(',') : null;
const SETUP = {
  'design-empty': async (p) => { await p.evaluate(() => { studioApp.model.select([]); studioApp.selectionChanged(); }); },
  'design-rect': async (p) => { await p.evaluate(() => { const M = studioApp.model, e = new StudioElement('rect', 100, 100, 200, 120); e.fills = [{ type: 'solid', color: '#3a8bff', opacity: 1, visible: true }]; e.effects = [{ type: 'dropShadow', x: 0, y: 4, blur: 12, spread: 0, color: 'rgba(0,0,0,.25)', visible: true }]; e.strokes = [{ color: '#ffffff', width: 2, align: 'center', visible: true }]; M.insertElement(e, null); M.select([e.id]); studioApp.commit(); studioApp.selectionChanged(); }); },
  'design-text': async (p) => { await p.evaluate(() => { const M = studioApp.model; const t = M.elements.find(e => e.type === 'text'); M.select([t.id]); studioApp.selectionChanged(); }); },
  'design-frame': async (p) => { await p.evaluate(() => { const M = studioApp.model; M.select([M.roots()[0].id]); studioApp.selectionChanged(); }); },
  'design-multi': async (p) => { await p.evaluate(() => { const M = studioApp.model; M.select(M.elements.filter(e => e.parentId).slice(0, 3).map(e => e.id)); studioApp.selectionChanged(); }); },
  'prototype': async (p) => { await SETUP['design-text'](p); await p.click('.panel-tab-btn[data-tab="prototype"]'); },
  'inspect': async (p) => { await SETUP['design-text'](p); await p.click('.panel-tab-btn[data-tab="inspect"]'); },
  'animate': async (p) => { await SETUP['design-text'](p); await p.click('#mode-switch [data-mode="animate"]'); },
  '3d': async (p) => { await p.click('#dim-switch [data-dim="3d"]'); await p.waitForFunction(() => studioApp.s3?.ready, null, { timeout: 30000 }); },
  '3d-object': async (p) => { await SETUP['3d'](p); await p.evaluate(async () => { const d = studioApp.model.scene3d.objects.find(o => !Scene3DCore.isLight(o.type)); studioApp.s3Select(d.id); studioApp.s3RenderPanel(); }); },
  'media': async (p) => { await p.click('#section-switch [data-section="media"]'); await p.setInputFiles('#md-file', require('path').join(__dirname, 'fixtures', 'load-120f.gif')); await p.waitForFunction(() => studioApp.mediaHasClip?.(), null, { timeout: 15000 }); await p.waitForTimeout(300); },
  'trigger-open': async (p) => { await SETUP['design-text'](p); await p.click('.panel-tab-btn[data-tab="prototype"]'); await p.click('.trg-new'); await p.waitForTimeout(200); await p.evaluate(() => { const s = document.querySelector('.trg-card.open [data-f="addAction"]'); s.value = 'playAnimation'; s.dispatchEvent(new Event('change')); }); await p.waitForTimeout(200); await p.click('.trg-card.open [data-f="addCond"]').catch(() => {}); },
  'auto-layout': async (p) => { await p.evaluate(() => { const M = studioApp.model; const f = M.roots()[0]; M.select([f.id]); studioApp.selectionChanged(); }); await p.keyboard.press('Shift+A'); await p.waitForTimeout(300); },
  'animate-keyed': async (p) => { await SETUP['design-text'](p); await p.click('#mode-switch [data-mode="animate"]'); await p.evaluate(() => { const A = studioApp, M = A.model, el = M.getElementById([...M.selectedIds][0]); M.setKeyframe(el.id, 'x', 0, el.x); M.setKeyframe(el.id, 'x', 1, el.x + 100); A.commit(); A.renderTimeline?.(); }); await p.waitForTimeout(200); },
  'handover': async (p) => { await p.evaluate(() => { const M = studioApp.model; M.select(M.roots().map(r => r.id)); studioApp.selectionChanged(); const h = studioApp.hoCommit(M.roots(), { title: 'qa' }); studioApp.setSection('handover'); if (h) studioApp.hoOpen(h.id); }); await p.waitForTimeout(400); },
  'menus': async (p) => {}
};
const SKIP = /Delete|Remove|Reset|Clear all|Revert|Uninstall|Sign out|Factory/i; // destructive: clicked but judged separately
async function boot(b) {
  const ctx = await b.newContext({ viewport: { width: 1440, height: 900 }, acceptDownloads: true });
  const p = await ctx.newPage(); const errs = [];
  p.on('pageerror', e => errs.push('pageerror: ' + e.message)); p.on('console', m => { if (m.type() === 'error') errs.push('console: ' + m.text().slice(0, 200)); });
  p.on('dialog', d => d.dismiss().catch(() => {}));
  let downloads = 0; p.on('download', () => { downloads++; });
  await p.goto(APP); await p.waitForFunction(() => window.studioApp && studioApp.model); await p.waitForTimeout(300);
  await p.evaluate(() => { const w = document.getElementById('welcome-screen'); if (w) w.style.display = 'none'; document.querySelectorAll('.ds-dialog-overlay').forEach(x => x.remove()); });
  return { ctx, p, errs, dl: () => downloads };
}
const COLLECT = `(() => {
  const sel = 'button, [role=button], [role=tab], [role=menuitem], .tool-btn, .panel-tab-btn, .dropdown-item, select, input[type=checkbox], input[type=radio], [data-action], [data-act], [data-add]';
  const vis = (e) => { const r = e.getBoundingClientRect(); if (r.width < 2 || r.height < 2 || r.bottom < 0 || r.right < 0 || r.top > innerHeight || r.left > innerWidth) return false; const s = getComputedStyle(e); return s.visibility !== 'hidden' && s.display !== 'none' && +s.opacity > 0.05 && !e.closest('[hidden]'); };
  const path = (e) => { const parts = []; for (let n = e; n && n.nodeType === 1 && n !== document.body; n = n.parentElement) { if (n.id && !/^el_|^trg|^o3_/.test(n.id)) { parts.unshift('#' + CSS.escape(n.id)); break; } let i = 1, s = n; while ((s = s.previousElementSibling)) if (s.tagName === n.tagName) i++; parts.unshift(n.tagName.toLowerCase() + ':nth-of-type(' + i + ')'); } return parts.join(' > '); };
  const out = [], seen = new Set();
  for (const e of document.querySelectorAll(sel)) {
    if (!vis(e) || e.disabled || e.getAttribute('aria-disabled') === 'true' || e.closest('.top-dropdown:not(.open)')) continue;
    const t = e.closest('button, [role=button], select, input, .dropdown-item, .tool-btn') || e; if (seen.has(t)) continue; seen.add(t);
    const name = (t.getAttribute('aria-label') || t.title || t.textContent || t.value || '').trim().replace(/\\s+/g, ' ').slice(0, 60);
    const svg = t.querySelector('svg'); const svgEmpty = svg && !svg.querySelector('path,rect,circle,line,polygon,polyline,ellipse,use,g');
    out.push({ path: path(t), tag: t.tagName.toLowerCase(), type: t.type || '', name, noName: !name, svgEmpty: !!svgEmpty });
  }
  return out;
})()`;
const PROBE = `(path) => { const e = document.querySelector(path); if (!e) return null; window.__mut = 0; window.__mo?.disconnect(); window.__mo = new MutationObserver(l => { for (const m of l) { const t = m.target.nodeType === 1 ? m.target : m.target.parentElement; if (!t || t.id === 'md-export-menu' || t.closest('#status-bar, footer, .status-bar, #toast-container, .ruler, #s3-rulers, .dg-panel') || (m.type === 'attributes' && ['style', 'aria-describedby'].includes(m.attributeName) && t.closest('#center-viewport, #s3-view'))) continue; window.__mut++; window.__muts = (window.__muts || []); if (window.__muts.length < 5) window.__muts.push((t.id || t.className || t.tagName) + ':' + m.type + ':' + (m.attributeName || '')); } }); window.__mo.observe(document.body, { subtree: true, childList: true, attributes: true, characterData: true });
  const A = studioApp; window.__before = { h: A.model.history?.length, sec: A.section, mode: A.uiMode, tool: A.tool || A.currentTool, sel: [...A.model.selectedIds].join(), js: JSON.stringify(A.model.toJSON ? A.model.toJSON() : {}).length, r: A.__renders || 0, focus: document.activeElement }; return true; }`;
const AFTER = `() => { const A = studioApp, b = window.__before; window.__mo?.disconnect(); return { mut: window.__mut, model: A.model.history?.length !== b.h || JSON.stringify(A.model.toJSON ? A.model.toJSON() : {}).length !== b.js, sec: A.section !== b.sec, mode: A.uiMode !== b.mode, sel: [...A.model.selectedIds].join() !== b.sel, dialog: !!document.querySelector('.ds-dialog-overlay, .modal-overlay:not([hidden]), [role=dialog]:not([hidden])'), toast: !!document.querySelector('.toast'), focus: document.activeElement !== b.focus }; }`;
(async () => {
  const b = await chromium.launch();
  const report = { contexts: {}, bugs: [], dead: [], icons: [], tested: 0 };
  const seenPaths = new Set(process.argv[4] ? JSON.parse(fs.readFileSync(process.argv[4])) : []);
  for (const [name, setup] of Object.entries(SETUP)) {
    if (ONLY && !ONLY.includes(name)) continue;
    let s = await boot(b); await setup(s.p);
    let list = [];
    if (name === 'menus') {
      for (const m of await s.p.$$eval('.menu-bar [data-menu], .menu-bar .menu-btn', els => els.map(e => e.textContent.trim()))) {
        await s.p.evaluate(() => document.querySelectorAll('.top-dropdown.open').forEach(d => d.classList.remove('open')));
        await s.p.click(`.menu-bar .menu-btn:has-text("${m}")`).catch(() => {});
        list.push(...(await s.p.evaluate(COLLECT)).filter(x => x.path.includes('dropdown')).map(x => ({ ...x, menu: m })));
      }
    } else list = await s.p.evaluate(COLLECT);
    await s.ctx.close();
    list = list.filter(x => { const k = (x.menu || '') + x.path + '|' + x.name; if (seenPaths.has(k)) return false; seenPaths.add(k); return true; });
    report.contexts[name] = list.length; report.tested += list.length;
    for (const it of list) if (it.noName || it.svgEmpty) report.icons.push({ ctx: name, ...it });
    for (const it of list) {
      s = await boot(b);
      try {
        await setup(s.p);
        if (it.menu) await s.p.click(`.menu-bar .menu-btn:has-text("${it.menu}")`);
        const ok = await s.p.evaluate(eval(PROBE), it.path); if (!ok) { await s.ctx.close(); continue; }
        const loc = s.p.locator(it.path).first();
        if (it.tag === 'select') { const vals = await loc.evaluate(e => [...e.options].map(o => o.value)); const cur = await loc.inputValue(); const nv = vals.find(v => v !== cur); if (nv !== undefined) await loc.selectOption(nv); }
        else await loc.click({ timeout: 3000 });
        await s.p.waitForTimeout(350);
        const fx = await s.p.evaluate(eval(AFTER));
        const any = fx.mut > 0 || fx.model || fx.sec || fx.mode || fx.sel || fx.dialog || s.dl() > 0;
        (report.all ||= []).push({ ctx: name, name: it.name, fx, muts: await s.p.evaluate(() => window.__muts || []) });
        if (s.errs.length) report.bugs.push({ ctx: name, name: it.name, path: it.path, menu: it.menu, errors: s.errs.slice(0, 3) });
        else if (!any) report.dead.push({ ctx: name, name: it.name, path: it.path, menu: it.menu });
      } catch (e) { report.bugs.push({ ctx: name, name: it.name, path: it.path, menu: it.menu, errors: ['click failed: ' + String(e.message).split('\n')[0].slice(0, 160)], soft: true }); }
      await s.ctx.close();
    }
    fs.writeFileSync(process.env.OUT || require('path').join(__dirname, 'click-audit.json'), JSON.stringify(report, null, 1));
    console.log(name, list.length, 'clickables · bugs', report.bugs.length, '· dead', report.dead.length);
  }
  await b.close();
})();
