/* global L */
import { readBorders, fetchStreets, suggest, contains, areaKm2, findTowns, group, byArea, fillGaps, inOrder, nameAll } from './quadras.js';

const $ = (sel, root = document) => root.querySelector(sel);
const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];
const h = (value) => String(value ?? '').replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
const view = $('#view'), dialog = $('#dialog');
// A demonstração troca o servidor por um que roda dentro da própria página.
const demo = window.TERRITORIOS_DEMO;

const today = () => { const d = new Date(); return new Date(d - d.getTimezoneOffset() * 60000).toISOString().slice(0, 10); };
const br = (iso) => (iso ? iso.split('-').reverse().join('/') : '');
const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`;
const store = {
  get: (k) => { try { return localStorage.getItem(k); } catch { return null; } },
  set: (k, v) => { try { localStorage.setItem(k, v); } catch { /* sem armazenamento: só não lembra */ } },
};

async function api(action, body = {}) {
  if (demo) return demo.api(action, body);
  let res;
  try {
    res = await fetch(`/api/${action}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  } catch { throw new Error('Sem internet. Confira a conexão e tente de novo.'); }
  const data = await res.json().catch(() => ({ error: 'O servidor não respondeu. Tente de novo.' }));
  if (!res.ok) {
    if (res.status === 401 && state.me) { state = { me: null, only: state.many ? null : state.space }; dialog.close(); go(''); }
    throw new Error(data.error);
  }
  return data;
}

// A senha nunca sai do aparelho: vai só uma chave calculada a partir dela.
async function passKey(password, code, username) {
  const enc = new TextEncoder();
  const base = await crypto.subtle.importKey('raw', enc.encode(password), 'PBKDF2', false, ['deriveBits']);
  const bits = await crypto.subtle.deriveBits({ name: 'PBKDF2', hash: 'SHA-256', iterations: 200000, salt: enc.encode(`territorios|${code}|${username.trim().toLowerCase()}`) }, base, 256);
  return [...new Uint8Array(bits)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

let toastTimer;
function toast(message) {
  const el = $('#toast'); el.textContent = message; el.classList.add('show');
  clearTimeout(toastTimer); toastTimer = setTimeout(() => el.classList.remove('show'), 3500);
}

// Liga um formulário: trava o botão enquanto salva e mostra o erro ali mesmo, sem perder o que foi digitado.
function onSubmit(form, fn) {
  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    const button = event.submitter || $('.main', form), error = $('.err', form);
    if (button.disabled) return;
    button.disabled = true; error.textContent = '';
    try { await fn(Object.fromEntries(new FormData(form)), button); }
    catch (e) { error.textContent = e.message; error.scrollIntoView({ block: 'nearest' }); }
    finally { button.disabled = false; }
  });
}

function openDialog(html) {
  dialog.innerHTML = `<div class="stack">${html}</div>`;
  if (!dialog.open) dialog.showModal();
  dialog.scrollTop = 0;
  $$('[data-close]', dialog).forEach((b) => { b.onclick = () => dialog.close(); });
}
dialog.addEventListener('close', () => { dropMap('dialog'); dialog.innerHTML = ''; });

function confirmBox({ title, text, action, danger, run }) {
  openDialog(`<h2>${h(title)}</h2><p>${h(text)}</p><form><p class="err"></p><div class="row fill"><button type="button" class="btn" data-close>Cancelar</button><button class="btn ${danger ? 'bad' : 'main'}">${h(action)}</button></div></form>`);
  onSubmit($('form', dialog), async () => { await run(); dialog.close(); });
}

/* ---------- mapas ---------- */
const maps = {};
function dropMap(slot) { maps[slot]?.remove(); delete maps[slot]; }

const images = new Map();
async function imageData(id) {
  if (!images.has(id)) images.set(id, (await api('image', { id })).data);
  return images.get(id);
}

// Cor pela quantidade de vezes que a quadra foi feita no ano de serviço: tons de roxo, cor que nenhum grupo usa.
// O mais claro é a quadra feita em parte.
const TIMES = ['#ffffff', '#b878f3', '#8f35dc', '#5f0fa3', '#2c0052'], PART = '#e3c6fd';
const markColor = (b) => (b.times ? TIMES[Math.min(4, b.times)] : b.part ? PART : TIMES[0]);
const timesText = (b) => `${plural(b.times, 'vez', 'vezes')}${b.part ? ' · em parte' : ''}`;
const legend = (intro) => `<p class="legend small"><b>${intro}</b>${[[TIMES[0], 'Falta'], [PART, 'Em parte'], [TIMES[1], '1 vez'], [TIMES[2], '2 vezes'], [TIMES[3], '3 vezes'], [TIMES[4], '4 vezes ou mais']].map(([c, name]) => `<span>${dot(c)}${name}</span>`).join('')}</p>`;

// Foto e mapa da cidade usam o mesmo componente. Na foto, a largura vale sempre 1000.
async function buildMap(slot, el, t, image) {
  dropMap(slot);
  let map, home;
  if (t.kind === 'image') {
    const bounds = [[0, 0], [(1000 * t.imgH) / t.imgW, 1000]];
    const data = image || await imageData(t.imageId);
    if (!el.isConnected) return null;
    // A altura acompanha a foto, para não sobrar espaço vazio.
    el.style.minHeight = '220px';
    el.style.height = `min(${Math.round((el.clientWidth * t.imgH) / t.imgW)}px, 68vh)`;
    map = L.map(el, { crs: L.CRS.Simple, minZoom: -4, maxZoom: 4, zoomSnap: 0.25, attributionControl: false, maxBounds: L.latLngBounds(bounds).pad(0.5) });
    L.imageOverlay(data, bounds).addTo(map);
    home = bounds;
  } else {
    el.style.height = el.style.minHeight = '';
    map = L.map(el, { maxZoom: 20 });
    const sat = L.tileLayer('https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}', { maxZoom: 20, maxNativeZoom: 19, attribution: 'Imagens © Esri, Maxar, Earthstar Geographics' });
    const streets = L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', { maxZoom: 20, maxNativeZoom: 19, attribution: '© colaboradores do OpenStreetMap' });
    // Abre no mapa de ruas. Quem prefere o satélite troca nas camadas, e o aparelho lembra.
    (store.get('mapa') === 'satelite' ? sat : streets).addTo(map);
    L.control.layers({ Ruas: streets, Satélite: sat }).addTo(map);
    map.on('baselayerchange', (e) => store.set('mapa', e.layer === sat ? 'satelite' : ''));
    const pts = [...t.blocks.flatMap((b) => b.shape), ...(t.view?.border || [])];
    if (pts.length > 1) home = L.latLngBounds(pts).pad(0.15);
  }
  maps[slot] = map;
  if (TOUCH) calm(map);
  if (t.kind === 'map' && slot === 'page') locator(map);
  map.zoomControl.setPosition('bottomright');
  if (home) map.fitBounds(home, { maxZoom: t.kind === 'map' ? 18 : 4 });
  else if (t.view) map.setView(t.view.center, t.view.zoom);
  else if (t.blocks.length) map.setView(t.blocks[0].shape[0], 17);
  else map.setView([-14.2, -51.9], 4);
  return map;
}

// No celular, um dedo em cima do mapa rola a página, como no resto da tela. O mapa se move com dois dedos,
// ou com um só quando está em tela cheia.
const TOUCH = matchMedia('(pointer: coarse)').matches;
function calm(map) {
  const el = map.getContainer();
  let from = null, timer;
  map.dragging.disable();
  const tip = L.DomUtil.create('div', 'two', el); tip.textContent = 'Use dois dedos para mover o mapa';
  el.addEventListener('touchstart', (e) => { from = e.touches.length === 1 ? e.touches[0] : null; if (!from) tip.classList.remove('on'); }, { passive: true });
  el.addEventListener('touchmove', (e) => {
    if (!from || map.dragging.enabled() || el.hasAttribute('data-drawing') || e.target.closest('.leaflet-marker-draggable') || Math.hypot(e.touches[0].clientX - from.clientX, e.touches[0].clientY - from.clientY) < 25) return;
    from = null; tip.classList.add('on'); clearTimeout(timer); timer = setTimeout(() => tip.classList.remove('on'), 1300);
  }, { passive: true });
}

// Botão de tela cheia: ali o mapa ocupa tudo e se move com um dedo.
function expander(map) {
  const control = L.control({ position: 'topleft' }), el = map.getContainer();
  control.onAdd = () => {
    const b = L.DomUtil.create('button', 'btn locate'); b.type = 'button';
    L.DomEvent.disableClickPropagation(b);
    const set = (on) => {
      const center = map.getCenter();
      el.classList.toggle('full', on); document.body.classList.toggle('still', on);
      b.title = on ? 'Sair da tela cheia' : 'Tela cheia'; b.setAttribute('aria-label', b.title);
      b.innerHTML = `<svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="2.4" aria-hidden="true"><path d="${on ? 'M6 6l12 12M18 6L6 18' : 'M4 9V4h5M15 4h5v5M20 15v5h-5M9 20H4v-5'}"/></svg>`;
      if (TOUCH) map.dragging[on ? 'enable' : 'disable']();
      map.invalidateSize({ animate: false }); map.setView(center, map.getZoom(), { animate: false });
    };
    b.onclick = () => set(!el.classList.contains('full'));
    L.DomEvent.on(document, 'keydown', leave = (e) => { if (e.key === 'Escape' && !dialog.open && el.classList.contains('full')) set(false); });
    b.title = 'Tela cheia'; map.whenReady(() => set(false));
    return b;
  };
  let leave;
  control.addTo(map);
  map.on('unload', () => { L.DomEvent.off(document, 'keydown', leave); document.body.classList.remove('still'); });
}

// Botão que mostra e acompanha a posição da pessoa no mapa.
function locator(map) {
  const control = L.control({ position: 'topleft' });
  let watch = null, spot = null;
  const stop = () => { if (watch !== null) navigator.geolocation.clearWatch(watch); watch = null; spot?.remove(); spot = null; };
  control.onAdd = () => {
    const b = L.DomUtil.create('button', 'btn locate'); b.type = 'button'; b.title = 'Minha localização'; b.setAttribute('aria-label', 'Minha localização'); b.setAttribute('aria-pressed', 'false');
    b.innerHTML = '<svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><circle cx="12" cy="12" r="6"/><circle cx="12" cy="12" r="1.5" fill="currentColor"/><path d="M12 2v4M12 18v4M2 12h4M18 12h4"/></svg>';
    L.DomEvent.disableClickPropagation(b);
    const press = (on) => { b.classList.toggle('dark', on); b.setAttribute('aria-pressed', on); };
    b.onclick = () => {
      if (watch !== null) { stop(); press(false); return; }
      if (!navigator.geolocation) { toast('Este aparelho não mostra a localização.'); return; }
      press(true);
      watch = navigator.geolocation.watchPosition(({ coords }) => {
        const at = [coords.latitude, coords.longitude], first = !spot;
        spot?.remove();
        spot = L.layerGroup([L.circle(at, { radius: Math.max(8, coords.accuracy || 8), color: '#1677c8', weight: 1, fillOpacity: 0.15, interactive: false }), L.circleMarker(at, { radius: 8, color: '#fff', weight: 3, fillColor: '#1677c8', fillOpacity: 1, interactive: false })]).addTo(map);
        if (first) map.setView(at, Math.max(map.getZoom(), 17));
      }, (e) => { stop(); press(false); toast(e.code === 1 ? 'Permita o acesso à localização para ver onde você está.' : 'Não consegui a sua localização agora.'); }, { enableHighAccuracy: true, maximumAge: 5000, timeout: 15000 });
    };
    return b;
  };
  control.addTo(map);
  map.on('unload', stop);
}

function drawBlock(layer, block, onClick) {
  const worked = !!(block.times || block.part), interactive = !!onClick;
  const many = block.shape.length > 2;
  const area = many ? L.polygon(block.shape, { color: block.color || '#5d7479', weight: 3, fillColor: worked ? markColor(block) : block.color || '#5d7479', fillOpacity: worked ? 0.75 : 0.15, interactive }).addTo(layer) : null;
  const at = many ? area.getBounds().getCenter() : block.shape[0];
  const tag = L.marker(at, { interactive, keyboard: interactive, title: interactive ? `Quadra ${block.label}` : '', icon: L.divIcon({ className: 'tag', iconSize: [44, 44], html: `<span ${worked ? `style="border-color:${markColor(block)}"` : ''}>${h(block.label)}</span>` }) }).addTo(layer);
  if (onClick) { area?.on('click', onClick); tag.on('click', onClick); }
  drawStrokes(layer, block.strokes || []);
}
// Linha escura por baixo da amarela, para aparecer tanto no mapa de ruas quanto no satélite.
const drawBorder = (layer, t) => { if (!t.view?.border) return; L.polygon(t.view.border, { color: '#1c1c1c', weight: 7, opacity: 0.75, fill: false, interactive: false }).addTo(layer); L.polygon(t.view.border, { color: '#ffd34d', weight: 4, dashArray: '10 8', fill: false, interactive: false }).addTo(layer); };
const drawStrokes = (layer, strokes) => strokes.forEach((line) => L.polyline(line, { color: '#e02020', weight: 6, opacity: 0.85, interactive: false }).addTo(layer));

// Desenho livre com o dedo. O mapa continua visível por baixo e só para de se mover.
function freehand(map, onStroke) {
  const el = map.getContainer();
  let line = null, layer = null, pointer = null, active = false;
  const move = (e) => {
    if (!line || e.pointerId !== pointer) return;
    const p = map.mouseEventToLatLng(e), last = map.latLngToContainerPoint(line.at(-1));
    if (last.distanceTo(map.mouseEventToContainerPoint(e)) < 3 || line.length >= 600) return;
    line.push(p); layer.setLatLngs(line);
  };
  const end = (e) => {
    if (!line || e.pointerId !== pointer) return;
    const done = line; layer.remove(); line = null;
    if (done.length > 1) onStroke(done.map((p) => [+p.lat.toFixed(6), +p.lng.toFixed(6)]));
  };
  el.addEventListener('pointerdown', (e) => {
    if (!active || line || e.target.closest('.leaflet-control')) return;
    e.preventDefault(); pointer = e.pointerId; el.setPointerCapture(pointer);
    line = [map.mouseEventToLatLng(e)];
    layer = L.polyline(line, { color: '#e02020', weight: 6, interactive: false }).addTo(map);
  });
  el.addEventListener('pointermove', move);
  el.addEventListener('pointerup', end);
  el.addEventListener('pointercancel', end);
  return (on) => {
    active = on; el.toggleAttribute('data-drawing', on);
    for (const handler of ['dragging', 'doubleClickZoom', 'touchZoom', 'boxZoom']) if (on || handler !== 'dragging' || !TOUCH) map[handler]?.[on ? 'disable' : 'enable']();
  };
}

