/* Team tasks: one shared Markdown file on Google Drive, read and written with the Drive API.
   Signing in uses Google Identity Services (access token, scope drive.file: only files the user
   picks with the Google Picker). Nothing leaves the browser except calls to Google. */
'use strict';
(() => {
  const SCOPE = 'https://www.googleapis.com/auth/drive.file';
  const STORE = { token: 'team.token.v1', file: 'team.file.v1', cache: 'team.cache.v1', person: 'team.person.v1' };
  const { parse, apply, taskKey } = window.TeamModel;
  const $ = id => document.getElementById(id);

  const S = {
    token: null, tokenExp: 0, file: null, text: null, at: 0,
    tab: 'open', sub: null, editing: null, addPrio: 1, editPrio: 1,
    // Person filter: null all, '' nobody assigned, else initials. Remembered on this device.
    person: null, addPeople: [], editPeople: [], people: [],
    queue: Promise.resolve(), waiting: [], loading: false,
    // Changes queued but not yet saved, and the last text this page saved (see readFile).
    unsaved: [], written: null,
  };
  let tokenClient = null, pickerReady = null;

  /* ---------- storage ---------- */
  const read = (k, store = localStorage) => { try { return JSON.parse(store.getItem(k) || 'null'); } catch { return null; } };
  const write = (k, v, store = localStorage) => { try { v == null ? store.removeItem(k) : store.setItem(k, JSON.stringify(v)); } catch { /* storage is a convenience only */ } };

  /* ---------- rendering ---------- */
  const HUES = [2, 22, 38, 95, 140, 165, 190, 212, 235, 262, 292, 328];
  const hash = s => [...s].reduce((h, c) => (h * 31 + c.charCodeAt(0)) >>> 0, 0);
  function contrast(h, s, l) {
    s /= 100; l /= 100; const a = s * Math.min(l, 1 - l);
    const f = n => { const k = (n + h / 30) % 12; return l - a * Math.max(-1, Math.min(k - 3, Math.min(9 - k, 1))); };
    const lin = c => c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
    return 1.05 / (0.2126 * lin(f(0)) + 0.7152 * lin(f(8)) + 0.0722 * lin(f(4)) + 0.05);
  }
  function color(name) { const h = HUES[hash(name.toLowerCase()) % HUES.length]; let l = 44; while (l > 18 && contrast(h, 72, l) < 4.5) l--; return `hsl(${h},72%,${l}%)`; }
  const PERSON_COLORS = ['#1F5FBF', '#B23A48', '#2E7D32', '#7B3FA0', '#A15C00', '#00796B'];
  const personColor = name => {
    const i = S.people.findIndex(p => p.toLowerCase() === String(name).toLowerCase());
    return PERSON_COLORS[(i < 0 ? hash(String(name).toLowerCase()) : i) % PERSON_COLORS.length];
  };
  const same = (a, b) => String(a).toLowerCase() === String(b).toLowerCase();
  const el = (tag, attrs, ...kids) => {
    const e = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs || {})) { if (v == null || v === false) continue; if (k === 'class') e.className = v; else if (k === 'style') e.style.cssText = v; else e.setAttribute(k, v === true ? '' : v); }
    for (const k of kids.flat()) if (k != null && k !== false) e.append(k.nodeType ? k : String(k));
    return e;
  };
  function textWithLinks(text) {
    return text.split(/(https:\/\/[^\s)]+)/g).map((p, i) => i % 2
      ? el('a', { href: p, target: '_blank', rel: 'noopener noreferrer' }, p.replace(/^https:\/\/(www\.)?/, '').slice(0, 48) + (p.length > 56 ? '…' : ''))
      : p);
  }
  const today = () => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };
  const show = (id, on) => { $(id).hidden = !on; };
  const avatar = name => el('span', { class: 'av', style: `--pc:${personColor(name)}`, title: name }, String(name).slice(0, 3).toUpperCase());
  /** Toggle chips for choosing people (add form and edit dialog). */
  function renderWho(id, selected) {
    $(id).hidden = !S.people.length;
    $(id).replaceChildren(el('span', { class: 'lbl' }, 'Dla:'),
      ...S.people.map(p => el('button', { type: 'button', class: 'pchip', 'aria-pressed': String(selected.some(x => same(x, p))), 'data-p': p, 'aria-label': p }, avatar(p))));
  }

  function render() {
    const configured = CONFIG.clientId && CONFIG.apiKey && CONFIG.appId;
    const signedIn = !!S.token && S.tokenExp > Date.now();
    show('setupCard', !configured);
    show('signInCard', configured && !signedIn && S.text == null);
    show('pickCard', configured && signedIn && !S.file);
    show('main', S.text != null);
    show('footer', !!S.file);
    $('fileName').textContent = S.file?.name || 'udostępnionym';
    if (S.text == null) { $('count').textContent = ''; return; }

    const model = parse(S.text);
    const tag = model.tag || 'udostępnione';
    $('heading').replaceChildren(el('span', { class: 'hash' }, '#'), ' ' + tag);
    document.title = '#' + tag + ' · Zadania zespołu';
    $('fixedTag').textContent = '#' + tag + ' ›';
    S.people = model.people;
    if (S.person && !S.people.some(p => same(p, S.person))) S.person = null;
    const mine = t => S.person == null || (S.person === '' ? !t.assignees.length : t.assignees.some(a => same(a, S.person)));
    const tasks = model.tasks;
    const open = tasks.filter(t => !t.done);
    $('count').textContent = `otwarte: ${open.length} · zrobione: ${tasks.length - open.length}`;
    $('subs').replaceChildren(...model.subs.filter(s => !s.includes(' › ')).map(s => el('option', { value: s })));

    const inTab = t => (S.tab === 'done' ? t.done : !t.done);
    const byPerson = p => tasks.filter(t => inTab(t) && (p === '' ? !t.assignees.length : t.assignees.some(a => same(a, p)))).length;
    $('people').replaceChildren(...(S.people.length ? [
      el('button', { type: 'button', class: 'pchip plain', 'aria-pressed': String(S.person == null), 'data-person': '*' }, `Wszyscy ${tasks.filter(inTab).length}`),
      ...S.people.map(p => el('button', { type: 'button', class: 'pchip', 'aria-pressed': String(S.person != null && same(S.person, p)), 'data-person': p, 'aria-label': `${p}: ${byPerson(p)}` }, avatar(p), String(byPerson(p)))),
      el('button', { type: 'button', class: 'pchip plain', 'aria-pressed': String(S.person === ''), 'data-person': '' }, `Bez osoby ${byPerson('')}`),
    ] : []));
    renderWho('addWho', S.addPeople);

    const groups = ['', ...model.subs].filter(g => tasks.some(t => t.sub === g));
    const label = g => g || '#' + tag;
    const counts = g => tasks.filter(t => t.sub === g && inTab(t) && mine(t)).length;
    $('filters').replaceChildren(...(groups.length > 1 ? groups : []).map(g =>
      el('button', { type: 'button', class: 'fchip', style: `--c:${color(label(g))}`, 'aria-pressed': String(S.sub === g), 'data-s': g }, `${label(g)} ${counts(g)}`)));

    const shown = tasks
      .filter(t => inTab(t) && mine(t) && (S.sub == null || t.sub === S.sub))
      .sort((a, b) => groups.indexOf(a.sub) - groups.indexOf(b.sub) || b.prio - a.prio || a.index - b.index);
    if (!shown.length) {
      $('list').replaceChildren(el('li', { class: 'empty' }, S.tab === 'done' ? 'Nic tu teraz nie jest zrobione.' : 'Nic tu nie czeka.'));
      return;
    }
    $('list').replaceChildren(...shown.map(t => el('li', { class: t.done ? 'done' : null, style: `--c:${color(label(t.sub))}` },
      el('input', { type: 'checkbox', class: 'chk', checked: t.done, 'aria-label': (t.done ? 'Odznacz: ' : 'Zaznacz: ') + t.text, 'data-k': t.key }),
      el('div', null,
        el('div', { class: 'ttl' }, textWithLinks(t.text || t.raw)),
        el('div', { class: 'meta' },
          S.sub == null && t.sub ? el('span', null, '#' + t.sub) : null,
          t.prio > 1 ? el('span', { class: 'pill p' + t.prio }, '★'.repeat(t.prio)) : null,
          t.due ? el('span', { class: !t.done && t.due < today() ? 'late' : null }, 'termin ' + t.due) : null)),
      el('div', { class: 'acts' },
        S.people.length ? el('button', { type: 'button', class: 'assign', 'data-a': t.key,
          'aria-label': (t.assignees.length ? 'Przypisane: ' + t.assignees.join(', ') : 'Nieprzypisane') + '. Zmień osobę' },
        t.assignees.length ? t.assignees.map(avatar) : el('span', { class: 'av none' }, '+')) : null,
        el('button', { type: 'button', 'data-e': t.key, 'aria-label': 'Edytuj: ' + t.text }, '•••')))));
  }
  const setSync = text => { $('syncNote').textContent = text; };
  const setStatus = text => { $('status').textContent = text || ''; };
  const stamp = () => S.at ? new Date(S.at).toLocaleTimeString('pl-PL', { hour: '2-digit', minute: '2-digit' }) : '';

  /* ---------- Google sign-in ---------- */
  function initAuth() {
    if (tokenClient || !window.google?.accounts?.oauth2) return;
    tokenClient = google.accounts.oauth2.initTokenClient({
      client_id: CONFIG.clientId,
      scope: SCOPE,
      callback: response => {
        if (response.error) { setStatus('Logowanie Google się nie powiodło: ' + response.error); return; }
        S.token = response.access_token;
        S.tokenExp = Date.now() + (Number(response.expires_in) || 3600) * 1000 - 60000;
        write(STORE.token, { token: S.token, exp: S.tokenExp }, sessionStorage);
        setStatus('');
        render();
        if (S.file) { if (S.waiting.length) replayWaiting(); else load(); }
      },
      error_callback: e => setStatus(e?.type === 'popup_closed' ? 'Okno logowania zostało zamknięte.' : 'Logowanie Google nie powiodło się. Spróbuj ponownie.'),
    });
  }
  function signIn() {
    initAuth();
    if (!tokenClient) { setStatus('Logowanie Google jeszcze się wczytuje. Spróbuj za chwilę.'); return; }
    tokenClient.requestAccessToken({ prompt: '' });
  }
  function tokenExpired() {
    S.token = null; S.tokenExp = 0;
    write(STORE.token, null, sessionStorage);
    setStatus('Sesja Google wygasła. Stuknij „Zaloguj ponownie”, aby kontynuować.');
    $('refresh').textContent = 'Zaloguj ponownie';
    render();
  }

  /* ---------- Google Picker ---------- */
  function loadPicker() {
    pickerReady ??= new Promise((resolve, reject) => {
      const go = () => window.gapi.load('picker', { callback: resolve, onerror: reject });
      if (window.gapi) go();
      else { const s = document.createElement('script'); s.src = 'https://apis.google.com/js/api.js'; s.onload = go; s.onerror = reject; document.head.append(s); }
    });
    return pickerReady;
  }
  async function pick() {
    try { await loadPicker(); } catch { setStatus('Nie udało się wczytać wyboru plików Google. Sprawdź połączenie i spróbuj ponownie.'); return; }
    const shared = new google.picker.DocsView(google.picker.ViewId.DOCS).setOwnedByMe(false).setMode(google.picker.DocsViewMode.LIST);
    const mine = new google.picker.DocsView(google.picker.ViewId.DOCS).setOwnedByMe(true).setMode(google.picker.DocsViewMode.LIST);
    new google.picker.PickerBuilder()
      .setOAuthToken(S.token)
      .setDeveloperKey(CONFIG.apiKey)
      .setAppId(CONFIG.appId)
      .addView(shared)
      .addView(mine)
      .setTitle('Wybierz udostępniony plik z zadaniami')
      .setCallback(data => {
        if (data.action !== google.picker.Action.PICKED) return;
        const doc = data.docs?.[0];
        if (!doc) return;
        if (!/\.(md|markdown|txt)$/i.test(doc.name || '')) { setStatus(`„${doc.name}” to nie jest plik Markdown. Wybierz plik .md, który został Ci udostępniony.`); return; }
        S.file = { id: doc.id, name: doc.name };
        write(STORE.file, S.file);
        S.text = null; write(STORE.cache, null);
        setStatus('');
        render();
        load();
      })
      .build()
      .setVisible(true);
  }

  /* ---------- Drive API ---------- */
  class AuthError extends Error {}
  async function drive(url, options = {}) {
    if (!S.token || S.tokenExp <= Date.now()) throw new AuthError('no token');
    const response = await fetch(url, { ...options, cache: 'no-store', headers: { ...(options.headers || {}), Authorization: 'Bearer ' + S.token } });
    if (response.status === 401) throw new AuthError('expired');
    if (response.status === 403 || response.status === 404) { const e = new Error('no access'); e.noAccess = true; throw e; }
    if (!response.ok) throw new Error('HTTP ' + response.status);
    return response;
  }
  const fileUrl = id => `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(id)}?alt=media&supportsAllDrives=true`;
  const uploadUrl = id => `https://www.googleapis.com/upload/drive/v3/files/${encodeURIComponent(id)}?uploadType=media&supportsAllDrives=true`;
  const metaUrl = id => `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(id)}?fields=version&supportsAllDrives=true`;
  /* Drive can serve the previous content for a few seconds after a write. The file's version
     number is reliable, so when nobody wrote after our last save, our saved text is the file. */
  async function readFile() {
    const [meta, content] = await Promise.all([
      drive(metaUrl(S.file.id)).then(r => r.json()),
      drive(fileUrl(S.file.id)).then(r => r.text()),
    ]);
    const version = Number(meta.version) || 0;
    if (S.written && S.written.id === S.file.id && version <= S.written.version) return S.written.text;
    S.written = null;
    return content;
  }
  async function writeFile(text) {
    const response = await drive(uploadUrl(S.file.id) + '&fields=version', { method: 'PATCH', headers: { 'Content-Type': 'text/markdown; charset=utf-8' }, body: text });
    const meta = await response.json().catch(() => ({}));
    S.written = { id: S.file.id, version: Number(meta.version) || 0, text };
  }

  function explain(e) {
    if (e instanceof AuthError) { tokenExpired(); return ''; }
    if (e?.noAccess) return 'To konto nie ma już dostępu do pliku. Poproś o ponowne udostępnienie albo wybierz inny plik.';
    return 'Brak połączenia z Dyskiem Google. Sprawdź połączenie i spróbuj ponownie.';
  }
  /** Stores the file as saved on Drive and shows it with the changes still being saved on top,
      so a refresh in between never makes a tapped change jump back. */
  function remember(text) {
    S.at = Date.now();
    write(STORE.cache, { id: S.file.id, text, at: S.at });
    S.text = S.unsaved.reduce((md, op) => apply(md, op) ?? md, text);
  }

  async function load() {
    if (!S.file || S.loading) return;
    if (!S.token || S.tokenExp <= Date.now()) { render(); return; }
    S.loading = true; $('refresh').disabled = true;
    try {
      remember(await readFile());
      setSync(`Aktualne · ${stamp()}`);
      setStatus('');
    } catch (e) {
      const why = explain(e);
      if (why) setStatus(why);
      if (S.text != null) setSync(`Ostatnia kopia z ${stamp()}`);
    } finally { S.loading = false; $('refresh').disabled = false; render(); }
  }

  /* Every change re-reads the file, applies the change to the newest version and writes it back,
     so changes from others are never overwritten. Changes run one at a time. */
  function change(op) {
    // Shown right away; the saved result replaces it. Queued even when it changes nothing here,
    // since the file may differ (e.g. a change replayed after signing in again).
    const optimistic = apply(S.text, op);
    if (optimistic != null) { S.text = optimistic; render(); }
    S.unsaved.push(op);
    setSync('Zapisywanie…');
    S.queue = S.queue.then(async () => {
      const done = () => { S.unsaved = S.unsaved.filter(x => x !== op); };
      try {
        const fresh = await readFile();
        const next = apply(fresh, op);
        if (next != null) await writeFile(next);
        done();
        remember(next ?? fresh);
        setSync(`Zapisano · ${stamp()}`);
        setStatus('');
      } catch (e) {
        done();
        if (e instanceof AuthError) { S.waiting.push(op); explain(e); setSync('Jeszcze nie zapisano: zaloguj się ponownie, aby zapisać.'); return; }
        setStatus('Nie zapisano: ' + explain(e));
        await load();
      } finally { render(); }
    });
  }
  function replayWaiting() {
    const ops = S.waiting.splice(0);
    for (const op of ops) change(op);
    S.queue = S.queue.then(load);
  }

  /* ---------- events ---------- */
  function bindSeg(id, pickValue) {
    $(id).addEventListener('click', e => {
      const b = e.target.closest('button'); if (!b) return;
      for (const x of $(id).querySelectorAll('button')) x.setAttribute('aria-checked', String(x === b));
      pickValue(+b.dataset.p);
    });
  }
  const setSeg = (id, v) => { for (const x of $(id).querySelectorAll('button')) x.setAttribute('aria-checked', String(+x.dataset.p === v)); };
  bindSeg('addPrio', v => { S.addPrio = v; });
  bindSeg('ePrio', v => { S.editPrio = v; });

  $('signIn').addEventListener('click', signIn);
  $('pick').addEventListener('click', pick);
  $('switchFile').addEventListener('click', () => { if (!S.token || S.tokenExp <= Date.now()) signIn(); else pick(); });
  $('signOut').addEventListener('click', () => {
    if (S.token && window.google?.accounts?.oauth2) google.accounts.oauth2.revoke(S.token, () => {});
    S.token = null; S.tokenExp = 0; S.file = null; S.text = null;
    for (const k of [STORE.file, STORE.cache]) write(k, null);
    write(STORE.token, null, sessionStorage);
    setStatus(''); render();
  });
  $('refresh').addEventListener('click', () => {
    if (!S.token || S.tokenExp <= Date.now()) { $('refresh').textContent = 'Odśwież'; signIn(); return; }
    load();
  });
  $('addForm').addEventListener('submit', e => {
    e.preventDefault();
    const title = $('title').value.trim(); if (!title) return;
    const due = $('due').value;
    const sub = $('sub').value.trim().replace(/^#+\s*/, '') || (S.sub || '');
    const people = S.addPeople.length ? S.addPeople : (S.person ? [S.person] : []);
    change({ op: 'add', text: title + (due ? ` (do ${due})` : ''), priority: S.addPrio, sub: sub || undefined, people });
    $('title').value = ''; $('due').value = ''; $('title').focus();
  });
  $('list').addEventListener('change', e => {
    const k = e.target.dataset.k; if (k == null) return;
    change({ op: 'toggle', key: k, done: e.target.checked });
  });
  $('list').addEventListener('click', e => {
    const button = e.target.closest('button'); if (!button) return;
    const a = button.dataset.a;
    if (a != null) {
      // Quick assign: nobody → each person in turn → nobody (several people: edit dialog).
      const t = parse(S.text).tasks.find(x => x.key === a); if (!t) return;
      const at = t.assignees.length === 1 ? S.people.findIndex(p => same(p, t.assignees[0])) : -1;
      const next = t.assignees.length > 1 || at === S.people.length - 1 ? [] : [S.people[at + 1]];
      change({ op: 'assign', key: t.key, people: next });
      return;
    }
    const k = button.dataset.e; if (k == null) return;
    const t = parse(S.text).tasks.find(x => x.key === k); if (!t) return;
    S.editing = t; S.editPrio = t.prio; setSeg('ePrio', t.prio);
    S.editPeople = [...t.assignees]; renderWho('eWho', S.editPeople);
    $('eText').value = t.plain;
    $('scrim').hidden = false; $('eText').focus();
  });
  $('people').addEventListener('click', e => {
    const p = e.target.closest('button')?.dataset.person; if (p == null) return;
    S.person = p === '*' ? null : p;
    write(STORE.person, S.person);
    S.addPeople = [];
    render();
  });
  const toggleIn = (list, p) => list.some(x => same(x, p)) ? list.filter(x => !same(x, p)) : [...list, p];
  $('addWho').addEventListener('click', e => {
    const p = e.target.closest('button')?.dataset.p; if (p == null) return;
    S.addPeople = toggleIn(S.addPeople, p); renderWho('addWho', S.addPeople);
  });
  $('eWho').addEventListener('click', e => {
    const p = e.target.closest('button')?.dataset.p; if (p == null) return;
    S.editPeople = toggleIn(S.editPeople, p); renderWho('eWho', S.editPeople);
  });
  const closeDlg = () => { $('scrim').hidden = true; S.editing = null; };
  $('dCancel').addEventListener('click', closeDlg);
  $('scrim').addEventListener('click', e => { if (e.target === $('scrim')) closeDlg(); });
  document.addEventListener('keydown', e => { if (e.key === 'Escape' && !$('scrim').hidden) closeDlg(); });
  $('dSave').addEventListener('click', () => {
    const t = S.editing; closeDlg(); if (!t) return;
    const text = $('eText').value.trim();
    const key = text && text !== t.plain ? taskKey(text) : t.key;
    if (text && text !== t.plain) change({ op: 'edit', key: t.key, text });
    if (t.prio !== S.editPrio) change({ op: 'setPriority', key, priority: S.editPrio });
    const before = t.assignees.map(x => x.toLowerCase()).sort().join(' '), after = S.editPeople.map(x => x.toLowerCase()).sort().join(' ');
    if (before !== after) change({ op: 'assign', key, people: S.editPeople });
  });
  $('dRemove').addEventListener('click', () => { const t = S.editing; closeDlg(); if (t) change({ op: 'remove', key: t.key }); });
  $('filters').addEventListener('click', e => { const s = e.target.closest('button')?.dataset.s; if (s == null) return; S.sub = S.sub === s ? null : s; render(); });
  for (const [id, tab] of [['tabOpen', 'open'], ['tabDone', 'done']]) $(id).addEventListener('click', () => {
    S.tab = tab; $('tabOpen').setAttribute('aria-selected', String(tab === 'open')); $('tabDone').setAttribute('aria-selected', String(tab === 'done')); render();
  });
  document.addEventListener('visibilitychange', () => { if (!document.hidden) load(); });
  setInterval(() => { if (!document.hidden) load(); }, 30000);

  /* ---------- start ---------- */
  S.file = read(STORE.file);
  S.person = read(STORE.person);
  const saved = read(STORE.token, sessionStorage);
  if (saved?.token && saved.exp > Date.now()) { S.token = saved.token; S.tokenExp = saved.exp; }
  const cache = read(STORE.cache);
  if (S.file && cache?.id === S.file.id && typeof cache.text === 'string') { S.text = cache.text; S.at = cache.at; setSync(`Ostatnia kopia z ${stamp()}`); }
  render();
  if (CONFIG.clientId) {
    const gis = document.createElement('script');
    gis.src = 'https://accounts.google.com/gsi/client';
    gis.async = true;
    gis.onload = () => { initAuth(); if (S.file && !S.token) setStatus(S.text != null ? 'Stuknij „Zaloguj ponownie”, aby odświeżyć i zapisać zmiany.' : ''); if (S.file && !S.token) $('refresh').textContent = 'Zaloguj ponownie'; };
    gis.onerror = () => setStatus('Nie udało się wczytać logowania Google. Sprawdź połączenie.');
    document.head.append(gis);
  }
  load();
})();
