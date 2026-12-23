(function () {
  if (window.__igElectronBridgeInstalled) return;
  window.__igElectronBridgeInstalled = true;

  const SELECTEUR_START = 'button.btn-p[data-go="start"]';
  const SELECTEUR_OPEN = 'a[data-go="do-open"]';
  const SELECTEUR_APICHECK = 'button.btn-p[data-go="apicheck"]';
  const SELECTEUR_NEXT = 'button.btn-p[data-go="next"]';
  const SELECTEUR_NOTE = 'div.note';

  const STORAGE_WAIT_VERIFY_KEY = 'ig_wait_verify_v1';
  const STORAGE_NOTE_RELOAD_KEY = 'ig_note_reload_at_v1';
  const STORAGE_TARGET_RELOAD_KEY = 'ig_target_reload_at_v1';
  const STORAGE_OVERLAY_MIN_KEY = 'ig_overlay_min_v1';
  const OVERLAY_HOST_ID = 'ig-auto-overlay-host';

  const DELAI_MIN_MS = 500;
  const DELAI_NEXT_MS = 500;
  const DELAI_RESCAN_MS = 500;
  const DELAI_IG_ACTION_MS = 1000;
  const DELAI_APICHECK_MS = 5000;
  const DELAI_RELOAD_COOLDOWN_MS = 8000;
  const DELAI_VERIFICATION_APRES_START_MS = 750;

  const liensDejaOuverts = new Set();

  let enabled = true;
  let dernierClic = 0;
  let dernierClicNext = 0;
  let clicEnCours = false;
  let reloadEnCours = false;
  let igActionClicked = false;
  let igActionEnAttente = false;
  let apicheckClickedAt = 0;
  let attenteVerification = false;
  let rescanTimer = null;
  let pauseAbonnementsJusqua = 0;
  let verificationCommentairesApresStart = false;

  let overlayState = {
    enabled: true,
    clicks: 0,
    lastText: '—',
    logs: [],
    minimized: false
  };
  let overlayRefs = null;

  const bridge = window.igBridge || null;

  function heureCourante() {
    return new Date().toLocaleTimeString('fr-FR', { hour12: false });
  }

  function echapHtml(str = '') {
    return String(str)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  function lireAttenteVerification() {
    try {
      return sessionStorage.getItem(STORAGE_WAIT_VERIFY_KEY) === '1';
    } catch {
      return attenteVerification;
    }
  }

  function ecrireAttenteVerification(val) {
    attenteVerification = Boolean(val);
    try {
      if (attenteVerification) sessionStorage.setItem(STORAGE_WAIT_VERIFY_KEY, '1');
      else sessionStorage.removeItem(STORAGE_WAIT_VERIFY_KEY);
    } catch {}
  }

  function lireOverlayMinimise() {
    try {
      return sessionStorage.getItem(STORAGE_OVERLAY_MIN_KEY) === '1';
    } catch {
      return false;
    }
  }

  function ecrireOverlayMinimise(val) {
    overlayState.minimized = Boolean(val);
    try {
      if (overlayState.minimized) sessionStorage.setItem(STORAGE_OVERLAY_MIN_KEY, '1');
      else sessionStorage.removeItem(STORAGE_OVERLAY_MIN_KEY);
    } catch {}
  }

  function estVisible(el) {
    if (!el) return false;
    const style = window.getComputedStyle(el);
    return style.visibility !== 'hidden' && style.display !== 'none';
  }

  function normaliserTexte(str = '') {
    return str.replace(/\u00a0/g, ' ').replace(/\s+/g, ' ').trim().toLowerCase();
  }

  function normaliserLabel(str = '') {
    return str.replace(/[’']/g, "'").trim().toLowerCase();
  }

  function creerOverlayFlottant() {
    if (overlayRefs || !document.documentElement || document.getElementById(OVERLAY_HOST_ID)) return;

    const host = document.createElement('div');
    host.id = OVERLAY_HOST_ID;
    host.style.cssText = 'position:fixed;inset:0;pointer-events:none;z-index:2147483647;';

    const shadow = host.attachShadow({ mode: 'open' });
    shadow.innerHTML = `
      <style>
        .panel { position:fixed;right:14px;bottom:14px;width:320px;max-width:calc(100vw - 28px);background:rgba(15,23,42,0.94);color:#e2e8f0;border:1px solid rgba(148,163,184,0.35);border-radius:10px;box-shadow:0 10px 30px rgba(0,0,0,0.45);font:12px/1.35 ui-monospace,SFMono-Regular,Menlo,Monaco,Consolas,monospace;pointer-events:auto;backdrop-filter:blur(6px);overflow:hidden; }
        .panel.min .body, .panel.min .meta { display:none; }
        .header { display:flex;align-items:center;justify-content:space-between;gap:6px;padding:7px 10px;background:rgba(30,41,59,0.95);border-bottom:1px solid rgba(148,163,184,0.2);cursor:grab;user-select:none; }
        .header:active { cursor:grabbing; }
        .title { display:flex;align-items:center;gap:6px;font-weight:700;font-size:11px;white-space:nowrap; }
        .dot { width:8px;height:8px;border-radius:50%;background:#22c55e; }
        .dot.off { background:#ef4444; }
        .actions { display:flex;gap:4px; }
        button { all:unset;cursor:pointer;padding:2px 6px;border-radius:5px;background:rgba(51,65,85,0.9);color:#f8fafc;font-size:10px;border:1px solid rgba(148,163,184,0.25); }
        button:hover { background:rgba(71,85,105,0.95); }
        .meta { display:flex;justify-content:space-between;padding:5px 10px;font-size:10px;color:#94a3b8;border-bottom:1px solid rgba(148,163,184,0.15);gap:8px; }
        .meta span { overflow:hidden;text-overflow:ellipsis;white-space:nowrap; }
        .body { max-height:190px;overflow-y:auto;padding:6px 10px;display:flex;flex-direction:column;gap:4px; }
        .row { display:flex;gap:6px;font-size:11px;word-break:break-word; }
        .time { color:#38bdf8;flex:0 0 auto; }
        .empty { color:#64748b;font-style:italic;font-size:11px; }
      </style>
      <div class="panel" id="panel">
        <div class="header" id="header">
          <div class="title"><span class="dot" id="dot"></span><span id="statusText">AUTO ACTIF</span></div>
          <div class="actions">
            <button type="button" id="btnToggle">Pause</button>
            <button type="button" id="btnClear">Vider</button>
            <button type="button" id="btnMin">_</button>
          </div>
        </div>
        <div class="meta"><span id="clicksText">Clics: 0</span><span id="lastText">Dernier: —</span></div>
        <div class="body" id="logsBody"></div>
      </div>
    `;

    (document.body || document.documentElement).appendChild(host);

    const panel = shadow.getElementById('panel');
    const header = shadow.getElementById('header');
    const dot = shadow.getElementById('dot');
    const statusText = shadow.getElementById('statusText');
    const clicksText = shadow.getElementById('clicksText');
    const lastText = shadow.getElementById('lastText');
    const logsBody = shadow.getElementById('logsBody');
    const btnToggle = shadow.getElementById('btnToggle');
    const btnClear = shadow.getElementById('btnClear');
    const btnMin = shadow.getElementById('btnMin');

    overlayState.minimized = lireOverlayMinimise();

    let dragging = false;
    let offsetX = 0;
    let offsetY = 0;

    header.addEventListener('mousedown', (e) => {
      if (e.target.tagName === 'BUTTON') return;
      dragging = true;
      const rect = panel.getBoundingClientRect();
      offsetX = e.clientX - rect.left;
      offsetY = e.clientY - rect.top;
      panel.style.right = 'auto';
      panel.style.bottom = 'auto';
      panel.style.left = `${rect.left}px`;
      panel.style.top = `${rect.top}px`;
    });

    window.addEventListener('mousemove', (e) => {
      if (!dragging) return;
      const maxX = Math.max(0, window.innerWidth - panel.offsetWidth);
      const maxY = Math.max(0, window.innerHeight - panel.offsetHeight);
      panel.style.left = `${Math.min(maxX, Math.max(0, e.clientX - offsetX))}px`;
      panel.style.top = `${Math.min(maxY, Math.max(0, e.clientY - offsetY))}px`;
    });

    window.addEventListener('mouseup', () => { dragging = false; });

    btnToggle.addEventListener('click', async () => {
      const next = !enabled;
      enabled = next;
      overlayState.enabled = next;
      rendreOverlay();
      if (enabled) verifierEtCliquer();
      else if (rescanTimer) { clearTimeout(rescanTimer); rescanTimer = null; }
      if (bridge?.setState) await bridge.setState({ enabled: next });
    });

    btnClear.addEventListener('click', async () => {
      overlayState.logs = [];
      overlayState.clicks = 0;
      overlayState.lastText = '—';
      rendreOverlay();
      if (bridge?.setState) await bridge.setState({ clicks: 0, lastText: '—', logs: [] });
    });

    btnMin.addEventListener('click', () => {
      ecrireOverlayMinimise(!overlayState.minimized);
      rendreOverlay();
    });

    overlayRefs = { panel, dot, statusText, clicksText, lastText, logsBody, btnToggle, btnMin };
    rendreOverlay();
  }

  function rendreOverlay() {
    if (!overlayRefs) creerOverlayFlottant();
    if (!overlayRefs) return;

    const { panel, dot, statusText, clicksText, lastText, logsBody, btnToggle, btnMin } = overlayRefs;
    panel.classList.toggle('min', Boolean(overlayState.minimized));
    btnMin.textContent = overlayState.minimized ? '+' : '_';
    dot.classList.toggle('off', !overlayState.enabled);
    statusText.textContent = overlayState.enabled ? 'AUTO ACTIF' : 'EN PAUSE';
    btnToggle.textContent = overlayState.enabled ? 'Pause' : 'Reprendre';
    clicksText.textContent = `Clics: ${overlayState.clicks || 0}`;
    lastText.textContent = `Dernier: ${overlayState.lastText || '—'}`;

    const items = [...(overlayState.logs || [])].reverse().slice(0, 25);
    if (!items.length) {
      logsBody.innerHTML = `<div class="empty">Aucun log pour l'instant</div>`;
      return;
    }
    logsBody.innerHTML = items
      .map(entry => `<div class="row"><span class="time">${echapHtml(entry.time || '')}</span><span class="msg">${echapHtml(entry.msg || '')}</span></div>`)
      .join('');
    logsBody.scrollTop = 0;
  }

  async function ajouterLog(msg, extra = {}) {
    const entry = { time: heureCourante(), msg };
    const nextClicks = extra.incClick ? (overlayState.clicks || 0) + 1 : (overlayState.clicks || 0);
    const nextLastText = extra.lastText ?? overlayState.lastText;
    overlayState = {
      ...overlayState,
      clicks: nextClicks,
      lastText: nextLastText,
      logs: [...(overlayState.logs || []), entry].slice(-40)
    };
    rendreOverlay();

    if (bridge?.appendLog) {
      try {
        const updated = await bridge.appendLog({
          entry,
          incClick: Boolean(extra.incClick),
          lastText: extra.lastText ?? null
        });
        if (updated) {
          overlayState = { ...overlayState, ...updated };
          enabled = Boolean(overlayState.enabled);
          rendreOverlay();
        }
      } catch {}
    }
  }

  function planifierRedetection(delai = DELAI_RESCAN_MS) {
    if (!enabled || reloadEnCours) return;
    if (rescanTimer) clearTimeout(rescanTimer);
    rescanTimer = setTimeout(() => {
      rescanTimer = null;
      verifierEtCliquer();
    }, delai);
  }

  function simulerClicSouris(el) {
    const rect = el.getBoundingClientRect();
    if (rect.width === 0 || rect.height === 0) return;

    const clientX = rect.left + rect.width / 2 + (Math.random() - 0.5) * Math.min(10, rect.width * 0.3);
    const clientY = rect.top + rect.height / 2 + (Math.random() - 0.5) * Math.min(6, rect.height * 0.3);
    const opts = {
      bubbles: true, cancelable: true, view: window,
      clientX, clientY, screenX: window.screenX + clientX, screenY: window.screenY + clientY,
      button: 0, buttons: 1
    };

    el.dispatchEvent(new PointerEvent('pointerover', { ...opts, pointerId: 1, pointerType: 'mouse' }));
    el.dispatchEvent(new MouseEvent('mouseover', opts));
    el.dispatchEvent(new MouseEvent('mousemove', opts));
    el.dispatchEvent(new PointerEvent('pointerdown', { ...opts, pointerId: 1, pointerType: 'mouse', isPrimary: true }));
    el.dispatchEvent(new MouseEvent('mousedown', opts));
    if (typeof el.focus === 'function') el.focus({ preventScroll: true });
    el.dispatchEvent(new PointerEvent('pointerup', { ...opts, buttons: 0, pointerId: 1, pointerType: 'mouse', isPrimary: true }));
    el.dispatchEvent(new MouseEvent('mouseup', { ...opts, buttons: 0 }));
    el.dispatchEvent(new MouseEvent('click', { ...opts, buttons: 0 }));
  }

  function lancerClicDiffere(el, onDone, rescanDelay = DELAI_RESCAN_MS) {
    clicEnCours = true;
    el.scrollIntoView({ behavior: 'instant', block: 'center' });
    requestAnimationFrame(() => {
      try {
        simulerClicSouris(el);
        if (onDone) onDone();
      } finally {
        setTimeout(() => {
          clicEnCours = false;
          planifierRedetection(rescanDelay);
        }, 150);
      }
    });
  }

  function verifierNoteDejaPrise() {
    if (reloadEnCours) return false;
    const note = [...document.querySelectorAll(SELECTEUR_NOTE)]
      .find(n => estVisible(n) && normaliserTexte(n.textContent || '').includes('vous avez déjà pris cette tâche'));
    if (!note) return false;

    const now = Date.now();
    let lastReload = 0;
    try { lastReload = Number(sessionStorage.getItem(STORAGE_NOTE_RELOAD_KEY) || '0'); } catch {}
    if (now - lastReload < DELAI_RELOAD_COOLDOWN_MS) return true;

    reloadEnCours = true;
    if (rescanTimer) clearTimeout(rescanTimer);
    try { sessionStorage.setItem(STORAGE_NOTE_RELOAD_KEY, String(now)); } catch {}
    ecrireAttenteVerification(false);
    liensDejaOuverts.clear();

    ajouterLog('Note détectée ("déjà prise") — rafraîchissement...', { lastText: 'Reload (tâche déjà prise)' })
      .finally(() => setTimeout(() => location.reload(), 250));
    return true;
  }

  function tachesDisponiblesUniquementCommentaires() {
    if (!location.hostname.endsWith('pr.social')) return false;
    const donnees = document.querySelector('#cab-data');
    if (!donnees?.textContent) return null;
    try {
      const rows = JSON.parse(donnees.textContent)?.page?.list?.rows;
      if (!Array.isArray(rows)) return null;
      const visibles = [...document.querySelectorAll('button.trow[data-row]')]
        .filter(b => estVisible(b) && b.getClientRects().length > 0);
      if (!visibles.length) return null;
      const byId = new Map(rows.map(r => [String(r?.id), r]));
      const dispo = visibles.map(b => byId.get(String(b.getAttribute('data-row'))));
      if (dispo.some(r => !r)) return null;
      return dispo.every(r => Number(r?.left) > 0 && r?.platform === 'instagram' && r?.action === 'comment_custom');
    } catch {
      return null;
    }
  }

  function verifierCommentairesUniquement() {
    const onlyComments = tachesDisponiblesUniquementCommentaires();
    if (onlyComments === null) {
      try { return sessionStorage.getItem(STORAGE_TARGET_RELOAD_KEY) === '1'; } catch { return false; }
    }
    if (!onlyComments) {
      try { sessionStorage.removeItem(STORAGE_TARGET_RELOAD_KEY); } catch {}
      return false;
    }
    if (reloadEnCours) return true;
    try {
      if (sessionStorage.getItem(STORAGE_TARGET_RELOAD_KEY) === '1') return true;
      sessionStorage.setItem(STORAGE_TARGET_RELOAD_KEY, '1');
    } catch { return true; }

    reloadEnCours = true;
    if (rescanTimer) clearTimeout(rescanTimer);
    ecrireAttenteVerification(false);
    liensDejaOuverts.clear();
    ajouterLog('Seules des tâches de commentaire sont disponibles — rafraîchissement', {
      lastText: 'Reload (tâches commentaires uniquement)'
    });
    location.reload();
    return true;
  }

  function verifierPauseAbonnements() {
    if (!location.hostname.endsWith('pr.social')) return false;
    for (const ind of document.querySelectorAll('.pz-r')) {
      if (!estVisible(ind)) continue;
      if (!normaliserTexte(ind.textContent || '').includes('limite horaire atteinte')) continue;
      const until = Number(ind.querySelector('[data-until]')?.getAttribute('data-until') || '0');
      if (!until || until <= Date.now()) continue;
      if (pauseAbonnementsJusqua !== until) {
        pauseAbonnementsJusqua = until;
        if (rescanTimer) clearTimeout(rescanTimer);
        rescanTimer = setTimeout(() => {
          rescanTimer = null;
          pauseAbonnementsJusqua = 0;
          verifierEtCliquer();
        }, Math.max(1000, until - Date.now() + 250));
        ajouterLog('Pause abonnements détectée — reprise auto', { lastText: 'Pause abonnements' });
      }
      return true;
    }
    pauseAbonnementsJusqua = 0;
    return false;
  }

  function trouverActionInstagram() {
    for (const svg of document.querySelectorAll('svg[role="img"]')) {
      const label = normaliserLabel(svg.getAttribute('aria-label') || svg.querySelector('title')?.textContent || '');
      if (label === "j'aime" || label === 'like') {
        const btn = svg.closest('button') || svg.closest('[role="button"]') || svg;
        if (estVisible(btn)) return { el: btn, label: 'J’aime' };
      }
    }
    for (const el of document.querySelectorAll('div._ap3a._aaco._aacw._aad6._aade[dir="auto"]')) {
      if ((el.textContent || '').trim() === 'Suivre' && estVisible(el)) {
        return { el: el.closest('button') || el.closest('[role="button"]') || el, label: 'Suivre' };
      }
    }
    return null;
  }

  function verifierInstagramAction() {
    if (!enabled || igActionClicked || igActionEnAttente || clicEnCours) return;
    if (!location.hostname.includes('instagram.com')) return;
    const action = trouverActionInstagram();
    if (!action) return;

    igActionEnAttente = true;
    action.el.scrollIntoView({ behavior: 'instant', block: 'center' });
    setTimeout(() => {
      igActionEnAttente = false;
      if (!enabled || igActionClicked || clicEnCours) return;
      const current = trouverActionInstagram();
      if (!current) return;

      igActionClicked = true;
      lancerClicDiffere(current.el, () => {
        ajouterLog(`Clic Instagram : "${current.label}" (retour 1s, fermeture 10s)`, {
          incClick: true,
          lastText: current.label
        });
        bridge?.notifyFollowClicked?.({ label: current.label });
      });
    }, DELAI_IG_ACTION_MS);
  }

  function verifierEtCliquer() {
    if (!enabled || clicEnCours || reloadEnCours || verificationCommentairesApresStart) return;
    if (location.hostname.includes('instagram.com')) {
      verifierInstagramAction();
      return;
    }
    if (verifierPauseAbonnements() || verifierNoteDejaPrise()) return;

    const now = Date.now();
    const waitVerify = lireAttenteVerification();

    const btnNext = document.querySelector(SELECTEUR_NEXT);
    if (!waitVerify && btnNext && !btnNext.disabled && estVisible(btnNext) && now - dernierClicNext >= DELAI_NEXT_MS) {
      dernierClicNext = now;
      dernierClic = now;
      liensDejaOuverts.clear();
      const texte = (btnNext.textContent || '').trim();
      lancerClicDiffere(btnNext, () => ajouterLog(`Clic Next : ${texte || 'Tâche suivante'}`, {
        incClick: true, lastText: texte || 'Tâche suivante'
      }));
      return;
    }

    const btnApiCheck = document.querySelector(SELECTEUR_APICHECK);
    if (btnApiCheck && !btnApiCheck.disabled && estVisible(btnApiCheck) && now - apicheckClickedAt >= DELAI_APICHECK_MS) {
      dernierClic = now;
      apicheckClickedAt = now;
      ecrireAttenteVerification(false);
      const texte = (btnApiCheck.textContent || '').trim();
      lancerClicDiffere(btnApiCheck, () => ajouterLog(`Clic ApiCheck : ${texte || 'Vérifier'}`, {
        incClick: true, lastText: texte || 'Vérifier'
      }));
      return;
    }

    if (waitVerify) { planifierRedetection(DELAI_RESCAN_MS); return; }
    if (now - dernierClic < DELAI_MIN_MS) { planifierRedetection(DELAI_RESCAN_MS); return; }

    const btnStart = document.querySelector(SELECTEUR_START);
    if (btnStart && !btnStart.disabled && estVisible(btnStart)) {
      dernierClic = now;
      const texte = (btnStart.textContent || '').trim();
      verificationCommentairesApresStart = true;
      lancerClicDiffere(btnStart, () => {
        ajouterLog(`Clic Start : ${texte || 'bouton'}`, { incClick: true, lastText: texte || '—' });
        setTimeout(() => {
          verificationCommentairesApresStart = false;
          if (!enabled || reloadEnCours) return;
          if (verifierCommentairesUniquement()) return;
          verifierEtCliquer();
        }, DELAI_VERIFICATION_APRES_START_MS);
      });
      return;
    }

    const linkOpen = document.querySelector(SELECTEUR_OPEN);
    if (linkOpen && estVisible(linkOpen)) {
      const href = linkOpen.getAttribute('href') || '';
      if (!href || liensDejaOuverts.has(href)) { planifierRedetection(DELAI_RESCAN_MS); return; }
      liensDejaOuverts.add(href);
      dernierClic = now;
      ecrireAttenteVerification(true);
      lancerClicDiffere(linkOpen, () => ajouterLog(`Clic Open : ${href}`, { incClick: true, lastText: href }));
      return;
    }

    planifierRedetection(DELAI_RESCAN_MS);
  }

  creerOverlayFlottant();

  (async () => {
    if (bridge?.getState) {
      try {
        const state = await bridge.getState();
        if (state) {
          enabled = Boolean(state.enabled);
          overlayState = { ...overlayState, ...state, minimized: lireOverlayMinimise() };
          rendreOverlay();
        }
      } catch {}
    }
    bridge?.onStateChanged?.((nextState) => {
      if (!nextState) return;
      enabled = Boolean(nextState.enabled);
      overlayState = { ...overlayState, ...nextState, minimized: overlayState.minimized };
      rendreOverlay();
      if (enabled) verifierEtCliquer();
    });
    verifierEtCliquer();
  })();

  document.addEventListener('visibilitychange', () => {
    if (!document.hidden) setTimeout(verifierEtCliquer, 250);
  });
  window.addEventListener('focus', () => setTimeout(verifierEtCliquer, 250));

  new MutationObserver(() => verifierEtCliquer()).observe(document.body || document.documentElement, {
    childList: true,
    subtree: true,
    attributes: true,
    attributeFilter: ['disabled', 'class', 'style']
  });
})();