/* ---------- telas ---------- */
let state = { me: null }, token = 0, unsaved = false;
const go = (hash) => { if (location.hash.slice(1) === hash) render(); else location.hash = hash; };
const refresh = async () => { state = await api('state'); };

addEventListener('hashchange', () => render());
addEventListener('beforeunload', (e) => { if (unsaved) e.preventDefault(); });

async function render() {
  const mine = ++token;
  unsaved = false;
  if (dialog.open) dialog.close();
  dropMap('page');
  const [page, id] = location.hash.slice(1).split('-');
  const me = state.me;
  // Enquanto a tela nova carrega, a anterior continua visível, mas não aceita toque.
  view.inert = true;
  $('#top').innerHTML = me ? `<div class="in"><a class="brand" href="#"><img src="${demo?.icon || '/icon.svg'}" alt=""><span>${h(state.space.name)}</span></a><a class="btn" href="#menu">Menu</a></div>` : '';
  try {
    if (!me) await (page === 'comecar' && !state.only ? createPage() : page === 'entrar' || ((page !== 'inicio' || state.only) && knownCode()) ? loginPage() : welcomePage());
    else if (me.mustChange) passwordPage(true);
    else await ((me.admin && adminPages[page]) || pages[page] || pages[''])(id, () => mine === token);
  } catch (e) {
    if (mine === token) view.innerHTML = `<div class="card"><p class="err">${h(e.message)}</p><button class="btn" id="again">Tentar de novo</button></div>`, $('#again').onclick = render;
  }
  if (mine === token) { view.inert = false; scrollTo(0, 0); }
}
const header = (title, back = '', extra = '') => `<div class="head"><a class="btn back" href="#${back}" aria-label="Voltar">‹</a><h1>${h(title)}</h1>${extra}</div>`;

const knownCode = () => state.only?.code || new URLSearchParams(location.search).get('c') || store.get('code') || '';

function welcomePage() {
  view.innerHTML = `<div class="narrow"><div class="card">
    <h1>Territórios da congregação</h1>
    <p>Cadastre os mapas, marque as quadras já trabalhadas e saiba com quem está cada território.</p>
    <a class="btn main" href="#comecar">Começar uma congregação</a>
    <a class="btn" href="#entrar">Já tenho acesso</a></div>
    <p class="muted small">Cada congregação começa em branco e só vê os seus próprios dados.</p></div>`;
}

const suggestUser = (name) => name.trim().split(/\s+/)[0].normalize('NFD').replace(/[^a-zA-Z0-9]/g, '').toLowerCase();
function linkUsername(form) {
  let typed = false;
  form.username.oninput = () => { typed = true; };
  form.name.oninput = () => { if (!typed) form.username.value = suggestUser(form.name.value); };
}
const checkPass = (password, again) => {
  if (password.length < 8) throw new Error('A senha precisa ter pelo menos 8 letras ou números.');
  if (again !== undefined && password !== again) throw new Error('As duas senhas estão diferentes.');
};
const userField = `<label class="f">Usuário <small>Para entrar no app. Sem espaço nem acento.</small><input name="username" required maxlength="30" autocapitalize="none" spellcheck="false" autocomplete="username"></label>`;

function createPage() {
  view.innerHTML = `<div class="narrow">${header('Começar uma congregação', 'inicio')}<form class="card">
    <label class="f">Nome da congregação<input name="space" required maxlength="80"></label>
    <label class="f">Seu nome<input name="name" required maxlength="80" autocomplete="name"></label>
    ${userField}
    <label class="f">Senha <small>Pelo menos 8 letras ou números.</small><input name="password" type="password" required autocomplete="new-password"></label>
    <label class="f">Repita a senha<input name="again" type="password" required autocomplete="new-password"></label>
    <p class="note">Você será o administrador: cadastra os territórios e cria o acesso das outras pessoas. Os dados ficam na conta de quem publicou este app, e você pode baixar ou apagar tudo quando quiser.</p>
    <p class="err"></p><button class="btn main">Criar</button></form></div>`;
  const form = $('form', view); linkUsername(form);
  onSubmit(form, async (d) => {
    checkPass(d.password, d.again);
    const { code } = await api('code');
    await api('create', { space: d.space, name: d.name, username: d.username, code, key: await passKey(d.password, code, d.username) });
    await entered(code);
  });
}

async function entered(code) {
  store.set('code', code);
  if (!demo) history.replaceState(null, '', location.pathname);
  await refresh(); render();
}

async function loginPage() {
  let code = knownCode().trim().toLowerCase();
  const name = code ? (await api('space', { code })).name : null;
  if (!name) code = '';
  view.innerHTML = `<div class="narrow">${name ? `<h1>${h(name)}</h1>` : header('Entrar', 'inicio')}<form class="card">
    ${name ? '' : '<label class="f">Código da congregação <small>São 8 letras e números. Está no convite que você recebeu.</small><input name="code" required autocapitalize="none" spellcheck="false" autocomplete="off"></label>'}
    <label class="f">Usuário<input name="username" required autocapitalize="none" spellcheck="false" autocomplete="username"></label>
    <label class="f">Senha<input name="password" type="password" required autocomplete="current-password"></label>
    <p class="err"></p><button class="btn main">Entrar</button>
    <p class="muted small">Esqueceu a senha? Peça uma nova ao administrador da sua congregação.</p></form>
    ${name && !state.only ? '<button class="btn plain" id="other">Não é a sua congregação?</button>' : ''}</div>`;
  if ($('#other')) $('#other').onclick = () => { store.set('code', ''); if (!demo) history.replaceState(null, '', location.pathname); state = { me: null }; go('inicio'); };
  onSubmit($('form', view), async (d) => {
    const use = code || d.code.trim().toLowerCase();
    await api('login', { code: use, username: d.username, key: await passKey(d.password, use, d.username) });
    await entered(use);
  });
}

function passwordPage(forced) {
  view.innerHTML = `<div class="narrow">${forced ? '<h1>Crie a sua senha</h1><p>A senha que você recebeu é provisória. Escolha uma só sua.</p>' : header('Trocar minha senha', 'menu')}<form class="card">
    <input type="hidden" autocomplete="username" value="${h(state.me.username)}">
    <label class="f">${forced ? 'Senha provisória' : 'Senha atual'}<input name="old" type="password" required autocomplete="current-password"></label>
    <label class="f">Senha nova <small>Pelo menos 8 letras ou números.</small><input name="password" type="password" required autocomplete="new-password"></label>
    <label class="f">Repita a senha nova<input name="again" type="password" required autocomplete="new-password"></label>
    <p class="err"></p><button class="btn main">Salvar senha</button></form></div>`;
  onSubmit($('form', view), async (d) => {
    checkPass(d.password, d.again);
    const { code } = state.space, user = state.me.username;
    await api('password', { old: await passKey(d.old, code, user), key: await passKey(d.password, code, user) });
    await refresh(); toast('Senha salva.'); go('');
  });
}

// Soma os registros de uma quadra no ano de serviço.
const tally = (b) => { const list = b.records.filter((x) => x.worked_on >= state.year); return { ...b, times: list.filter((x) => x.status === 2).length, part: list.some((x) => x.status === 1), strokes: list[0]?.status === 1 ? list[0].strokes : [] }; };
const countOf = (blocks) => ({ total: blocks.length, done: blocks.filter((b) => b.times).length, partial: blocks.filter((b) => b.part && !b.times).length });
const doneSince = (blocks, day) => blocks.filter((b) => b.records.some((x) => x.status === 2 && x.worked_on >= day)).length;

const byNumber = (a, b) => a.number.localeCompare(b.number, 'pt-BR', { numeric: true });
const plain = (s) => s.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
const bar = (t) => `<div class="bar" aria-hidden="true"><i style="width:${(100 * t.done) / (t.total || 1)}%"></i><b style="width:${(100 * t.partial) / (t.total || 1)}%"></b></div>`;
// Só chega a 100 quando não falta nada, e o começo aparece como 0,1.
const percent = (t) => { const p = t.total ? (100 * t.done) / t.total : 0; return p > 0 && p < 1 ? Math.max(0.1, p).toFixed(1).replace('.', ',') : Math.floor(p); };
const yearName = () => { const y = +state.year.slice(0, 4); return `${y}/${y + 1}`; };
const progress = (t) => (t.total ? `${t.done} de ${plural(t.total, 'quadra feita', 'quadras feitas')}${t.partial ? `, ${t.partial} em parte` : ''}` : 'Nenhuma quadra no mapa');

// Grupos: cada um tem uma cor. O que não é de nenhum grupo é trabalhado por todos juntos.
const PALETTE = [['#d93636', 'Vermelho'], ['#2f6fd6', 'Azul'], ['#f2c500', 'Amarelo'], ['#1c1c1c', 'Preto'], ['#e8811a', 'Laranja'], ['#e065a5', 'Rosa'], ['#7a4a26', 'Marrom']];
const COMMON = '#35a853';
const team = (id) => state.groups?.find((g) => g.id === id);
const teamColor = (id) => (state.groups?.length ? team(id)?.color || COMMON : null);
const teamName = (id) => (team(id) ? `Grupo ${team(id).name}`.replace(/^Grupo grupo /i, 'Grupo ') : 'Campo em conjunto');
const dot = (color) => `<i class="dot" style="background:${color}"></i>`;

// Mapa da tela inicial, com todos os territórios. Devolve a função que mostra os encontrados e deixa os outros apagados.
let lastView = null;
async function wholeMap(all, blocks, border) {
  const spots = new Map();
  blocks.forEach(([id, shape, group, , times, part]) => { if (!spots.has(id)) spots.set(id, { id, group, shapes: [], marks: [] }); spots.get(id).shapes.push(shape); spots.get(id).marks.push({ times, part }); });
  const map = await buildMap('page', $('#map'), { kind: 'map', view: { border }, blocks: blocks.map(([, shape]) => ({ shape })) });
  expander(map);
  const everything = L.latLngBounds([...blocks.flatMap(([, shape]) => shape), ...(border || [])]), mid = (i) => blocks.map(([, s]) => s[0][i]).sort((a, b) => a - b)[blocks.length >> 1];
  // Começa nos grupos ou, sem eles, perto da maior parte dos territórios; os sítios distantes deixariam a cidade minúscula.
  const center = L.latLng(mid(0), mid(1)), grouped = blocks.filter(([, , group]) => group).map(([, s]) => s);
  const home = grouped.length ? grouped : blocks.map(([, s]) => s).filter((s) => center.distanceTo(s[0]) < 2500);
  const fit = (shapes) => map.fitBounds(L.latLngBounds(shapes.flat()).pad(0.03), { maxZoom: 17, animate: false });
  if (lastView) map.setView(lastView.center, lastView.zoom, { animate: false }); else fit(home);
  map.on('moveend', () => { lastView = { center: map.getCenter(), zoom: map.getZoom() }; });
  $('#fit').onclick = () => map.fitBounds(everything, { padding: [12, 12], animate: false });
  drawBorder(map, { view: { border } });
  $('#limit').hidden = !border;
  const layer = L.layerGroup().addTo(map);
  let tags = [];
  // De longe os números ficariam um em cima do outro: mostra os que cabem.
  const thin = () => {
    const kept = [];
    tags.forEach((tag) => {
      const at = map.latLngToContainerPoint(tag.getLatLng()), fits = kept.every((q) => Math.abs(q.x - at.x) > 28 || Math.abs(q.y - at.y) > 20);
      if (fits) { kept.push(at); tag.addTo(layer); } else tag.remove();
    });
  };
  map.on('zoomend', thin);
  const show = (found, byWork, strength) => {
    layer.clearLayers(); tags = [];
    const on = new Set(found.map((t) => t.id));
    spots.forEach((spot) => {
      const t = all.find((x) => x.id === spot.id), i = all.indexOf(t), color = teamColor(spot.group) || GROUPS[Math.max(0, i) % GROUPS.length], lit = on.has(spot.id);
      const open = () => (t ? go(`territorio-${t.id}`) : toast(`Este é do ${teamName(spot.group).replace(/^G/, 'g')}.`));
      // No mesmo grupo a cor é uma só: o tom alterna para separar um território do vizinho.
      const style = { color, weight: lit ? 2 : 1, opacity: lit ? 1 : 0.5, fillOpacity: (!lit ? 0.12 : state.groups?.length && i % 2 && !byWork ? 0.72 : 0.45) * strength };
      const look = (n) => (byWork ? { ...style, weight: 1, fillColor: markColor(spot.marks[n]), fillOpacity: Math.min(1, (!lit ? 0.12 : spot.marks[n].times || spot.marks[n].part ? 0.85 : 0.55) * strength) } : style);
      spot.shapes.forEach((s, n) => (s.length > 2 ? L.polygon(s, look(n)) : L.circleMarker(s[0], { ...look(n), radius: 9 })).on('click', open).addTo(layer));
      if (!lit) return;
      const centers = spot.shapes.map((s) => L.latLngBounds(s).getCenter()), avg = L.latLng(centers.reduce((n, c) => n + c.lat, 0) / centers.length, centers.reduce((n, c) => n + c.lng, 0) / centers.length);
      const at = centers.reduce((a, b) => (avg.distanceTo(b) < avg.distanceTo(a) ? b : a));
      tags.push(L.marker(at, { title: `Território ${t.number}`, icon: L.divIcon({ className: 'tag mini', iconSize: [26, 22], html: `<span style="border-color:${color}">${h(t.number)}</span>` }) }).on('click', open));
    });
    thin();
  };
  return { show, focus: (key) => fit(key === 'all' ? home : [...spots.values()].filter((s) => (s.group || 'common') === key).flatMap((s) => s.shapes).concat(border && key === 'common' ? [border] : [])) };
}

