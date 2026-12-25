/**
 * DesignStudio — 3D inside Design (v3.38.0).
 * The separate 3D tab is gone: Design has a 2D | 3D switch next to Edit / Animate, and the 3D scene opens in the same
 * place with the same top bar, Edit / Animate, timeline, triggers and links. Internally the 3D view is still section
 * '3d' (this.view3d), so existing 3D code, exports and shortcuts keep working; Ctrl+Alt+1 = 2D, Ctrl+Alt+3 = 3D.
 * Also:
 *  - 3D object tool in the 2D tool palette: adds a primitive to the 3D scene and places it on the 2D canvas as a
 *    linked layer, without leaving 2D (double-click / the 3D object card adjust it in place).
 *  - “View & tools” card in the 3D panel: view presets (also Numpad 1 / 3 / 7 / 5 / 9), tone mapping,
 *    snap steps, place on the 2D canvas.
 *  - “Code · Rust (Bevy)” card for the selected 3D object, with Copy.
 */
'use strict';

(function patch3DMerge() {
  const P = StudioApp.prototype, setSec = P.setSection, bindSec = P.bindSections, panel = P.s3RenderPanel, snap = P.s3ToggleSnap;
  Object.defineProperty(P, 'view3d', { get() { return this.section === '3d'; }, configurable: true });

  P.bindSections = function (...a) {
    const r = bindSec.apply(this, a);
    this._dim = 'design';
    const designTab = document.querySelector('#section-switch [data-section="design"]');
    if (designTab) {
      designTab.title = 'Design: 2D canvas and 3D scene (Ctrl+Alt+1 = 2D, Ctrl+Alt+3 = 3D)';
      // coming back from Media / Handover reopens the view you left (2D or 3D)
      designTab.addEventListener('click', (e) => { e.stopImmediatePropagation(); this.setSection(this._dim || 'design'); }, true);
    }
    document.querySelectorAll('#dim-switch [data-dim]').forEach(b => b.addEventListener('click', () => this.setSection(b.dataset.dim)));
    const ins = document.getElementById('tool-3d-insert'); // capture: runs before the palette's setTool handler
    ins?.addEventListener('click', (e) => { e.stopImmediatePropagation(); this.d3InsertMenu(ins); }, true);
    this.d3SyncTabs();
    window.addEventListener('keydown', (e) => this.d3ViewKey(e));
    return r;
  };

  P.setSection = function (name) {
    if (name === '3d' || name === 'design') this._dim = name;
    const r = setSec.call(this, name);
    this.d3SyncTabs();
    return r;
  };

  P.s3ToggleSnap = function (...a) { const r = snap.apply(this, a); this.d3ApplySnap(); return r; };

  P.s3RenderPanel = function (...a) {
    const r = panel.apply(this, a);
    try { this.d3PanelExtras(); } catch (err) { console.warn('3D panel extras', err); }
    return r;
  };

  Object.assign(P, {
    /** Design tab stays selected for both views; the 2D | 3D switch shows which one is open. */
    d3SyncTabs() {
      const inDesign = this.section === 'design' || this.section === '3d';
      document.querySelectorAll('#section-switch [data-section]').forEach(b => {
        const on = b.dataset.section === 'design' ? inDesign : b.dataset.section === this.section;
        b.classList.toggle('active', on); b.setAttribute('aria-selected', String(on));
      });
      document.querySelectorAll('#dim-switch [data-dim]').forEach(b => { const on = b.dataset.dim === this.section; b.classList.toggle('active', on); b.setAttribute('aria-pressed', String(on)); });
    },

    // ------------------------------------------------------------------ 3D object on the 2D canvas
    d3InsertMenu(anchor) {
      const items = [['box', 'Box'], ['sphere', 'Sphere'], ['cylinder', 'Cylinder'], ['cone', 'Cone'], ['torus', 'Torus'], ['knot', 'Torus knot'], ['capsule', 'Capsule'], ['icosa', 'Icosahedron'], ['text', '3D text']];
      this.t3Popup(anchor, [{ head: '3D object on the canvas (linked)' }, ...items.map(([t, l]) => ({ label: l, run: () => this.d3Insert(t) })),
        '-', { label: 'Import 3D model…', run: () => { this.setSection('3d'); setTimeout(() => document.getElementById('s3-import')?.click(), 60); } },
        { label: 'Open the 3D scene', hint: 'Ctrl+Alt+3', run: () => this.setSection('3d') }]);
    },
    async d3Insert(type) {
      Utils.toast('Adding a 3D object…', '🧊', { duration: 1500 });
      if (!(await this.l3Boot?.())) { Utils.toast('The 3D engine could not start', '⚠️'); return; }
      const def = await this.s3Add(type);
      if (!def) return;
      const s3 = this.s3;
      const src = { kind: '3d', objId: def.id, aspect: 1, transparent: true, cam: { pos: s3.camera.position.toArray(), quat: s3.camera.quaternion.toArray(), fov: s3.camera.fov, target: s3.orbit.target.toArray() } };
      const c = this.lkRender3D(src, 1000, 1000);
      if (!c) { Utils.toast('Could not render the 3D object', '⚠️'); return; }
      this.lkPlaceInDesign(c, src, `${def.name} (3D)`);
    },
    d3PlaceSelection() {
      if (this.s3?.sel) this.lk3DToDesign?.(true); else this.lk3DToDesign?.(false);
    },

    // ------------------------------------------------------------------ view presets
    d3View(name) {
      const s3 = this.s3; if (!s3?.ready) return;
      const T = s3.L.THREE, tg = s3.orbit.target.clone(), dist = Math.max(0.5, s3.camera.position.distanceTo(tg));
      const dirs = { front: [0, 0, 1], back: [0, 0, -1], left: [-1, 0, 0], right: [1, 0, 0], top: [0, 1, 0.0001], bottom: [0, -1, 0.0001], persp: [0.62, 0.46, 0.64] };
      const d = dirs[name]; if (!d) return;
      const to = tg.clone().add(new T.Vector3(...d).normalize().multiplyScalar(dist)), from = s3.camera.position.clone(), t0 = performance.now();
      const step = (now) => {
        const k = Math.min(1, (now - t0) / 260), e = 1 - Math.pow(1 - k, 3);
        s3.camera.position.lerpVectors(from, to, e); s3.camera.lookAt(tg); s3.orbit.update(); s3.dirty = true;
        if (k < 1) requestAnimationFrame(step);
      };
      requestAnimationFrame(step);
    },
    d3ViewKey(e) {
      if (!this.view3d || !this.s3?.ready || this.s3.preview || e.ctrlKey || e.metaKey || e.altKey) return;
      const a = document.activeElement; if (a && (a.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(a.tagName))) return;
      const v = { Numpad1: e.shiftKey ? 'back' : 'front', Numpad3: e.shiftKey ? 'left' : 'right', Numpad7: e.shiftKey ? 'bottom' : 'top', Numpad5: 'persp', Numpad9: 'back' }[e.code];
      if (v) { e.preventDefault(); this.d3View(v); }
    },

    // ------------------------------------------------------------------ snap steps
    d3Snap() { const s = this.s3Scene().settings; return { move: +s.snapMove > 0 ? +s.snapMove : 0.25, rot: +s.snapRot > 0 ? +s.snapRot : 15, scale: +s.snapScale > 0 ? +s.snapScale : 0.1 }; },
    d3ApplySnap() {
      const s3 = this.s3; if (!s3?.gizmo) return;
      const st = this.d3Snap(), on = !!s3.snap;
      s3.gizmo.setTranslationSnap(on ? st.move : null); s3.gizmo.setRotationSnap(on ? st.rot * Scene3DCore.DEG : null); s3.gizmo.setScaleSnap(on ? st.scale : null);
      const b = document.getElementById('s3-snap'); if (b) b.title = `Snap (${st.move} · ${st.rot}° · ${st.scale}) — steps in the panel › View & tools`;
    },

    // ------------------------------------------------------------------ panel cards
    d3PanelExtras() {
      const pnl = document.getElementById('s3-panel');
      if (!pnl || this.s3?.preview || !this.model.scene3d) return;
      const s = this.s3Scene().settings, def = this.def3(this.s3.sel), st = this.d3Snap();
      const views = [['persp', '¾ Persp'], ['front', 'Front'], ['back', 'Back'], ['left', 'Left'], ['right', 'Right'], ['top', 'Top'], ['bottom', 'Bottom']];
      const tm = [['aces', 'Filmic (ACES)'], ['agx', 'AgX (natural)'], ['neutral', 'Neutral (product colours)'], ['linear', 'Linear'], ['none', 'None']];
      const row = (label, html) => `<div class="s3-prow"><label>${label}</label><div class="s3-pv">${html}</div></div>`;
      const card = document.createElement('div');
      card.className = 'md-card d3-tools';
      card.innerHTML = `<div class="md-card-title">View &amp; tools</div>
        <div class="d3-views" role="group" aria-label="View presets">${views.map(([k, l]) => `<button type="button" class="btn-ghost" data-d3v="${k}" title="${l} view${{ front: ' (Numpad 1)', right: ' (Numpad 3)', top: ' (Numpad 7)', persp: ' (Numpad 5)' }[k] || ''}">${l}</button>`).join('')}</div>
        ${def ? '' : row('Tone mapping', `<select data-d3="toneMapping" aria-label="Tone mapping">${tm.map(([k, l]) => `<option value="${k}"${(s.toneMapping || 'aces') === k ? ' selected' : ''}>${l}</option>`).join('')}</select>`)}
        ${row('Snap steps', `<div class="s3-xyz"><input type="number" data-d3="snapMove" min="0.01" step="0.05" value="${st.move}" aria-label="Move snap" title="Move step"><input type="number" data-d3="snapRot" min="1" step="1" value="${st.rot}" aria-label="Rotate snap in degrees" title="Rotate step (°)"><input type="number" data-d3="snapScale" min="0.01" step="0.05" value="${st.scale}" aria-label="Scale snap" title="Scale step"></div>`)}
        <div class="md-actions"><button type="button" class="btn-ghost" data-d3a="place" title="Show this on the 2D canvas — stays linked">${def ? 'Place object on 2D canvas' : 'Place view on 2D canvas'}</button><button type="button" class="btn-ghost" data-d3a="to2d" title="Back to the 2D canvas (Ctrl+Alt+1)">Go to 2D</button></div>`;
      pnl.prepend(card);
      card.querySelectorAll('[data-d3v]').forEach(b => b.addEventListener('click', () => this.d3View(b.dataset.d3v)));
      card.querySelectorAll('[data-d3]').forEach(inp => inp.addEventListener('change', () => {
        const k = inp.dataset.d3, sc = this.s3Scene().settings;
        if (k === 'toneMapping') { sc.toneMapping = inp.value; this.s3ApplySettings(); this.s3Commit('Tone mapping'); return; }
        const v = Number(inp.value); if (!(v > 0)) { inp.value = this.d3Snap()[{ snapMove: 'move', snapRot: 'rot', snapScale: 'scale' }[k]]; return; }
        sc[k] = v; this.d3ApplySnap(); this.s3Commit('Snap steps');
      }));
      card.querySelector('[data-d3a="place"]').addEventListener('click', () => this.d3PlaceSelection());
      card.querySelector('[data-d3a="to2d"]').addEventListener('click', () => this.setSection('design'));
      if (def) {
        const code = Exporters.rustBevy(def);
        const cc = document.createElement('div');
        cc.className = 'md-card d3-code';
        cc.innerHTML = `<div class="md-card-title">Code · Rust (Bevy) <button type="button" class="s3-link" data-d3a="copy">Copy</button></div><pre class="code-preview-block d3-rust"></pre>`;
        cc.querySelector('pre').textContent = code;
        cc.querySelector('[data-d3a="copy"]').addEventListener('click', async () => { const ok = await Utils.copyText(code); Utils.toast(ok ? 'Rust (Bevy) code copied' : 'Clipboard unavailable', ok ? '📋' : '⚠️'); });
        pnl.appendChild(cc);
      }
    }
  });
})();