const FILTERS = [['', 'Todos'], ['out', 'Com alguém'], ['free', 'Disponíveis']];
let filter = '', query = '', chosen = null, listOpen = null, byWork = store.get('cores') === 'feito', strength = Math.min(1.6, Math.max(0.3, +store.get('forca') || 1));

const pages = {
  async '' (_, current) {
    await refresh();
    if (!current()) return;
    const all = state.territories.sort(byNumber), { admin, lead, group: own } = state.me, groups = state.groups || [];
    if (!all.length) {
      view.innerHTML = `<div class="narrow"><div class="card"><h1>${admin ? 'Vamos cadastrar o primeiro território' : 'Nenhum território ainda'}</h1>
        <p>${admin ? 'Se você tem o arquivo do Google My Maps com a borda da congregação, o app cria os territórios e as quadras sozinho. Se não tem, cadastre um por um, com a foto do cartão ou o mapa da cidade.' : groups.length && !own ? 'Peça ao administrador para colocar você no seu grupo.' : 'Quando o administrador cadastrar os territórios, eles aparecem aqui.'}</p>
        ${admin ? '<a class="btn main" href="#sugerir">Criar tudo com o arquivo do mapa</a><a class="btn" href="#editar">Cadastrar um por um</a>' : ''}</div></div>`;
      return;
    }
    const keys = groups.length ? ['all', ...groups.filter((g) => lead || g.id === own).map((g) => g.id), 'common'] : [];
    if (!keys.includes(chosen)) chosen = keys.length ? (own && keys.includes(own) ? own : 'all') : null;
    const mapped = all.some((t) => t.kind === 'map' && t.total), size = (key) => all.filter((t) => key === 'all' || (t.group_id || 'common') === key).length;
    view.innerHTML = `<div class="head wrap"><h1>Territórios</h1>${admin ? '<a class="btn" href="#sugerir">Criar com arquivo</a><a class="btn main" href="#editar">Cadastrar</a>' : ''}</div>
      <nav class="row" id="nav"><a class="btn" href="#programacao">Programação de campo</a><a class="btn" href="#historico">Histórico</a></nav>
      ${groups.length && !lead && !own ? '<p class="note">Você ainda não está em um grupo. Peça ao administrador para colocar.</p>' : ''}
      ${keys.length ? `<div class="row" id="teams">${keys.map((k) => `<button class="btn" data-g="${k}">${k === 'all' ? 'Todos' : `${dot(teamColor(k))}${h(k === 'common' ? 'Campo em conjunto' : team(k).name)}`} <small>${size(k)}</small></button>`).join('')}</div>` : ''}
      <section class="card cover" aria-live="polite"></section>
      ${mapped ? `<section class="stack" id="whole"><div class="row" id="paint"><button class="btn" data-w="">${groups.length ? 'Ver os grupos' : 'Ver os territórios'}</button><button class="btn" data-w="1">Ver quantas vezes foi feita</button><label class="range small">Cor<input type="range" min="30" max="160" value="${strength * 100}" aria-label="Força das cores"></label></div>${legend('<span id="intro"></span>')}<div class="map" id="map"></div><div class="head"><p class="small muted" style="flex:1">Toque em um território para abrir.<span id="hue">${groups.length ? ' Cada cor é um grupo, e o verde é o campo em conjunto.' : ' Cada cor é um território.'}</span><span id="limit" hidden> A linha amarela é o limite da congregação.</span></p><button class="btn" id="fit">Ver tudo</button></div></section>` : ''}
      <details id="all"><summary>Lista dos territórios</summary><div class="stack"><input type="search" id="q" placeholder="Procurar número, nome ou pessoa" aria-label="Procurar" value="${h(query)}">
      <div class="row" id="filters">${FILTERS.map(([k, name]) => `<button class="btn" data-k="${k}">${name}</button>`).join('')}</div><div class="list"></div></div></details>`;
    let whole = null;
    const draw = () => {
      $$('#filters button').forEach((b) => { const on = b.dataset.k === filter; b.classList.toggle('dark', on); b.setAttribute('aria-pressed', on); });
      $$('#teams button').forEach((b) => { const on = b.dataset.g === chosen; b.classList.toggle('dark', on); b.setAttribute('aria-pressed', on); });
      const shown = all.filter((t) => !chosen || chosen === 'all' || (t.group_id || 'common') === chosen), sum = { total: 0, done: 0, partial: 0 };
      shown.forEach((t) => { for (const k in sum) sum[k] += t[k]; });
      $('.cover', view).innerHTML = `<div class="between row"><h2 class="name">${!chosen || chosen === 'all' ? 'Cobertura da congregação' : h(chosen === 'common' ? 'Campo em conjunto' : teamName(chosen))}</h2><strong class="big">${percent(sum)}%</strong></div>${bar(sum)}<p class="small">${sum.done} de ${plural(sum.total, 'quadra feita', 'quadras feitas')}${sum.partial ? `, ${sum.partial} em parte` : ''} · faltam ${sum.total - sum.done} <span class="muted">(ano de serviço ${yearName()})</span></p>`;
      $$('#paint button').forEach((b) => { const on = !!b.dataset.w === byWork; b.classList.toggle('dark', on); b.setAttribute('aria-pressed', on); });
      if (mapped) { $('#intro').textContent = byWork ? 'Cor de cada quadra neste ano de serviço:' : 'Em "Ver quantas vezes foi feita", a cor de cada quadra quer dizer:'; $('#hue').hidden = byWork; }
      const found = shown.filter((t) => (!filter || (filter === 'out') === !!t.person) && plain(`${t.number} ${t.name} ${t.person || ''}`).includes(plain(query)));
      $('.list', view).innerHTML = found.map((t) => `<a class="card terr" href="#territorio-${t.id}"><span class="n" ${groups.length ? `style="box-shadow:inset 0 0 0 3px ${teamColor(t.group_id)}"` : ''}>${h(t.number)}</span><div><h3>${h(t.name)}</h3><small>${t.total ? `${percent(t)}% · ` : ''}${progress(t)}</small>
        <small class="muted">${t.person ? `Com ${h(t.person)} desde ${br(t.out_on)}` : t.closed_on ? `Disponível. Devolvido em ${br(t.closed_on)}` : 'Disponível'}</small></div></a>`).join('') || '<p class="muted">Nada encontrado.</p>';
      whole?.show(found, byWork, strength);
    };
    // Com muitos territórios o mapa vem primeiro e a lista abre quando a pessoa quiser.
    $('#all').open = listOpen ?? (!mapped || all.length <= 12 || !!query);
    $('#all summary').onclick = () => { listOpen = !$('#all').open; };
    $('#q').oninput = (e) => { query = e.target.value; draw(); };
    $('#filters').onclick = (e) => { if (e.target.dataset.k !== undefined) { filter = e.target.dataset.k; draw(); } };
    if (mapped) {
      $('#paint').onclick = (e) => { if (e.target.dataset.w === undefined) return; byWork = !!e.target.dataset.w; store.set('cores', byWork ? 'feito' : ''); draw(); };
      $('#paint input').onchange = (e) => { strength = e.target.value / 100; store.set('forca', strength); draw(); };
    }
    if (keys.length) $('#teams').onclick = (e) => { const b = e.target.closest('[data-g]'); if (!b) return; chosen = b.dataset.g; draw(); if (whole && size(chosen)) whole.focus(chosen); };
    draw();
    if (!mapped) return;
    try {
      const { blocks, border } = await api('map');
      if (!current()) return;
      const first = !lastView;
      whole = await wholeMap(all, blocks, border); draw();
      if (first && own && chosen === own && size(own)) whole.focus(own);
    } catch (e) { if (current()) { $('#whole').remove(); $('#all').open = true; toast(e.message); } }
  },

  async territorio(id, current) {
    const t = await api('territory', { id });
    if (!current()) return;
    const { admin, lead } = state.me, now = t.history.find((x) => !x.in_on), past = t.history.filter((x) => x.in_on);
    t.blocks = t.blocks.map(tally);
    const count = countOf(t.blocks);
    const last = (b) => { const x = b.records[0]; return x ? `<small class="muted">${b.times > 1 ? `${b.times} vezes · ` : ''}${x.status === 2 ? 'Feita' : 'Em parte'} em ${br(x.worked_on)} · ${h(x.person)}${x.note ? ` · ${h(x.note)}` : ''}</small>` : ''; };
    view.innerHTML = `${header(`${t.number}${t.name ? ` · ${t.name}` : ''}`, '', admin ? `<a class="btn" href="#editar-${t.id}">Editar</a>` : '')}
      <div class="stack">${state.groups?.length ? `<p>${dot(teamColor(t.group))} <b>${h(teamName(t.group))}</b></p>` : ''}<div class="between row total"><p class="small">${progress(count)}${count.total ? ` · faltam ${count.total - count.done}` : ''}.<br><span class="muted">Ano de serviço ${yearName()}</span></p><strong class="big">${percent(count)}%</strong></div>${bar(count)}
      ${count.total ? `<p class="small">Toque em uma quadra para registrar.</p>${legend('Cor de cada quadra neste ano de serviço:')}` : ''}
      <div class="map" id="map"></div></div>
      <div class="quads">${t.blocks.map((b, i) => `<button class="btn quad" data-i="${i}"><span class="st" aria-hidden="true" ${b.times || b.part ? `style="border-color:${markColor(b)};background:${markColor(b)}${b.times > 1 ? ';color:#fff' : ''}"` : ''}>${b.times || (b.part ? '½' : '')}</span><b>Quadra ${h(b.label)}</b>${last(b)}</button>`).join('')}</div>
      ${t.notes ? `<div class="card"><h2>Observações do território</h2><p class="pre">${h(t.notes)}</p></div>` : ''}
      <div class="card"><h2>Com quem está</h2>
        <p>${now ? `<b>${h(now.person)}</b>, desde ${br(now.out_on)}<br><small class="muted">Desde a entrega: ${doneSince(t.blocks, now.out_on)} de ${plural(count.total, 'quadra feita', 'quadras feitas')}</small>` : 'Disponível'}</p>
        ${lead ? `<div class="row">${now ? '<button class="btn main" id="finish">Registrar devolução</button>' : '<button class="btn main" id="assign">Entregar para alguém</button>'}<button class="btn" id="plan">Designar para uma saída</button></div>` : ''}
        ${past.length ? `<table>${past.map((x) => `<tr><td>${h(x.person)}<br><small class="muted">${br(x.out_on)} a ${br(x.in_on)}</small></td><td>${x.done} de ${x.total}</td></tr>`).join('')}</table>` : ''}</div>`;
    $$('.quad', view).forEach((b) => { b.onclick = () => markDialog(t, t.blocks[b.dataset.i]); });
    if (lead) {
      if (now) $('#finish').onclick = () => finishDialog(t, { ...count, done: doneSince(t.blocks, now.out_on), partial: 0 });
      else $('#assign').onclick = () => assignDialog(t);
      $('#plan').onclick = () => planDialog(null, t);
    }
    const map = await buildMap('page', $('#map'), t);
    if (map) { expander(map); drawBorder(map, t); t.blocks.forEach((b) => drawBlock(map, { ...b, color: teamColor(t.group) }, () => markDialog(t, b))); }
  },

  async historico(_, current) {
    const { records } = await api('history');
    if (!current()) return;
    view.innerHTML = `${header('Histórico', '')}<p class="muted small">Ano de serviço ${yearName()}. ${plural(records.length, 'registro', 'registros')}.</p>
      ${records.length ? '<input type="search" id="q" placeholder="Procurar território, quadra ou pessoa" aria-label="Procurar">' : ''}<div class="stack" id="log"></div>`;
    const draw = (text = '') => {
      const found = records.filter((x) => plain(`${x.number} ${x.name} quadra ${x.label} ${x.person} ${x.note}`).includes(plain(text)));
      $('#log').innerHTML = found.map((x) => `<div class="card record"><div><a href="#territorio-${x.territory_id}"><b>${h(x.number)}${x.name ? ` · ${h(x.name)}` : ''}</b></a><br>${recordLine(x, `Quadra ${h(x.label)} · `)}</div>${x.own ? `<button class="btn" data-id="${x.id}">Corrigir</button>` : ''}</div>`).join('') || `<p class="muted">${records.length ? 'Nada encontrado.' : 'Nenhuma quadra registrada neste ano de serviço.'}</p>`;
    };
    draw();
    if (records.length) $('#q').oninput = (e) => draw(e.target.value);
    $('#log').onclick = async (e) => {
      const x = records.find((y) => y.id === e.target.dataset.id);
      if (!x) return;
      try { const t = await api('territory', { id: x.territory_id }), b = t.blocks.find((y) => y.id === x.block_id); recordDialog(t, b, b.records.find((y) => y.id === x.id)); } catch (err) { toast(err.message); }
    };
  },

  async menos(_, current) {
    await refresh();
    if (!current()) return;
    const list = leastWorked(state.territories.filter((t) => t.total));
    view.innerHTML = `${header('Menos trabalhados', '')}<p class="muted small">Ano de serviço ${yearName()}. Os que precisam de mais atenção aparecem primeiro.</p>
      <div class="list">${list.map((t) => `<a class="card terr" href="#territorio-${t.id}"><span class="n" ${state.groups.length ? `style="box-shadow:inset 0 0 0 3px ${teamColor(t.group_id)}"` : ''}>${h(t.number)}</span><div><h3>${h(t.name)}</h3><small>${percent(t)}% · ${progress(t)}</small><small class="muted">${t.last ? `Última vez em ${br(t.last)}` : 'Nunca trabalhado'}</small></div></a>`).join('') || '<p class="muted">Nenhum território ainda.</p>'}</div>`;
  },

  programacao: outingsPage,

  menu() {
    const { admin, lead, name } = state.me;
    view.innerHTML = `<div class="narrow">${header('Menu')}<div class="card"><p>Você entrou como <b>${h(name)}</b>${admin ? ', administrador' : lead ? ', servo de territórios' : ''}.</p>
      <a class="btn" href="#programacao">Programação de campo</a><a class="btn" href="#historico">Histórico</a><a class="btn" href="#menos">Territórios menos trabalhados</a>
      ${admin ? '<a class="btn" href="#pessoas">Pessoas e acessos</a><a class="btn" href="#grupos">Grupos</a><a class="btn" href="#ajustes">Congregação e cópia de segurança</a>' : ''}
      <a class="btn" href="#senha">Trocar minha senha</a><button class="btn bad" id="out">Sair</button></div></div>`;
    $('#out').onclick = async () => { try { await api('logout'); images.clear(); await refresh(); go(''); } catch (e) { toast(e.message); } };
  },
  senha() { passwordPage(false); },
};

const leastWorked = (list) => [...list].sort((a, b) => a.done / a.total - b.done / b.total || (a.last || '').localeCompare(b.last || '') || byNumber(a, b));
const recordLine = (x, before = '') => `<span>${before}${x.status === 2 ? 'Feita' : 'Em parte'} em ${br(x.worked_on)}</span><br><small class="muted">${h(x.person)}${x.note ? ` · ${h(x.note)}` : ''}</small>`;

// Toque na quadra: registra mais uma vez e mostra o que já foi feito nela.
function markDialog(t, b) {
  recordDialog(t, b, null, b.records.length ? `<h3>Histórico da quadra</h3>${b.records.map((x, i) => `<div class="record"><div>${recordLine(x)}</div>${x.strokes.length ? `<button type="button" class="btn" data-see="${i}">Ver desenho</button>` : ''}${x.own ? `<button type="button" class="btn" data-fix="${i}">Corrigir</button>` : ''}</div>`).join('')}` : '');
  $$('[data-fix]', dialog).forEach((x) => { x.onclick = () => recordDialog(t, b, b.records[x.dataset.fix]); });
  $$('[data-see]', dialog).forEach((x) => { x.onclick = () => sketchDialog(t, b, b.records[x.dataset.see]); });
}

// O desenho da parte feita, só para olhar.
async function sketchDialog(t, b, x) {
  dropMap('dialog');
  openDialog(`<h2>Quadra ${h(b.label)}</h2><div>${recordLine(x)}</div><div class="map small" id="dmap"></div><p class="muted small">Em vermelho, a parte feita.</p><button class="btn" id="back">Voltar</button>`);
  $('#back').onclick = () => { dropMap('dialog'); markDialog(t, b); };
  try {
    const map = await buildMap('dialog', $('#dmap'), { ...t, blocks: [b] });
    if (map) drawBlock(map, { label: b.label, shape: b.shape, strokes: x.strokes });
  } catch (e) { toast(e.message); }
}

// Um registro: quem fez, quando e se foi a quadra toda. Sem "old", é um registro novo.
function recordDialog(t, b, old, extra = '') {
  dropMap('dialog');
  let lines = structuredClone(old?.strokes || []);
  const { lead, name } = state.me, now = old?.status || 2;
  const option = (value, text) => `<label><input type="radio" name="status" value="${value}" ${now === value ? 'checked' : ''}>${text}</label>`;
  openDialog(`<h2>${old ? 'Corrigir · ' : ''}Quadra ${h(b.label)}</h2>${!old && b.times !== undefined ? `<p class="muted small">${timesText(b)} neste ano de serviço</p>` : ''}<form>
    <fieldset class="pick">${option(2, 'Feita')}${option(1, 'Feita em parte')}</fieldset>
    <div class="stack" id="part"><p><b>Marque no mapa a parte feita</b><br><small class="muted">Toque em "Desenhar" e passe o dedo sobre o local.</small></p><div class="map small" id="dmap"></div>
      <div class="row fill"><button type="button" class="btn" id="draw">Desenhar</button><button type="button" class="btn" id="undo">Desfazer</button></div></div>
    ${lead ? `<label class="f">Quem fez<input name="person" required maxlength="80" list="names" autocomplete="off" value="${h(old?.person || name)}"></label><datalist id="names"></datalist>` : `<p>Quem fez: <b>${h(old?.person || name)}</b></p>`}
    <label class="f">Data<input type="date" name="date" value="${old?.worked_on || today()}" max="${today()}" required></label>
    <label class="f"><span>Observações <small id="must">obrigatória: o que foi feito e o que faltou</small></span><textarea name="note" maxlength="1000">${h(old?.note)}</textarea></label>
    <p class="err"></p><div class="row fill"><button type="button" class="btn" data-close>Cancelar</button><button class="btn main">Salvar</button></div></form>${old ? '<button class="btn bad" id="gone">Excluir este registro</button>' : ''}${extra}`);
  if (lead) fillNames($('#names'));
  const form = $('form', dialog), part = $('#part');
  let drawing = false, layer;
  const redraw = () => { layer.clearLayers(); drawStrokes(layer, lines); $('#undo').disabled = !lines.length; };
  const sync = async () => {
    const status = +form.status.value;
    part.hidden = status !== 1; part.style.display = status === 1 ? '' : 'none';
    $('#must').hidden = status !== 1; form.note.required = status === 1;
    if (status !== 1 || layer) return;
    layer = L.layerGroup();
    const only = { ...t, blocks: [b] };
    const map = await buildMap('dialog', $('#dmap'), only);
    if (!map) return;
    if (b.shape.length > 2) map.fitBounds(L.latLngBounds(b.shape).pad(0.2), { maxZoom: t.kind === 'map' ? 19 : 3 });
    else map.setView(b.shape[0], t.kind === 'map' ? 18 : 1);
    drawBlock(map, { label: b.label, shape: b.shape });
    layer.addTo(map); redraw();
    const setDrawing = freehand(map, (line) => { lines.push(line); redraw(); });
    $('#draw').onclick = () => { drawing = !drawing; setDrawing(drawing); $('#draw').classList.toggle('on', drawing); $('#draw').textContent = drawing ? 'Concluir desenho' : 'Desenhar'; };
    $('#undo').onclick = () => { lines.pop(); redraw(); };
  };
  $$('[name=status]', form).forEach((r) => { r.onchange = () => sync().catch((e) => { $('.err', form).textContent = e.message; }); });
  sync().catch((e) => { $('.err', form).textContent = e.message; });
  onSubmit(form, async (d) => {
    await api('mark', { id: old?.id, block: b.id, status: +d.status, date: d.date, note: d.note, person: d.person, strokes: +d.status === 1 ? lines : [] });
    dialog.close(); toast('Salvo.'); keepScroll();
  });
  if (old) $('#gone').onclick = () => confirmBox({ title: 'Excluir este registro?', text: `Quadra ${b.label}, ${br(old.worked_on)}, ${old.person}. A quadra volta a contar como se não tivesse sido feita nesse dia.`, action: 'Excluir', danger: true, run: async () => { await api('unmark', { id: old.id }); toast('Registro excluído.'); keepScroll(); } });
}
async function fillNames(list) {
  try { const { names } = await api('names'); if (list.isConnected) list.innerHTML = names.map((x) => `<option value="${h(x)}">`).join(''); } catch { /* sem a lista, dá para digitar */ }
}
const keepScroll = async () => { const y = scrollY; await render(); scrollTo(0, y); };

function assignDialog(t) {
  openDialog(`<h2>Entregar o território ${h(t.number)}</h2><form><label class="f">Com quem fica<input name="person" list="names" required maxlength="80" autocomplete="off"></label><datalist id="names"></datalist>
    <label class="f">Data<input type="date" name="date" value="${today()}" required></label><p class="err"></p><div class="row fill"><button type="button" class="btn" data-close>Cancelar</button><button class="btn main">Entregar</button></div></form>`);
  fillNames($('#names'));
  onSubmit($('form', dialog), async (d) => { await api('assign', { id: t.id, ...d }); dialog.close(); toast('Entregue.'); keepScroll(); });
}

function finishDialog(t, count) {
  openDialog(`<h2>Registrar devolução</h2><form><p>${progress(count)} desde a entrega.</p><label class="f">Data<input type="date" name="date" value="${today()}" required></label>
    <p class="err"></p><div class="row fill"><button type="button" class="btn" data-close>Cancelar</button><button class="btn main">Registrar</button></div></form>`);
  onSubmit($('form', dialog), async (d) => { await api('finish', { id: t.id, date: d.date }); dialog.close(); toast('Devolução registrada.'); keepScroll(); });
}

/* ---------- programação de campo ---------- */
const DAYS = ['Domingo', 'Segunda-feira', 'Terça-feira', 'Quarta-feira', 'Quinta-feira', 'Sexta-feira', 'Sábado', 'Primeiro domingo do mês', 'Data especial'];
const LANES = [['carro', 'Com carro'], ['sem-carro', 'Sem carro suficiente'], ['zoom', 'Pelo Zoom']];
const shift = (iso, days) => { const d = new Date(`${iso}T12:00:00Z`); d.setUTCDate(d.getUTCDate() + days); return d.toISOString().slice(0, 10); };
const weekday = (iso) => new Date(`${iso}T12:00:00Z`).getUTCDay();
const firstSunday = (month) => { const one = `${month}-01`; return shift(one, (7 - weekday(one)) % 7); };
function nextDay(o) {
  const now = today();
  if (o.day === 8) return o.on_date;
  if (o.day < 7) return shift(now, (o.day - weekday(now) + 7) % 7);
  const here = firstSunday(now.slice(0, 7));
  return here >= now ? here : firstSunday(shift(`${now.slice(0, 7)}-01`, 32).slice(0, 7));
}
const outingName = (o) => `${o.name || DAYS[o.day]}${o.time ? ` · ${o.time}` : ''}`;
const leaderOn = (o, day) => o.turns.find(([on]) => on === day)?.[1] || o.leader;

// Feriados nacionais, contando os que dependem da Páscoa.
function holidays(from) {
  const list = [];
  for (const y of [+from.slice(0, 4), +from.slice(0, 4) + 1]) {
    const a = y % 19, b = Math.floor(y / 100), c = y % 100, d = Math.floor(b / 4), e = b % 4, g = Math.floor((8 * b + 13) / 25), k = (19 * a + b - d - g + 15) % 30, l = (32 + 2 * e + 2 * Math.floor(c / 4) - k - (c % 4)) % 7, m = Math.floor((a + 11 * k + 22 * l) / 451), n = k + l - 7 * m + 114;
    const easter = `${y}-${String(Math.floor(n / 31)).padStart(2, '0')}-${String((n % 31) + 1).padStart(2, '0')}`;
    list.push([`${y}-01-01`, 'Confraternização Universal'], [shift(easter, -47), 'Carnaval'], [shift(easter, -2), 'Sexta-feira Santa'], [`${y}-04-21`, 'Tiradentes'], [`${y}-05-01`, 'Dia do Trabalho'], [shift(easter, 60), 'Corpus Christi'], [`${y}-09-07`, 'Independência do Brasil'],
      [`${y}-10-12`, 'Nossa Senhora Aparecida'], [`${y}-11-02`, 'Finados'], [`${y}-11-15`, 'Proclamação da República'], [`${y}-11-20`, 'Consciência Negra'], [`${y}-12-25`, 'Natal']);
  }
  return list.filter(([day]) => day >= from).sort((a, b) => (a[0] < b[0] ? -1 : 1));
}

async function outingsPage(_, current) {
  const [{ outings, plans }] = await Promise.all([api('outings'), refresh()]);
  if (!current()) return;
  const { lead, name } = state.me, now = today();
  const list = outings.map((o) => ({ ...o, next: nextDay(o) })).filter((o) => lead || o.next >= now).sort((a, b) => (a.next < now) - (b.next < now) || a.next.localeCompare(b.next) || a.time.localeCompare(b.time));
  const free = holidays(now).filter(([day]) => day <= shift(now, 120) && !outings.some((o) => o.on_date === day)).slice(0, 3);
  const item = (p, i, all) => {
    const ready = p.total > 0 && (p.done >= p.total || (p.year >= p.total && p.done > 0));
    const work = p.block_id ? (ready ? 'Feita' : 'Ainda não foi feita') : p.done ? `${p.done} de ${plural(p.total, 'quadra feita', 'quadras feitas')} desde ${br(p.added_on)}` : `Na lista desde ${br(p.added_on)}. ${percent({ total: p.total, done: p.year })}% feito no ano`;
    return `<li class="plan ${ready ? 'ready' : ''}"><div>${p.territory_id ? `<a href="#territorio-${p.territory_id}"><b>${h(p.number)}${p.name ? ` · ${h(p.name)}` : ''}</b>${p.block_id ? `<br>Quadra ${h(p.label)}` : ''}</a>` : ''}${p.note ? `<p class="pre small">${h(p.note)}</p>` : ''}
      ${p.territory_id ? `<small class="muted">${ready ? '✓ Concluído. ' : ''}${work}</small>${p.block_id ? '' : bar({ total: p.total, done: p.done, partial: 0 })}` : ''}</div>
      ${lead ? `<div class="row tools"><button class="btn" data-up="${p.id}" aria-label="Subir" ${i ? '' : 'disabled'}>↑</button><button class="btn" data-down="${p.id}" aria-label="Descer" ${i < all.length - 1 ? '' : 'disabled'}>↓</button><button class="btn bad" data-off="${p.id}">Tirar</button></div>` : ''}</li>`;
  };
  view.innerHTML = `${header('Programação de campo', '', lead ? '<button class="btn main" id="add">Criar</button>' : '')}
    <div class="stack" id="trips">${list.length ? '<p class="note">O território que não for trabalhado continua na lista para a próxima vez.</p>' : `<p class="card">${lead ? 'Crie as saídas de campo da semana, com o dia, o horário e o dirigente. Depois, designe os territórios de cada uma.' : 'As saídas de campo aparecem aqui quando o servo de territórios cadastrar.'}</p>`}
    ${list.map((o, i) => {
      const own = plans.filter((p) => p.outing_id === o.id), who = leaderOn(o, o.next), turns = o.turns.filter(([day]) => day >= now), past = o.next < now;
      return `<section class="card outing"><div class="between row"><h2>${h(outingName(o))}</h2>${past ? '<span class="chip">Já passou</span>' : o.next === now ? '<span class="chip on">Hoje</span>' : ''}</div>
        <p>${o.name ? `${DAYS[o.day === 8 ? weekday(o.next) : o.day]}, ` : ''}${o.day === 8 ? br(o.next) : `próxima em ${br(o.next)}`}${o.place ? ` · ${h(o.place)}` : ''}${team(o.group_id) ? `<br>${dot(teamColor(o.group_id))} ${h(teamName(o.group_id))}` : ''}<br>Dirigente: <b>${h(who || 'a definir')}</b>${who && plain(who) === plain(name) ? ' <span class="chip on">Você dirige</span>' : ''}</p>
        ${turns.length ? `<details><summary>Escala dos dirigentes</summary><table>${turns.map(([day, x]) => `<tr><td>${br(day)}</td><td>${h(x)}</td></tr>`).join('')}</table></details>` : ''}
        ${LANES.map(([key, title]) => { const items = own.filter((p) => p.lane === key); return items.length ? `<h3>${title}</h3><ol class="plans">${items.map(item).join('')}</ol>` : ''; }).join('') || '<p class="muted">Nenhum território designado.</p>'}
        ${lead ? `<div class="row fill"><button class="btn main" data-plan="${i}">Designar território</button><button class="btn" data-edit="${i}">Editar saída</button></div>` : ''}</section>`;
    }).join('')}
    ${lead && free.length ? `<section class="card"><h2>Próximos feriados</h2>${free.map(([day, title]) => `<div class="record"><div><b>${title}</b><br><small class="muted">${DAYS[weekday(day)]}, ${br(day)}</small></div><button class="btn" data-day="${day}" data-title="${title}">Criar saída</button></div>`).join('')}</section>` : ''}</div>`;
  if (!lead) return;
  $('#add').onclick = () => outingDialog(null, outings);
  $('#trips').onclick = async (e) => {
    const { up, down, off, plan, edit, day, title } = e.target.dataset;
    if (plan) planDialog(list[plan]);
    if (edit) outingDialog(list[edit], outings);
    if (day) outingDialog({ name: title, day: 8, on_date: day, time: '', place: '', leader: '', turns: [] }, outings);
    if (!up && !down && !off) return;
    try { await (off ? api('remove-plan', { id: off }) : api('move-plan', { id: up || down, up: !!up })); keepScroll(); } catch (err) { toast(err.message); }
  };
}

function outingDialog(o, outings) {
  const x = o || { name: '', day: 6, time: '', place: '', leader: '', turns: [] };
  const row = ([day, who] = ['', '']) => `<div class="turn"><input type="date" name="on" value="${day}" aria-label="Data"><input name="who" list="names" maxlength="80" value="${h(who)}" placeholder="Dirigente" aria-label="Dirigente"><button type="button" class="btn" data-x aria-label="Tirar">✕</button></div>`;
  openDialog(`<h2>${x.id ? 'Editar saída' : 'Criar saída'}</h2><form>
    <label class="f">Dia<select name="day">${[1, 2, 3, 4, 5, 6, 0, 7, 8].map((d) => `<option value="${d}" ${d === x.day ? 'selected' : ''}>${d === 8 ? 'Data especial ou feriado' : DAYS[d]}</option>`).join('')}</select></label>
    <label class="f" id="date">Data<input type="date" name="on_date" value="${x.on_date || ''}"></label>
    <label class="f">Horário<input type="time" name="time" value="${x.time}"></label>
    <label class="f"><span>Nome <small>Se quiser. Por exemplo: saída do grupo.</small></span><input name="name" maxlength="80" value="${h(x.name)}" autocomplete="off"></label>
    <label class="f">Local<input name="place" maxlength="120" value="${h(x.place)}" autocomplete="off"></label>
    ${state.groups.length ? `<label class="f">Grupo<select name="group"><option value="">Todos juntos</option>${state.groups.map((g) => `<option value="${g.id}" ${g.id === x.group_id ? 'selected' : ''}>${h(g.name)}</option>`).join('')}</select></label>` : ''}
    <label class="f">Dirigente<input name="leader" list="names" maxlength="80" value="${h(x.leader)}" autocomplete="off"></label><datalist id="names"></datalist>
    <details ${x.turns.length ? 'open' : ''}><summary>O dirigente muda a cada semana?</summary><div class="stack"><div class="stack" id="turns">${x.turns.map(row).join('')}</div><button type="button" class="btn" id="more">Adicionar data</button></div></details>
    <p class="err"></p><div class="row fill"><button type="button" class="btn" data-close>Cancelar</button><button class="btn main">Salvar</button></div></form>${x.id ? '<button class="btn bad" id="gone">Excluir saída</button>' : ''}`);
  const form = $('form', dialog), sync = () => { const on = form.day.value === '8'; $('#date').hidden = !on; form.on_date.required = on; };
  fillNames($('#names')); form.day.onchange = sync; sync();
  $('#more').onclick = () => { const last = $$('[name=on]', form).map((i) => i.value).filter(Boolean).sort().pop(), day = +form.day.value; $('#turns').insertAdjacentHTML('beforeend', row([last ? (day === 7 ? firstSunday(shift(`${last.slice(0, 7)}-01`, 32).slice(0, 7)) : shift(last, 7)) : day === 8 ? form.on_date.value : nextDay({ day }), ''])); };
  $('#turns').onclick = (e) => { if (e.target.dataset.x !== undefined) e.target.parentNode.remove(); };
  onSubmit(form, async (d) => {
    const turns = $$('.turn', form).map((el) => [$('[name=on]', el).value, $('[name=who]', el).value.trim()]).filter(([day, who]) => day && who);
    await api('outing', { id: x.id, name: d.name, day: +d.day, on_date: d.on_date, time: d.time, place: d.place, leader: d.leader, group_id: d.group, turns });
    dialog.close(); toast('Saída salva.'); keepScroll();
  });
  if (x.id) $('#gone').onclick = () => confirmBox({ title: `Excluir a saída ${outingName(x)}?`, text: 'A lista de territórios dela também sai. O que já foi registrado nas quadras continua.', action: 'Excluir', danger: true, run: async () => { await api('remove-outing', { id: x.id }); keepScroll(); } });
}

// Designar: os menos trabalhados aparecem primeiro, como sugestão. Vem da saída ou da tela do território.
async function planDialog(o, t) {
  let outings = [o];
  if (!o) try { outings = (await api('outings')).outings.filter((x) => nextDay(x) >= today()).sort((a, b) => nextDay(a).localeCompare(nextDay(b))); } catch (e) { toast(e.message); return; }
  if (!outings.length) { openDialog('<h2>Designar para uma saída</h2><p>Ainda não há saídas de campo cadastradas.</p><a class="btn main" href="#programacao">Abrir a programação de campo</a><button class="btn plain" data-close>Fechar</button>'); return; }
  const sign = (n, part) => (n ? ['🟢', '🟡', '🟠', '🔴'][Math.min(4, n) - 1] : part ? '🔵' : '⚪');
  const all = leastWorked(state.territories.filter((x) => x.total)), choice = (x) => `<option value="${x.id}">${h(x.number)}${x.name ? ` · ${h(x.name)}` : ''} (${percent(x)}% feito)</option>`;
  const own = o?.group_id ? all.filter((x) => x.group_id === o.group_id) : [], rest = all.filter((x) => !own.includes(x));
  openDialog(`<h2>${o ? h(outingName(o)) : `Designar o território ${h(t.number)}`}</h2><form>
    ${o ? '' : `<label class="f">Saída<select name="outing">${outings.map((x) => `<option value="${x.id}">${h(outingName(x))} (${br(nextDay(x))})</option>`).join('')}</select></label>`}
    <label class="f">Como vai ser<select name="lane">${LANES.map(([key, title]) => `<option value="${key}">${title}</option>`).join('')}</select></label>
    <div class="stack" id="where">${t ? '' : `<label class="f"><span>Território <small>Os menos trabalhados aparecem primeiro.</small></span><select name="territory" required><option value="">Escolha</option>${own.length ? `<optgroup label="${h(teamName(o.group_id))}">${own.map(choice).join('')}</optgroup><optgroup label="Outros">${rest.map(choice).join('')}</optgroup>` : rest.map(choice).join('')}</select></label>`}
    <label class="f">Quadra<select name="block"><option value="">Território inteiro</option></select></label></div>
    <label class="f"><span>Orientação <small id="opt">Se quiser.</small></span><textarea name="note" maxlength="500"></textarea></label>
    <p class="err"></p><div class="row fill"><button type="button" class="btn" data-close>Cancelar</button><button class="btn main">Designar</button></div></form>`);
  const form = $('form', dialog);
  const blocks = (list) => { form.block.innerHTML = `<option value="">Território inteiro</option>${list.map((b) => `<option value="${b.id}">${sign(b.times, b.part)} Quadra ${h(b.label)} (${timesText(b)})</option>`).join('')}`; };
  if (t) blocks(t.blocks);
  else form.territory.onchange = async () => { const id = form.territory.value; blocks([]); if (!id) return; try { const got = await api('territory', { id }); if (form.isConnected && form.territory.value === id) blocks(got.blocks.map(tally)); } catch (e) { $('.err', form).textContent = e.message; } };
  form.lane.onchange = () => { const zoom = form.lane.value === 'zoom'; $('#where').hidden = zoom; if (form.territory) form.territory.required = !zoom; form.note.required = zoom; $('#opt').hidden = zoom; };
  onSubmit(form, async (d) => {
    await api('plan', { outing: o?.id || d.outing, territory: t?.id || d.territory, block: d.block, lane: d.lane, note: d.note });
    dialog.close(); toast('Designado.'); keepScroll();
  });
}

/* ---------- administrador ---------- */
async function shrink(file) {
  const url = URL.createObjectURL(file);
  try {
    const img = new Image(); img.src = url;
    await img.decode().catch(() => { throw new Error('Não consegui abrir este arquivo. Use uma foto ou um print do mapa.'); });
    for (let side = 2000; side >= 1000; side -= 250) {
      const k = Math.min(1, side / Math.max(img.naturalWidth, img.naturalHeight));
      const c = document.createElement('canvas');
      c.width = Math.round(img.naturalWidth * k); c.height = Math.round(img.naturalHeight * k);
      const g = c.getContext('2d'); g.fillStyle = '#fff'; g.fillRect(0, 0, c.width, c.height); g.drawImage(img, 0, 0, c.width, c.height);
      const data = c.toDataURL('image/jpeg', 0.82);
      if (data.length < 1400000) return { data, w: c.width, h: c.height };
    }
    throw new Error('A foto ficou grande demais. Tente uma menor.');
  } finally { URL.revokeObjectURL(url); }
}

let wholeBorder = null;
function pickArea(areas, title, use) {
  if (areas.length === 1) { use(areas[0]); return; }
  openDialog(`<h2>${title}</h2><p>O arquivo tem ${areas.length} áreas.</p>${areas.map((a, i) => `<button class="btn" data-i="${i}">${h(a.name || `Área ${i + 1}`)}</button>`).join('')}<button class="btn plain" data-close>Cancelar</button>`);
  // Espera a janela terminar de fechar, porque a escolha pode abrir outra.
  $$('[data-i]', dialog).forEach((b) => { b.onclick = () => { dialog.addEventListener('close', () => setTimeout(() => use(areas[b.dataset.i])), { once: true }); dialog.close(); }; });
}
const GROUPS = ['#e4572e', '#2e86ab', '#7a4a26', '#e0a100', '#1f9d6b', '#d6458b', '#3f5fd0', '#7a8b1f'];

const adminPages = {
  // Da borda da congregação para vários territórios de uma vez.
  sugerir(_, current) {
    view.innerHTML = `${header('Criar com o arquivo do mapa')}
      <div class="card" id="pick"><p>Use o arquivo do Google My Maps com a borda da congregação. O app acha as quadras pelas ruas e divide em territórios. Nada é criado antes de você confirmar.</p>
        <label class="btn main" id="file"><input type="file"><span>Escolher arquivo</span></label>
        <p class="muted small">No Google My Maps: menu do mapa, "Exportar para KML/KMZ".</p></div>
      <p class="note" id="busy" role="status" hidden></p>
      <div class="stack" id="result" hidden><div class="card"><label class="f">Quadras em cada território, mais ou menos<select id="size">${[5, 8, 10, 15, 20, 30].map((n) => `<option ${n === 10 ? 'selected' : ''}>${n}</option>`).join('')}</select></label>
        <p id="sum"></p></div><div class="map" id="map"></div><p class="small muted">Cada cor é um território. Toque em um para tirar ou pôr de volta. Só entram quadras cercadas por ruas; a zona rural e as beiradas da cidade você cadastra depois.</p>
        <button class="btn main" id="make"></button></div>`;
    const busy = (text) => { $('#busy').hidden = !text; $('#busy').textContent = text || ''; };
    const pause = () => new Promise((done) => { setTimeout(done, 30); });
    let towns = [], groups = [], roads = [], limit = null, map, layer;
    const off = new Set();
    const draw = () => {
      layer.clearLayers();
      groups.forEach((g, i) => g.forEach((b) => L.polygon(b.shape, { color: off.has(i) ? '#8a9da1' : GROUPS[i % GROUPS.length], weight: 2, fillOpacity: off.has(i) ? 0.05 : 0.5, interactive: false }).addTo(layer)));
      const on = groups.length - off.size, blocks = groups.reduce((n, g, i) => n + (off.has(i) ? 0 : g.length), 0);
      $('#sum').innerHTML = `<b>${plural(on, 'território', 'territórios')}</b>, com ${plural(blocks, 'quadra', 'quadras')} no total.`;
      $('#make').textContent = `Criar ${plural(on, 'território', 'territórios')}`; $('#make').disabled = !on;
    };
    const regroup = () => { off.clear(); groups = inOrder(towns.map((list) => group(list, +$('#size').value)), roads.places); draw(); };
    const start = async (area) => {
      $('#pick').hidden = $('#result').hidden = true;
      try {
        busy('Buscando as ruas dentro da borda. Pode levar até um minuto…');
        const streets = await fetchStreets(area.points); roads = streets; limit = area.points; towns = [];
        const found = findTowns(area.points, streets);
        for (const [i, town] of found.entries()) {
          if (!current()) return;
          busy(`Achando as quadras: parte ${i + 1} de ${found.length}…`); await pause();
          const list = suggest(area.points, streets, { frame: town.frame });
          if (list.length) towns.push(list);
        }
        if (!current()) return;
        if (!towns.length) throw new Error('Não achei quadras formadas por ruas dentro desta borda. Cadastre os territórios um a um.');
        busy(''); $('#result').hidden = false;
        map = await buildMap('page', $('#map'), { kind: 'map', view: { center: area.points[0], zoom: 14 }, blocks: towns[0] });
        L.polygon(area.points, { color: '#ffd34d', weight: 4, dashArray: '10 8', fill: false, interactive: false }).addTo(map);
        layer = L.layerGroup().addTo(map);
        map.on('click', (e) => { const i = groups.findIndex((g) => g.some((b) => contains(b.shape, [e.latlng.lat, e.latlng.lng]))); if (i < 0) return; if (!off.delete(i)) off.add(i); draw(); });
        map.fitBounds(L.latLngBounds(towns[0].flatMap((b) => b.shape)).pad(0.05), { animate: false }); // começa na cidade maior, não na borda toda
        regroup();
      } catch (e) { if (!current()) return; busy(''); $('#pick').hidden = false; toast(e.message); }
    };
    $('#size').onchange = regroup;
    $('#file input').onchange = async (e) => {
      const file = e.target.files[0]; e.target.value = '';
      if (!file) return;
      if (demo) { toast('O arquivo do My Maps só funciona no app publicado.'); return; }
      try { pickArea(await readBorders(file), 'Qual área é a da congregação?', start); } catch (err) { toast(err.message); }
    };
    $('#make').onclick = () => {
      const list = groups.filter((_, i) => !off.has(i));
      confirmBox({ title: `Criar ${plural(list.length, 'território', 'territórios')}?`, text: 'Eles entram junto com os que você já tem. Dá para mudar cada um depois, e desfazer logo em seguida.', action: 'Criar', run: async () => {
        const made = [], names = nameAll(list, roads, state.territories.map((t) => t.name)); let failed = '', before = null;
        dialog.close(); $('#result').hidden = true; unsaved = true;
        const first = +nextNumber();
        try {
          before = (await api('map')).border; await api('border', { points: limit });
          for (const g of list) {
            busy(`Criando ${made.length + 1} de ${list.length}. Não feche o app…`);
            const { id } = await api('save', { number: String(first + made.length), name: names[made.length], notes: '', kind: 'map', view: { center: g[0].inside, zoom: 17 }, blocks: g.map((b, i) => ({ label: String(i + 1), shape: b.shape })) });
            made.push(id);
          }
        } catch (e) { failed = e.message; }
        unsaved = false;
        if (!current()) return;
        dropMap('page'); wholeBorder = null;
        lastView = null;
        busy(failed ? `Parou depois de ${made.length} de ${list.length}: ${failed}` : `Pronto: ${plural(made.length, 'território criado', 'territórios criados')}.`);
        $('#result').innerHTML = `<a class="btn main" href="#">Ver os territórios</a>${made.length ? '<button class="btn bad" id="undo">Desfazer: apagar os que acabei de criar</button>' : ''}`; $('#result').hidden = false;
        if (made.length) $('#undo').onclick = async (e) => {
          e.target.disabled = true;
          try { while (made.length) { busy(`Apagando, faltam ${made.length}…`); await api('remove', { id: made.at(-1) }); made.pop(); } await api('border', { points: before }); go(''); toast('Desfeito.'); } catch (err) { busy(err.message); e.target.disabled = false; }
        };
      } });
    };
    if (wholeBorder) { const area = wholeBorder; wholeBorder = null; start(area); }
  },

  async editar(id, current) {
    const t = id ? await api('territory', { id }) : { number: nextNumber(), name: '', notes: '', kind: null, blocks: [] };
    if (!current()) return;
    let image = null, map, layer, drawing = null, placing = false, bordering = false, hints = null;
    view.innerHTML = `${header(id ? `Editar ${t.number}` : 'Cadastrar território', id ? `territorio-${id}` : '')}
      ${id ? '' : '<p class="note">Tem o arquivo do Google My Maps com a borda da congregação? O app cria todos os territórios de uma vez.<br><a href="#sugerir"><b>Criar tudo com o arquivo do mapa</b></a></p>'}
      <form id="ed"><div class="card"><h2>1. Identificação</h2>
        <label class="f">Número<input name="number" required maxlength="20" value="${h(t.number)}"></label>
        <label class="f">Nome ou bairro<input name="name" maxlength="100" value="${h(t.name)}"></label>
        <label class="f">Observações <small>Se quiser, por exemplo pontos de referência.</small><textarea name="notes" maxlength="2000">${h(t.notes)}</textarea></label></div>
      ${state.groups?.length ? `<div class="card">${groupField(t.group)}</div>` : ''}
      <div class="card"><h2>2. Mapa</h2><label class="btn" id="kml"><input type="file"><span>Usar arquivo do Google My Maps</span></label><div class="row fill"><label class="btn" id="photo"><input type="file" accept="image/*"><span>Usar foto do cartão</span></label><button type="button" class="btn" id="sat">Usar o mapa da cidade</button></div>
        <p class="muted small">Com o arquivo ou o mapa da cidade, o app sugere as quadras pelas ruas. Com foto ou print, elas são desenhadas à mão.</p></div>
      <div class="card" id="step3"><h2>3. Quadras</h2>
        <div class="row" id="search"><input type="search" id="place" placeholder="Cidade, bairro ou rua" aria-label="Procurar lugar" style="flex:1 1 180px"><button type="button" class="btn" id="find">Procurar</button><button type="button" class="btn" id="here">Onde estou</button></div>
        <p id="tip" class="note"></p><div class="map" id="map"></div><div class="row fill" id="tools"></div>
        <div class="quads" id="rows"></div></div>
      <p class="err"></p><button class="btn main">Salvar território</button>${id ? '<button type="button" class="btn plain bad" id="del">Excluir território</button>' : ''}</form>`;
    const form = $('#ed'), error = $('.err', form), step3 = $('#step3'), tools = $('#tools');
    form.addEventListener('input', () => { unsaved = true; });

    const nextLabel = () => String(1 + Math.max(0, ...t.blocks.map((b) => parseInt(b.label, 10) || 0)));
    // Sugestões: as desligadas ficam guardadas por um ponto, que continua valendo quando as quadras são refeitas.
    const isOff = (b) => hints.off.some((q) => contains(b.shape, q));
    const chosen = () => hints.list.filter((b) => !isOff(b));
    const paint = () => {
      layer.clearLayers();
      if (!bordering) drawBorder(layer, t);
      if (hints) {
        let n = 0;
        hints.list.forEach((b) => {
          const off = isOff(b), first = hints.first && contains(b.shape, hints.first);
          L.polygon(b.shape, { color: off ? '#8a9da1' : first ? '#d98a1c' : '#23a094', weight: 3, dashArray: off ? '6 6' : null, fillOpacity: off ? 0 : 0.35, interactive: false }).addTo(layer);
          if (!off) { n += 1; L.marker(b.inside, { interactive: false, keyboard: false, icon: L.divIcon({ className: 'tag', iconSize: [30, 30], html: `<span>${n}</span>` }) }).addTo(layer); }
        });
        hints.cut?.forEach((q) => L.circleMarker(q, { radius: 8, color: '#c62f2f', interactive: false }).addTo(layer));
        return;
      }
      t.blocks.forEach((b) => drawBlock(layer, { ...b, strokes: [] }));
      if (drawing) {
        L.polygon(drawing, { color: '#c62f2f', weight: 4, fillOpacity: 0.2, interactive: false }).addTo(layer);
        drawing.forEach((p, i) => L.marker(p, { interactive: false, keyboard: false, icon: L.divIcon({ className: 'tag corner', iconSize: [30, 30], html: `<span>${i + 1}</span>` }) }).addTo(layer));
      }
      map.getContainer().style.cursor = drawing || placing ? 'crosshair' : '';
    };
    const tool = (key, name, style = '', off = false) => `<button type="button" class="btn ${style}" data-t="${key}" ${off ? 'disabled' : ''}>${name}</button>`;
    const controls = () => {
      const n = drawing?.length, geo = t.kind === 'map', border = t.view?.border;
      const show = (tip, buttons) => { $('#tip').textContent = tip; tools.innerHTML = buttons; };
      $('#rows').style.display = hints ? 'none' : '';
      if (hints) {
        const on = chosen().length;
        if (hints.busy) show('Procurando as ruas dentro da borda. Pode levar alguns segundos…', tool('drop', 'Cancelar'));
        else if (hints.pick === 'join') show(hints.first ? 'Agora toque na quadra vizinha.' : 'Toque na primeira quadra que vai juntar.', tool('unpick', 'Voltar'));
        else if (hints.pick === 'cut') show(hints.cut.length ? 'Agora toque do outro lado da quadra.' : 'Vamos passar um risco: toque de um lado da quadra.', tool('unpick', 'Voltar'));
        else show(`${plural(on, 'quadra sugerida', 'quadras sugeridas')}. Toque em uma para tirar ou pôr de volta.`, `${tool('accept', `Usar ${plural(on, 'quadra', 'quadras')}`, 'main', !on)}${tool('join', 'Juntar duas')}${tool('cut', 'Dividir uma')}${tool('drop', 'Desistir', 'plain')}`);
      } else if (bordering) {
        show(n === 0 ? 'Toque no mapa, em um canto da borda do território.' : n < 3 ? `Canto ${n} marcado. Siga pela borda e toque no próximo.` : `${n} cantos marcados. Siga pela borda. Quando der a volta, toque em "Borda pronta".`,
          `${tool('close', 'Borda pronta', 'main', n < 3)}${tool('undo', 'Apagar último canto', '', !n)}${tool('cancel', 'Desistir', 'plain')}`);
      } else if (drawing) {
        show(n === 0 ? 'Toque no mapa, no primeiro canto do quarteirão.' : n < 3 ? `Canto ${n} marcado. Agora toque no próximo canto.` : `${n} cantos marcados. Falta algum? Toque nele. Se já deu a volta, toque em "Quadra pronta".`,
          `${tool('close', 'Quadra pronta', 'main', n < 3)}${tool('undo', 'Apagar último canto', '', !n)}${tool('cancel', 'Desistir desta quadra', 'plain')}`);
      } else if (placing) show('Toque no mapa, no lugar da quadra.', tool('cancel', 'Desistir'));
      else {
        const many = t.blocks.length;
        show(many ? `${plural(many, 'quadra pronta', 'quadras prontas')}. Confira e salve o território.`
          : geo ? 'Aproxime o mapa e marque a borda do território. O app sugere as quadras pelas ruas.' : 'Quadra é cada quarteirão do mapa. Aproxime o mapa e toque em "Desenhar quadra".',
        `${geo ? (border ? tool('hint', 'Sugerir quadras', many ? '' : 'dark') + tool('border', 'Refazer a borda') : tool('border', 'Marcar a borda', many ? '' : 'dark')) : ''}${tool('area', many ? 'Desenhar outra quadra' : 'Desenhar quadra', geo ? '' : 'dark')}${tool('point', 'Marcar só um ponto')}`);
      }
    };
    const idle = () => { drawing = null; placing = false; bordering = false; hints = null; };
    const remake = () => { hints.list = suggest(t.view.border, hints.streets, hints); };
    const propose = async () => {
      idle(); const mine = hints = { busy: true, list: [], off: [], cuts: [], joins: [] };
      map.fitBounds(L.latLngBounds(t.view.border).pad(0.08), { animate: false }); update();
      try {
        const streets = await fetchStreets(t.view.border);
        if (hints !== mine) return;
        hints.streets = streets; remake(); hints.busy = false;
        if (hints.list.length < 2) toast(streets.length ? 'As ruas desta região não formam quadras. Use "Dividir uma" para separar.' : 'Este lugar ainda não tem ruas no mapa. Use "Dividir uma" para separar.');
      } catch (e) { if (hints !== mine) return; idle(); toast(e.message); }
      update();
    };
    const accept = () => { const list = chosen(); idle(); t.blocks = list.map((b, i) => ({ label: String(i + 1), shape: b.shape })); unsaved = true; rows(); update(); };
    // As sugestões entram no lugar das quadras que já existem.
    const startHints = () => (t.blocks.length
      ? confirmBox({ title: 'Trocar as quadras?', text: 'As quadras atuais dão lugar às sugeridas. As marcações delas são apagadas quando você salvar.', action: 'Sugerir', run: async () => { propose(); } })
      : propose());
    const tapHint = (e) => {
      if (hints.busy) return;
      const at = [e.latlng.lat, e.latlng.lng], b = hints.list.find((x) => contains(x.shape, at));
      if (hints.pick === 'cut') {
        hints.cut.push(at);
        if (hints.cut.length === 2) {
          const before = hints.list.length; hints.cuts.push(hints.cut); remake();
          if (hints.list.length <= before) { hints.cuts.pop(); remake(); toast('O risco não atravessou a quadra. Toque um pouco para fora dela, dos dois lados.'); }
          hints.pick = hints.cut = null;
        }
      } else if (!b) return;
      else if (hints.pick === 'join') {
        if (!hints.first) hints.first = b.inside;
        else if (!contains(b.shape, hints.first)) {
          hints.joins.push([hints.first, b.inside]);
          try { remake(); } catch (err) { hints.joins.pop(); toast(err.message); }
          hints.pick = hints.first = null;
        }
      } else if (isOff(b)) hints.off = hints.off.filter((q) => !contains(b.shape, q));
      else hints.off.push(b.inside);
    };
    const rows = () => {
      $('#rows').innerHTML = t.blocks.map((b, i) => `<div class="edit-quad"><input data-i="${i}" aria-label="Número da quadra" maxlength="20" value="${h(b.label)}"><button type="button" class="btn bad" data-x="${i}">Apagar</button></div>`).join('');
    };
    const add = (shape) => { t.blocks.push({ label: nextLabel(), shape: shape.map((p) => [+p.lat.toFixed(6), +p.lng.toFixed(6)]) }); drawing = null; placing = false; unsaved = true; rows(); };
    const update = () => { paint(); controls(); };

    const close = () => {
      if (!bordering) { add(drawing); return; }
      t.view = { ...t.view, border: drawing.map((q) => [+q.lat.toFixed(6), +q.lng.toFixed(6)]) }; unsaved = true; idle(); startHints();
    };

    const showMap = async () => {
      step3.style.display = t.kind ? '' : 'none';
      $('#photo').classList.toggle('dark', t.kind === 'image'); $('#sat').classList.toggle('dark', t.kind === 'map' && !t.fromFile); $('#kml').classList.toggle('dark', !!t.fromFile);
      $('#photo span').textContent = t.kind === 'image' ? 'Trocar a foto' : 'Usar foto do cartão';
      if (!t.kind) return;
      $('#search').style.display = t.kind === 'map' ? '' : 'none';
      map = await buildMap('page', $('#map'), t, image?.data);
      if (!map) return;
      layer = L.layerGroup().addTo(map); idle();
      map.on('click', (e) => {
        if (hints) tapHint(e);
        else if (placing) add([e.latlng]);
        else if (drawing) {
          // Tocar de novo no primeiro canto também fecha a quadra.
          if (drawing.length > 2 && map.latLngToContainerPoint(drawing[0]).distanceTo(e.containerPoint) < 22) close();
          else if (drawing.length < 200) drawing.push(e.latlng);
        } else return;
        update();
      });
      rows(); update();
    };
    // Trocar o tipo de mapa invalida os desenhos, porque as posições são de outro mapa.
    const change = (run) => (t.blocks.length
      ? confirmBox({ title: 'Trocar o mapa?', text: 'As quadras desenhadas no mapa atual serão apagadas, com as marcações delas.', action: 'Trocar', danger: true, run })
      : run());

    $('#photo input').onchange = async (e) => {
      const file = e.target.files[0]; e.target.value = ''; error.textContent = '';
      if (!file) return;
      try {
        const next = await shrink(file);
        change(async () => { image = next; Object.assign(t, { kind: 'image', fromFile: false, view: null, imageId: null, imgW: next.w, imgH: next.h, blocks: [] }); unsaved = true; await showMap(); });
      } catch (err) { toast(err.message); }
    };
    $('#kml input').onchange = async (e) => {
      const file = e.target.files[0]; e.target.value = '';
      if (!file) return;
      if (demo) { toast('O arquivo do My Maps só funciona no app publicado. Aqui, use uma foto.'); return; }
      try {
        const areas = await readBorders(file);
        const use = (area) => (areaKm2(area.points) > 3 ? confirmBox({
          title: 'Esta borda é bem grande', text: 'Parece ser a congregação inteira. O app pode dividir em vários territórios de uma vez, já com as quadras.', action: 'Dividir em territórios',
          run: async () => { wholeBorder = area; unsaved = false; go('sugerir'); },
        }) : one(area));
        const one = (area) => change(async () => {
          image = null; unsaved = true;
          Object.assign(t, { kind: 'map', fromFile: true, imageId: null, view: { center: area.points[0], zoom: 16, border: area.points }, blocks: [] });
          if (area.name && !form.name.value) form.name.value = area.name.slice(0, 100);
          await showMap(); step3.scrollIntoView({ block: 'start' }); propose();
        });
        pickArea(areas, 'Qual é este território?', use);
      } catch (err) { toast(err.message); }
    };
    $('#sat').onclick = () => {
      if (demo) { toast('O mapa da cidade só funciona no app publicado. Aqui, use uma foto.'); return; }
      if (t.kind !== 'map') change(async () => { image = null; const near = state.territories.find((x) => x.kind === 'map'); let start = null; if (near) { const other = await api('territory', { id: near.id }); start = { center: other.blocks[0]?.shape[0] || other.view?.center, zoom: 16 }; if (!start.center) start = null; } Object.assign(t, { kind: 'map', imageId: null, view: start, blocks: [] }); unsaved = true; await showMap(); });
    };
    tools.onclick = (e) => {
      const kind = e.target.dataset.t;
      if (!kind) return;
      if (kind === 'area') drawing = [];
      if (kind === 'border') { drawing = []; bordering = true; }
      if (kind === 'point') placing = true;
      if (kind === 'undo') drawing.pop();
      if (kind === 'cancel' || kind === 'drop') idle();
      if (kind === 'close') close();
      if (kind === 'hint') startHints();
      if (kind === 'accept') accept();
      if (kind === 'join' || kind === 'cut') Object.assign(hints, { pick: kind, first: null, cut: kind === 'cut' ? [] : null });
      if (kind === 'unpick') Object.assign(hints, { pick: null, first: null, cut: null });
      update();
    };
    $('#rows').oninput = (e) => { t.blocks[e.target.dataset.i].label = e.target.value; paint(); };
    $('#rows').onclick = (e) => {
      const i = e.target.dataset.x;
      if (i === undefined) return;
      const erase = async () => { t.blocks.splice(i, 1); unsaved = true; rows(); update(); };
      if (t.blocks[i].records?.length) confirmBox({ title: `Apagar a quadra ${t.blocks[i].label}?`, text: 'O histórico dela será apagado quando você salvar.', action: 'Apagar', danger: true, run: erase }); else erase();
    };
    const find = async () => {
      const q = $('#place').value.trim();
      if (!q) return;
      try {
        const res = await fetch(`https://nominatim.openstreetmap.org/search?format=jsonv2&limit=1&accept-language=pt-BR&q=${encodeURIComponent(q)}`);
        const [hit] = await res.json();
        if (!hit) { toast('Não encontrei. Tente a cidade e o estado.'); return; }
        const [s, n, w, e] = hit.boundingbox.map(Number); map.fitBounds([[s, w], [n, e]], { maxZoom: 18 });
      } catch { toast('A busca não respondeu. Você pode achar o lugar movendo o mapa.'); }
    };
    $('#find').onclick = find;
    $('#place').onkeydown = (e) => { if (e.key === 'Enter') { e.preventDefault(); find(); } };
    $('#here').onclick = () => navigator.geolocation?.getCurrentPosition((p) => map.setView([p.coords.latitude, p.coords.longitude], 17), () => toast('O aparelho não liberou a localização.'));
    if (id) $('#del').onclick = () => confirmBox({ title: `Excluir o território ${t.number}?`, text: 'O mapa, as marcações e o histórico dele serão apagados. Não dá para desfazer.', action: 'Excluir', danger: true, run: async () => { await api('remove', { id }); unsaved = false; go(''); } });

    onSubmit(form, async (d) => {
      if (!t.kind) throw new Error('Escolha o mapa: foto do cartão ou mapa da cidade.');
      // Quadra ainda aberta: com três cantos ou mais ela entra; com menos, não há o que guardar.
      if (hints?.busy) throw new Error('Espere as sugestões de quadras aparecerem.');
      if (hints) accept();
      if (drawing?.length > 2 && !bordering) add(drawing);
      idle(); update();
      if (image && !t.imageId) { t.imageId = (await api('upload', { data: image.data })).id; images.set(t.imageId, image.data); }
      const c = t.kind === 'map' && map.getCenter();
      const saved = await api('save', { id, number: d.number, name: d.name, notes: d.notes, group: d.group, kind: t.kind, imageId: t.imageId, imgW: t.imgW, imgH: t.imgH, view: c ? { center: [c.lat, c.lng], zoom: map.getZoom(), border: t.view?.border } : null, blocks: t.blocks.map(({ id: block, label, shape }) => ({ id: block, label, shape })) });
      unsaved = false; toast('Território salvo.'); go(`territorio-${saved.id}`);
    });
    await showMap();
  },

  async pessoas(_, current) {
    const { people } = await api('people');
    if (!current()) return;
    view.innerHTML = `<div class="narrow">${header('Pessoas e acessos', 'menu', '<button class="btn main" id="add">Criar</button>')}
      ${people.filter((p) => p.admin).length < 2 ? '<p class="note">Escolha também um segundo administrador. Se você perder a senha, só ele pode criar outra para você.</p>' : ''}
      <div class="card">${people.map((p, i) => `<button class="btn between" data-i="${i}"><span style="text-align:left"><b>${h(p.name)}</b><br><small class="muted">${h(p.username)}${p.admin ? ' · administrador' : p.role ? ' · servo de territórios' : ''}${team(p.group_id) ? ` · ${h(teamName(p.group_id))}` : ''}${p.must_change ? ' · ainda não entrou' : ''}</small></span><span aria-hidden="true">›</span></button>`).join('')}</div></div>`;
    $('#add').onclick = () => personDialog();
    $$('[data-i]', view).forEach((b) => { b.onclick = () => personDialog(people[b.dataset.i]); });
  },

  // Grupos: nome, cor e área. Com as áreas marcadas, as quadras são divididas de novo sem que um território atravesse dois grupos.
  async grupos(_, current) {
    await refresh();
    const [{ blocks, border }, { people }] = await Promise.all([api('map'), api('people')]);
    if (!current()) return;
    const { groups, territories } = state, marked = groups.filter((g) => g.area);
    view.innerHTML = `${header('Grupos', 'menu', '<button class="btn main" id="add">Criar</button>')}
      <p class="note">Cada pessoa abre os territórios do seu grupo e os do campo em conjunto, que ficam em verde. Para colocar alguém em um grupo, use <a href="#pessoas"><b>Pessoas e acessos</b></a>.</p>
      <div class="list">${groups.map((g, i) => `<div class="card"><h2>${dot(g.color)} ${h(g.name)}</h2><small class="muted">${plural(territories.filter((t) => t.group_id === g.id).length, 'território', 'territórios')} · ${plural(people.filter((p) => p.group_id === g.id).length, 'pessoa', 'pessoas')}</small>
        <div class="row fill"><button class="btn" data-edit="${i}">Nome e cor</button>${blocks.length ? `<button class="btn" data-area="${i}">${g.area ? 'Ajustar a área' : 'Marcar a área'}</button>` : ''}</div></div>`).join('') || '<p class="muted">Nenhum grupo ainda.</p>'}</div>
      ${groups.length && blocks.length ? `<section class="stack" id="areas"><p id="tip" class="note"></p><div class="map" id="map"></div><div class="row fill" id="tools"></div></section>` : ''}
      ${marked.length ? `<form class="card" id="split"><h2>Dividir pelos grupos</h2><p>As quadras dentro de cada área viram territórios daquele grupo, com números novos. As marcações das quadras continuam.</p>
        <label class="f">Quadras em cada território, mais ou menos<select name="size">${[5, 8, 10, 15, 20, 30].map((n) => `<option ${n === 10 ? 'selected' : ''}>${n}</option>`).join('')}</select></label>
        <label class="check"><input type="checkbox" name="fill" checked>Preencher o que está sem quadra dentro das áreas</label>
        <p class="err"></p><button class="btn main">Dividir as quadras</button></form>` : ''}`;
    $('#add').onclick = () => groupDialog();
    $$('[data-edit]', view).forEach((b) => { b.onclick = () => groupDialog(groups[b.dataset.edit]); });
    if ($('#areas')) {
      const map = await buildMap('page', $('#map'), { kind: 'map', blocks: [], view: { center: blocks[0][1][0], zoom: 14 } });
      const mids = [0, 1].map((i) => blocks.map(([, s]) => s[0][i]).sort((a, b) => a - b)[blocks.length >> 1]), close = blocks.map(([, s]) => s).filter((s) => L.latLng(mids).distanceTo(s[0]) < 2500);
      map.fitBounds(L.latLngBounds([...close.flat(), ...marked.flatMap((g) => g.area)]).pad(0.03), { animate: false });
      drawBorder(map, { view: { border } });
      blocks.forEach(([, shape, id]) => { if (shape.length > 2) L.polygon(shape, { color: teamColor(id), weight: 1, fillOpacity: 0.4, interactive: false }).addTo(map); });
      const layer = L.layerGroup().addTo(map);
      let open = null, pts = [];
      const update = () => {
        layer.clearLayers();
        groups.forEach((g) => { if (g.area && g !== open) L.polygon(g.area, { color: g.color, weight: 4, dashArray: '10 8', fill: false, interactive: false }).addTo(layer); });
        $('#tip').textContent = !open ? 'As linhas tracejadas são as áreas dos grupos. Para mudar uma, use os botões acima.' : pts.length < 3 ? `Área de ${open.name}: toque no mapa, em cada canto dela.` : `Área de ${open.name}: arraste um canto para mudar, ou toque no mapa para pôr mais um.`;
        $('#tools').innerHTML = open ? `<button class="btn main" data-t="ok" ${pts.length < 3 ? 'disabled' : ''}>Área pronta</button><button class="btn" data-t="undo" ${pts.length ? '' : 'disabled'}>Apagar último canto</button><button class="btn" data-t="new" ${pts.length ? '' : 'disabled'}>Começar de novo</button><button class="btn plain" data-t="off">Desistir</button>` : '';
        if (!open) return;
        const shape = L.polygon(pts, { color: open.color, weight: 5, fillOpacity: 0.15, interactive: false }).addTo(layer);
        pts.forEach((p, i) => L.marker(p, { draggable: true, title: `Canto ${i + 1}`, icon: L.divIcon({ className: 'tag corner', iconSize: [26, 26], html: `<span>${i + 1}</span>` }) })
          .on('drag', (e) => { pts[i] = [e.latlng.lat, e.latlng.lng]; shape.setLatLngs(pts); }).on('dragend', () => { unsaved = true; }).addTo(layer));
      };
      map.on('click', (e) => { if (open) { pts.push([e.latlng.lat, e.latlng.lng]); unsaved = true; update(); } });
      $$('[data-area]', view).forEach((b) => { b.onclick = () => { open = groups[b.dataset.area]; pts = structuredClone(open.area || []); update(); $('#areas').scrollIntoView({ block: 'start' }); }; });
      $('#tools').onclick = async (e) => {
        const kind = e.target.dataset.t;
        if (kind === 'undo') pts.pop();
        if (kind === 'new') pts = [];
        if (kind === 'off') { open = null; unsaved = false; }
        if (kind === 'ok') try { await api('group', { ...open, area: pts }); unsaved = false; toast('Área salva.'); keepScroll(); return; } catch (err) { toast(err.message); }
        if (kind) update();
      };
      update();
    }
    if (marked.length) onSubmit($('#split'), (d) => confirmBox({ title: 'Dividir as quadras pelos grupos?', text: 'Os territórios dentro das áreas são refeitos, com nome e número novos. As marcações das quadras continuam, mas o histórico de entregas desses territórios e a designação deles para as saídas são apagados.', action: 'Dividir', run: () => splitByGroup(blocks, border, marked, +d.size, !!d.fill) }));
  },

  ajustes() {
    const { name, code } = state.space;
    view.innerHTML = `<div class="narrow">${header('Congregação', 'menu')}
      <form class="card" id="rename"><label class="f">Nome<input name="name" required maxlength="80" value="${h(name)}"></label>${state.many ? `<p>Código para entrar: <span class="code">${h(code)}</span></p>` : ''}<p class="err"></p><button class="btn main">Salvar nome</button></form>
      <div class="card"><h2>Cópia de segurança</h2><p>Guarda num arquivo todos os territórios, mapas, o histórico e as saídas de campo. Os acessos das pessoas e a lista de territórios de cada saída não entram.</p>
        <button class="btn" id="export">Baixar cópia</button><label class="btn" id="import"><input type="file" accept=".json,application/json"><span>Trazer de uma cópia</span></label><p class="muted small" id="busy" role="status"></p></div>
      <div class="card"><h2>Apagar tudo</h2><p>Apaga a congregação, os territórios e os acessos de todos. Não dá para desfazer.</p><button class="btn bad" id="wipe">Apagar a congregação</button></div></div>`;
    onSubmit($('#rename'), async (d) => { await api('rename', d); await refresh(); toast('Nome salvo.'); render(); });
    const busy = $('#busy');
    $('#export').onclick = async (e) => {
      if (demo) { toast('A cópia só funciona no app publicado.'); return; }
      e.target.disabled = true;
      try {
        await refresh();
        const out = [];
        for (const { id } of state.territories) {
          busy.textContent = `Lendo ${out.length + 1} de ${state.territories.length}…`;
          const t = await api('territory', { id });
          out.push({ ...t, image: t.imageId ? (await api('image', { id: t.imageId })).data : null });
        }
        const a = document.createElement('a');
        a.href = URL.createObjectURL(new Blob([JSON.stringify({ app: 'territorios', version: 1, border: (await api('map')).border, groups: state.groups, outings: (await api('outings')).outings, territories: out })], { type: 'application/json' }));
        a.download = `territorios-${today()}.json`; a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 60000);
        busy.textContent = `Cópia pronta: ${plural(out.length, 'território', 'territórios')}.`;
      } catch (err) { busy.textContent = err.message; } finally { e.target.disabled = false; }
    };
    $('#import input').onchange = async (e) => {
      const file = e.target.files[0]; e.target.value = '';
      if (!file) return;
      let list, limit, teams, trips;
      try { const data = JSON.parse(await file.text()); if (data.app !== 'territorios' || !Array.isArray(data.territories)) throw 0; list = data.territories; limit = data.border; teams = data.groups || []; trips = data.outings || []; }
      catch { toast('Este arquivo não é uma cópia deste app.'); return; }
      confirmBox({ title: 'Trazer desta cópia?', text: `${plural(list.length, 'território será incluído', 'territórios serão incluídos')}. Os que já estão no app continuam como estão, então os repetidos aparecem duas vezes.`, action: 'Trazer', run: async () => {
        let n = 0;
        try {
          const ids = {};
          for (const g of teams) ids[g.id] = state.groups.find((x) => x.name === g.name)?.id || (await api('group', { name: g.name, color: g.color, area: g.area })).id;
          for (const t of list) {
            busy.textContent = `Trazendo ${n + 1} de ${list.length}…`;
            const imageId = t.image ? (await api('upload', { data: t.image })).id : null;
            await api('restore', { ...t, group: ids[t.group], image: undefined, imageId }); n += 1;
          }
          for (const o of trips) await api('outing', { ...o, id: undefined, group_id: ids[o.group_id] });
          if (limit && !(await api('map')).border) await api('border', { points: limit });
        } catch (err) { throw new Error(`Parou no território ${n + 1} de ${list.length}: ${err.message}`); } finally { busy.textContent = `${n} de ${list.length} trazidos.`; }
      } });
    };
    $('#wipe').onclick = () => {
      openDialog(`<h2>Apagar a congregação?</h2><p>Para confirmar, digite o nome: <b>${h(name)}</b></p><form><label class="f">Nome<input name="confirm" required autocomplete="off"></label><p class="err"></p><div class="row fill"><button type="button" class="btn" data-close>Cancelar</button><button class="btn bad">Apagar tudo</button></div></form>`);
      onSubmit($('form', dialog), async (d) => { await api('delete-space', { confirm: d.confirm.trim() }); images.clear(); store.set('code', ''); await refresh(); dialog.close(); go('inicio'); });
    };
  },
};

async function splitByGroup(blocks, border, marked, target, fill) {
  const list = blocks.filter(([, s]) => s.length > 2).map(([from, shape, , id]) => ({ id, from, shape, inside: [0, 1].map((i) => shape.reduce((n, q) => n + q[i], 0) / shape.length) }));
  const areas = marked.map((g) => g.area), parts = byArea(list, areas), moved = parts.flat();
  const spots = [...moved.flatMap((b) => b.shape), ...areas.flat()], lats = spots.map((q) => q[0]), lngs = spots.map((q) => q[1]);
  const [s, n, w, e] = [Math.min(...lats), Math.max(...lats), Math.min(...lngs), Math.max(...lngs)];
  const roads = await fetchStreets([[s, w], [s, e], [n, e], [n, w]]);
  if (fill) fillGaps(border, areas, list.map((b) => b.shape), roads).forEach((b) => { parts[b.area].push(b); });
  if (!parts.flat().length) throw new Error('Não há quadras dentro das áreas marcadas.');
  const made = parts.flatMap((part, i) => inOrder([group(part, target)], roads.places).map((g) => ({ group: marked[i].id, list: g })));
  // Território que ainda tem quadra fora das áreas continua, com o que sobrou.
  const gone = new Set(moved.map((b) => b.id)), left = new Set(blocks.filter(([, , , id]) => !gone.has(id)).map(([id]) => id)), touched = new Set(moved.map((b) => b.from));
  const keep = state.territories.filter((t) => left.has(t.id) || !touched.has(t.id)).sort(byNumber), names = nameAll(made.map((m) => m.list), roads, keep.map((t) => t.name));
  await api('divide', {
    territories: made.map((m, i) => ({ number: String(i + 1), name: names[i], group: m.group, center: m.list[0].inside, blocks: m.list.map((b) => b.id || b.shape) })),
    keep: keep.map((t, i) => [t.id, String(made.length + i + 1)]),
  });
  lastView = null; chosen = null; await refresh(); go(''); toast(`${plural(made.length, 'território', 'territórios')} nos grupos.`);
}

function groupDialog(g) {
  const used = new Set(state.groups.map((x) => x.color)), first = g?.color || PALETTE.find(([c]) => !used.has(c))?.[0];
  openDialog(`<h2>${g ? h(g.name) : 'Criar grupo'}</h2><form><label class="f">Nome<input name="name" required maxlength="40" value="${h(g?.name)}" autocomplete="off"></label>
    <fieldset class="colors"><legend>Cor</legend>${(g && !PALETTE.some(([c]) => c === g.color) ? [[g.color, 'Cor atual'], ...PALETTE] : PALETTE).map(([c, name]) => `<label><input type="radio" name="color" value="${c}" ${c === first ? 'checked' : ''} required>${dot(c)}${name}</label>`).join('')}</fieldset>
    <p class="err"></p><div class="row fill"><button type="button" class="btn" data-close>Cancelar</button><button class="btn main">${g ? 'Salvar' : 'Criar grupo'}</button></div></form>${g ? '<button class="btn bad" id="gone">Excluir grupo</button>' : ''}`);
  onSubmit($('form', dialog), async (d) => { await api('group', { id: g?.id, area: g?.area, ...d }); dialog.close(); render(); });
  if (g) $('#gone').onclick = () => confirmBox({ title: `Excluir o grupo ${g.name}?`, text: 'Os territórios dele passam para o campo em conjunto, e as pessoas ficam sem grupo.', action: 'Excluir', danger: true, run: async () => { await api('remove-group', { id: g.id }); render(); } });
}

function nextNumber() {
  const n = state.territories.map((t) => /^\d+$/.test(t.number) && +t.number).filter(Boolean);
  return String(1 + Math.max(0, ...n));
}

function tempPassword() {
  const letters = 'abcdefghjkmnpqrstuvwxyz23456789';
  return [...crypto.getRandomValues(new Uint32Array(10))].map((n) => letters[n % 31]).join('');
}

function invite(name, username, password, isNew) {
  const { code } = state.space;
  const link = demo ? 'https://endereco-do-app' : `${location.origin}/${state.many ? `?c=${code}` : ''}`;
  const message = `Olá, ${name.split(' ')[0]}! ${isNew ? 'Seu acesso' : 'Sua senha nova'} para marcar os territórios:\n\n${link}\nUsuário: ${username}\nSenha provisória: ${password}\n\nNo primeiro acesso, você escolhe a sua própria senha.`;
  openDialog(`<h2>${isNew ? 'Acesso criado' : 'Senha nova criada'}</h2><p>Mande esta mensagem para ${h(name)}. A senha não aparece de novo.</p><p class="note pre">${h(message)}</p>
    <div class="row fill"><button class="btn" id="copy">Copiar</button>${demo ? '' : `<a class="btn main" target="_blank" rel="noopener" href="https://wa.me/?text=${encodeURIComponent(message)}">Enviar no WhatsApp</a>`}</div><button class="btn plain" data-close>Fechar</button>`);
  $('#copy').onclick = () => navigator.clipboard.writeText(message).then(() => toast('Copiado.'), () => toast('Selecione o texto e copie.'));
  dialog.addEventListener('close', () => { if (location.hash === '#pessoas') render(); }, { once: true });
}

const groupField = (id, none = 'Campo em conjunto') => `<label class="f">Grupo<select name="group"><option value="">${none}</option>${state.groups.map((g) => `<option value="${g.id}" ${g.id === id ? 'selected' : ''}>${h(g.name)}</option>`).join('')}</select></label>`;

const ROLES = [['', 'Dirigente', 'Abre os territórios do seu grupo, registra as quadras e vê a programação de campo.'], ['servo', 'Servo de territórios', 'Abre todos os territórios, cuida da programação de campo, entrega territórios e corrige registros.'], ['admin', 'Administrador', 'Faz tudo: também cadastra os mapas, os grupos e os acessos.']];

function personDialog(p) {
  const self = p?.id === state.me.id;
  openDialog(`<h2>${p ? h(p.name) : 'Criar acesso'}</h2><form><label class="f">Nome<input name="name" required maxlength="80" value="${h(p?.name)}" autocomplete="off"></label>
    ${p ? `<p>Usuário: <b>${h(p.username)}</b></p>` : userField.replace('autocomplete="username"', 'autocomplete="off"')}
    ${state.groups?.length ? groupField(p?.group_id, 'Nenhum') : ''}
    <label class="f">Tipo de acesso<select name="role">${ROLES.map(([key, title]) => `<option value="${key}" ${key === (p?.admin ? 'admin' : p?.role || '') ? 'selected' : ''}>${title}</option>`).join('')}</select></label><p class="muted small" id="can"></p>
    <p class="err"></p><div class="row fill"><button type="button" class="btn" data-close>Cancelar</button><button class="btn main">${p ? 'Salvar' : 'Criar acesso'}</button></div></form>
    ${p && !self ? '<div class="row fill"><button class="btn" id="reset">Criar senha nova</button><button class="btn bad" id="gone">Excluir acesso</button></div>' : ''}`);
  const form = $('form', dialog);
  if (!p) linkUsername(form);
  const explain = () => { $('#can').textContent = ROLES.find(([key]) => key === form.role.value)[2]; };
  form.role.onchange = explain; explain();
  onSubmit(form, async (d) => {
    const isAdmin = d.role === 'admin', servo = d.role === 'servo';
    if (p) { await api('person', { id: p.id, name: d.name, admin: isAdmin, servo, group: d.group }); dialog.close(); if (self) await refresh(); render(); return; }
    const password = tempPassword(), username = d.username.trim().toLowerCase();
    await api('person', { name: d.name, username, admin: isAdmin, servo, group: d.group, key: await passKey(password, state.space.code, username) });
    invite(d.name.trim(), username, password, true);
  });
  if (p && !self) {
    $('#reset').onclick = async (e) => {
      e.target.disabled = true;
      try { const password = tempPassword(); await api('reset', { id: p.id, key: await passKey(password, state.space.code, p.username) }); invite(p.name, p.username, password, false); }
      catch (err) { $('.err', form).textContent = err.message; e.target.disabled = false; }
    };
    $('#gone').onclick = () => confirmBox({ title: `Excluir o acesso de ${p.name}?`, text: 'A pessoa não entra mais no app. O que ela já marcou continua registrado.', action: 'Excluir', danger: true, run: async () => { await api('remove-person', { id: p.id }); render(); } });
  }
}

try { await refresh(); } catch (e) { toast(e.message); }
render();
