// Servidor do app de territórios. Normalmente cada cópia atende uma congregação só: depois
// que ela é criada, ninguém mais cria outra. Com a variável VARIAS_CONGREGACOES = "sim", um
// endereço atende várias. Cada congregação é um "espaço" (space) e
// toda consulta filtra por space_id, que vem da sessão e nunca do navegador.

const TABLES = [
  `CREATE TABLE IF NOT EXISTS spaces (id TEXT PRIMARY KEY, code TEXT UNIQUE NOT NULL, name TEXT NOT NULL, created_at INTEGER NOT NULL)`,
  `CREATE TABLE IF NOT EXISTS users (id TEXT PRIMARY KEY, space_id TEXT NOT NULL, username TEXT NOT NULL, name TEXT NOT NULL, admin INTEGER NOT NULL DEFAULT 0, salt TEXT NOT NULL, hash TEXT NOT NULL, must_change INTEGER NOT NULL DEFAULT 0, UNIQUE(space_id, username))`,
  `CREATE TABLE IF NOT EXISTS sessions (hash TEXT PRIMARY KEY, user_id TEXT NOT NULL, expires INTEGER NOT NULL)`,
  `CREATE INDEX IF NOT EXISTS sessions_user ON sessions(user_id)`,
  `CREATE TABLE IF NOT EXISTS territories (id TEXT PRIMARY KEY, space_id TEXT NOT NULL, number TEXT NOT NULL, name TEXT NOT NULL, notes TEXT NOT NULL DEFAULT '', kind TEXT NOT NULL, image_id TEXT, img_w INTEGER, img_h INTEGER, view TEXT, created_at INTEGER NOT NULL)`,
  `CREATE INDEX IF NOT EXISTS territories_space ON territories(space_id)`,
  `CREATE TABLE IF NOT EXISTS blocks (id TEXT PRIMARY KEY, territory_id TEXT NOT NULL, space_id TEXT NOT NULL, pos INTEGER NOT NULL, label TEXT NOT NULL, shape TEXT NOT NULL, status INTEGER NOT NULL DEFAULT 0, worked_on TEXT, note TEXT NOT NULL DEFAULT '', strokes TEXT NOT NULL DEFAULT '[]', updated_by TEXT)`,
  `CREATE INDEX IF NOT EXISTS blocks_territory ON blocks(territory_id)`,
  `CREATE INDEX IF NOT EXISTS blocks_space ON blocks(space_id)`,
  `CREATE TABLE IF NOT EXISTS assignments (id TEXT PRIMARY KEY, territory_id TEXT NOT NULL, space_id TEXT NOT NULL, person TEXT NOT NULL, out_on TEXT NOT NULL, in_on TEXT, done INTEGER, total INTEGER)`,
  `CREATE INDEX IF NOT EXISTS assignments_territory ON assignments(territory_id)`,
  `CREATE INDEX IF NOT EXISTS assignments_space ON assignments(space_id)`,
  `CREATE TABLE IF NOT EXISTS images (id TEXT PRIMARY KEY, space_id TEXT NOT NULL, data TEXT NOT NULL, created_at INTEGER NOT NULL)`,
  `CREATE INDEX IF NOT EXISTS images_space ON images(space_id)`,
  `CREATE TABLE IF NOT EXISTS borders (space_id TEXT PRIMARY KEY, points TEXT NOT NULL)`,
  `CREATE TABLE IF NOT EXISTS attempts (key TEXT PRIMARY KEY, count INTEGER NOT NULL, reset_at INTEGER NOT NULL)`,
];

const DAY = 86400000;
const SESSION_DAYS = 90;
const MAX_IMAGE = 1500000;

export class Fail extends Error {
  constructor(status, message) { super(message); this.status = status; }
}
const bad = (message) => { throw new Fail(400, message); };

const hex = (buf) => [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');
const random = (bytes) => hex(crypto.getRandomValues(new Uint8Array(bytes)));
const sha = async (text) => hex(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text)));

function newCode() {
  const letters = 'abcdefghjkmnpqrstuvwxyz23456789';
  // 248 = 8 * 31: descarta o resto para não favorecer nenhuma letra.
  let out = '';
  while (out.length < 8) for (const b of crypto.getRandomValues(new Uint8Array(8))) if (b < 248 && out.length < 8) out += letters[b % 31];
  return out;
}

const text = (value, max, label, required = true) => {
  const out = String(value ?? '').trim();
  if (required && !out) bad(`Preencha: ${label}.`);
  if (out.length > max) bad(`${label}: use até ${max} letras.`);
  return out;
};
const date = (value) => {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value) || Number.isNaN(Date.parse(value))) bad('Data inválida.');
  return value;
};
const username = (value) => {
  const out = String(value ?? '').trim().toLowerCase();
  if (!/^[a-z0-9._-]{3,30}$/.test(out)) bad('O usuário deve ter de 3 a 30 letras sem acento, números, ponto ou traço.');
  return out;
};
// O navegador nunca manda a senha: manda uma chave derivada dela (PBKDF2, 200 mil voltas).
const passKey = (value) => (/^[0-9a-f]{64}$/.test(value) ? value : bad('Senha inválida.'));

const isPoint = (p) => Array.isArray(p) && p.length === 2 && p.every(Number.isFinite);
const points = (list, max) => {
  if (!Array.isArray(list) || !list.length || list.length > max || !list.every(isPoint)) bad('Desenho inválido.');
  return list;
};
const strokes = (list) => {
  if (!Array.isArray(list) || list.length > 60) bad('Desenho grande demais. Limpe e desenhe de novo.');
  const out = JSON.stringify(list.map((line) => points(line, 600)));
  if (out.length > 200000) bad('Desenho grande demais. Limpe e desenhe de novo.');
  return out;
};

async function limit(db, key, max, ms) {
  const now = Date.now();
  const row = await db.prepare(
    `INSERT INTO attempts (key, count, reset_at) VALUES (?1, 1, ?2)
     ON CONFLICT(key) DO UPDATE SET count = CASE WHEN reset_at < ?3 THEN 1 ELSE count + 1 END,
       reset_at = CASE WHEN reset_at < ?3 THEN ?2 ELSE reset_at END RETURNING count`,
  ).bind(await sha(key), now + ms, now).first();
  if (row.count > max) throw new Fail(429, 'Muitas tentativas. Espere um pouco e tente de novo.');
}

async function startSession(db, userId) {
  const token = random(32);
  await db.batch([
    db.prepare('DELETE FROM sessions WHERE expires < ?').bind(Date.now()),
    db.prepare('INSERT INTO sessions (hash, user_id, expires) VALUES (?, ?, ?)').bind(await sha(token), userId, Date.now() + SESSION_DAYS * DAY),
  ]);
  return `s=${token}; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=${SESSION_DAYS * 86400}`;
}

const cookieToken = (request) => /(?:^|;\s*)s=([0-9a-f]{64})/.exec(request.headers.get('cookie') || '')?.[1];

async function currentUser(db, request) {
  const token = cookieToken(request);
  if (!token) return null;
  return db.prepare(
    `SELECT u.id, u.space_id, u.username, u.name, u.admin, u.must_change, s.name AS space_name, s.code
     FROM sessions x JOIN users u ON u.id = x.user_id JOIN spaces s ON s.id = u.space_id
     WHERE x.hash = ? AND x.expires > ?`,
  ).bind(await sha(token), Date.now()).first();
}

const territoryOf = async (db, me, id) =>
  (await db.prepare('SELECT * FROM territories WHERE id = ? AND space_id = ?').bind(String(id), me.space_id).first())
  || bad('Este território não existe mais.');

const memberOf = async (db, me, id) =>
  (await db.prepare('SELECT * FROM users WHERE id = ? AND space_id = ?').bind(String(id), me.space_id).first())
  || bad('Esta pessoa não está mais na lista.');

const adminCount = (db, me) => db.prepare('SELECT COUNT(*) AS n FROM users WHERE space_id = ? AND admin = 1').bind(me.space_id).first('n');

// Ações abertas, sem login.
const open = {
  async create({ db, body, ip, many }) {
    const space = text(body.space, 80, 'Nome da congregação');
    const name = text(body.name, 80, 'Seu nome');
    const user = username(body.username);
    const key = passKey(body.key);
    const code = String(body.code || '');
    if (!/^[a-z0-9]{8}$/.test(code)) bad('Código inválido.');
    await limit(db, `create|${ip}`, 5, DAY);
    const spaceId = random(12), userId = random(12), salt = random(16);
    const [made] = await db.batch([
      db.prepare('INSERT INTO spaces (id, code, name, created_at) SELECT ?1, ?2, ?3, ?4 WHERE ?5 = 1 OR NOT EXISTS (SELECT 1 FROM spaces)').bind(spaceId, code, space, Date.now(), many ? 1 : 0),
      db.prepare('INSERT INTO users (id, space_id, username, name, admin, salt, hash) SELECT ?1, id, ?2, ?3, 1, ?4, ?5 FROM spaces WHERE id = ?6').bind(userId, user, name, salt, await sha(salt + key), spaceId),
    ]);
    if (!made.meta.changes) throw new Fail(403, 'Este app já é de uma congregação. Peça o seu acesso ao administrador dela.');
    return { cookie: await startSession(db, userId) };
  },
  // O código entra no cálculo da chave da senha, por isso é sorteado antes de criar.
  async code() { return { code: newCode() }; },
  async space({ db, body }) {
    const row = await db.prepare('SELECT name FROM spaces WHERE code = ?').bind(String(body.code || '').trim().toLowerCase()).first();
    return { name: row?.name || null };
  },
  async login({ db, body, ip }) {
    const code = String(body.code || '').trim().toLowerCase();
    const user = username(body.username);
    const key = passKey(body.key);
    await limit(db, `login-ip|${ip}`, 60, 15 * 60000);
    await limit(db, `login|${code}|${user}|${ip}`, 10, 15 * 60000);
    const row = await db.prepare('SELECT u.id, u.salt, u.hash FROM users u JOIN spaces s ON s.id = u.space_id WHERE s.code = ? AND u.username = ?').bind(code, user).first();
    if (!row || (await sha(row.salt + key)) !== row.hash) throw new Fail(401, 'Usuário ou senha não conferem.');
    return { cookie: await startSession(db, row.id) };
  },
  async logout({ db, request }) {
    const token = cookieToken(request);
    if (token) await db.prepare('DELETE FROM sessions WHERE hash = ?').bind(await sha(token)).run();
    return { cookie: 's=; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=0' };
  },
  async state({ db, me, many }) {
    // Numa cópia de uma congregação só, a tela de entrada já sabe qual é.
    if (!me) return { me: null, only: many ? null : await db.prepare('SELECT name, code FROM spaces LIMIT 1').first() };
    const territories = await db.prepare(
      `SELECT t.id, t.number, t.name, t.kind,
        (SELECT COUNT(*) FROM blocks b WHERE b.territory_id = t.id) AS total,
        (SELECT COUNT(*) FROM blocks b WHERE b.territory_id = t.id AND b.status = 2) AS done,
        (SELECT COUNT(*) FROM blocks b WHERE b.territory_id = t.id AND b.status = 1) AS partial,
        (SELECT MAX(worked_on) FROM blocks b WHERE b.territory_id = t.id AND b.status > 0) AS last,
        (SELECT person FROM assignments a WHERE a.territory_id = t.id AND a.in_on IS NULL) AS person,
        (SELECT out_on FROM assignments a WHERE a.territory_id = t.id AND a.in_on IS NULL) AS out_on,
        (SELECT MAX(in_on) FROM assignments a WHERE a.territory_id = t.id) AS closed_on
       FROM territories t WHERE t.space_id = ?`,
    ).bind(me.space_id).all();
    return {
      me: { id: me.id, name: me.name, username: me.username, admin: !!me.admin, mustChange: !!me.must_change },
      space: { name: me.space_name, code: me.code },
      many,
      territories: territories.results,
    };
  },
};

// Ações de quem já entrou.
const member = {
  async map({ db, me }) {
    const rows = await db.prepare(`SELECT b.territory_id AS id, b.shape FROM blocks b JOIN territories t ON t.id = b.territory_id WHERE t.space_id = ? AND t.kind = 'map' ORDER BY b.pos`).bind(me.space_id).all();
    const border = await db.prepare('SELECT points FROM borders WHERE space_id = ?').bind(me.space_id).first();
    return { border: JSON.parse(border?.points || 'null'), blocks: rows.results.map((b) => [b.id, JSON.parse(b.shape)]) };
  },
  async territory({ db, me, body }) {
    const t = await territoryOf(db, me, body.id);
    const [blocks, history] = await db.batch([
      db.prepare('SELECT id, label, shape, status, worked_on, note, strokes, updated_by FROM blocks WHERE territory_id = ? ORDER BY pos').bind(t.id),
      db.prepare('SELECT id, person, out_on, in_on, done, total FROM assignments WHERE territory_id = ? ORDER BY in_on IS NOT NULL, in_on DESC, out_on DESC').bind(t.id),
    ]);
    return {
      id: t.id, number: t.number, name: t.name, notes: t.notes, kind: t.kind, imageId: t.image_id, imgW: t.img_w, imgH: t.img_h,
      view: JSON.parse(t.view || 'null'),
      blocks: blocks.results.map((b) => ({ ...b, shape: JSON.parse(b.shape), strokes: JSON.parse(b.strokes) })),
      history: history.results,
    };
  },
  async image({ db, me, body }) {
    const row = await db.prepare('SELECT data FROM images WHERE id = ? AND space_id = ?').bind(String(body.id), me.space_id).first();
    return { data: row?.data || bad('A imagem do mapa não foi encontrada.') };
  },
  async mark({ db, me, body }) {
    const status = [0, 1, 2].includes(body.status) ? body.status : bad('Escolha a situação da quadra.');
    const result = await db.prepare('UPDATE blocks SET status = ?, worked_on = ?, note = ?, strokes = ?, updated_by = ? WHERE id = ? AND space_id = ?')
      .bind(status, status ? date(body.date) : null, text(body.note, 1000, 'Observações', false), status === 1 ? strokes(body.strokes || []) : '[]', me.name, String(body.id), me.space_id).run();
    if (!result.meta.changes) bad('Esta quadra não existe mais. Abra o território de novo.');
    return {};
  },
  async password({ db, me, body, request }) {
    const row = await memberOf(db, me, me.id);
    await limit(db, `password|${me.id}`, 10, 15 * 60000);
    if ((await sha(row.salt + passKey(body.old))) !== row.hash) bad('A senha atual não confere.');
    if (body.old === body.key) bad('Escolha uma senha diferente da atual.');
    const salt = random(16);
    await db.batch([
      db.prepare('UPDATE users SET salt = ?, hash = ?, must_change = 0 WHERE id = ?').bind(salt, await sha(salt + passKey(body.key)), me.id),
      db.prepare('DELETE FROM sessions WHERE user_id = ? AND hash <> ?').bind(me.id, await sha(cookieToken(request))),
    ]);
    return {};
  },
};

function readTerritory(body) {
  const kind = ['image', 'map'].includes(body.kind) ? body.kind : bad('Escolha o mapa do território.');
  const size = (n) => (Number.isInteger(n) && n > 0 && n < 20000 ? n : bad('Imagem inválida.'));
  const blocks = Array.isArray(body.blocks) && body.blocks.length <= 300 ? body.blocks : bad('Use até 300 quadras por território.');
  const v = body.view;
  return {
    number: text(body.number, 20, 'Número'), name: text(body.name, 100, 'Nome', false), notes: text(body.notes, 2000, 'Observações', false),
    kind, imageId: kind === 'image' ? String(body.imageId || '') || bad('Escolha a foto do mapa.') : null,
    imgW: kind === 'image' ? size(body.imgW) : null, imgH: kind === 'image' ? size(body.imgH) : null,
    view: kind === 'map' && v && isPoint(v.center) && Number.isFinite(v.zoom) ? JSON.stringify({ center: v.center, zoom: v.zoom, border: v.border ? points(v.border, 200) : undefined }) : null,
    blocks: blocks.map((b) => ({ ...b, label: text(b.label, 20, 'Número da quadra'), shape: JSON.stringify(points(b.shape, 200)) })),
  };
}

const ownImage = async (db, me, id) => {
  if (id && !(await db.prepare('SELECT id FROM images WHERE id = ? AND space_id = ?').bind(id, me.space_id).first())) bad('Envie a foto do mapa de novo.');
};

// Só administradores.
const admin = {
  async upload({ db, me, body }) {
    const data = String(body.data || '');
    if (data.length > MAX_IMAGE) bad('A foto ficou grande demais. Tente uma menor.');
    if (!/^data:image\/(jpeg|png|webp);base64,[A-Za-z0-9+/]+=*$/.test(data)) bad('Envie uma foto ou imagem.');
    const id = random(12);
    await db.batch([
      // Fotos enviadas e nunca usadas são apagadas depois de um dia.
      db.prepare('DELETE FROM images WHERE space_id = ?1 AND created_at < ?2 AND id NOT IN (SELECT image_id FROM territories WHERE space_id = ?1 AND image_id IS NOT NULL)').bind(me.space_id, Date.now() - DAY),
      db.prepare('INSERT INTO images (id, space_id, data, created_at) VALUES (?, ?, ?, ?)').bind(id, me.space_id, data, Date.now()),
    ]);
    return { id };
  },
  async save({ db, me, body }) {
    const t = readTerritory(body);
    await ownImage(db, me, t.imageId);
    const old = body.id ? await territoryOf(db, me, body.id) : null;
    const id = old?.id || random(12);
    const sql = [];
    if (old) {
      sql.push(db.prepare('UPDATE territories SET number=?, name=?, notes=?, kind=?, image_id=?, img_w=?, img_h=?, view=? WHERE id=?').bind(t.number, t.name, t.notes, t.kind, t.imageId, t.imgW, t.imgH, t.view, id));
      const existing = (await db.prepare('SELECT id FROM blocks WHERE territory_id = ?').bind(id).all()).results.map((b) => b.id);
      const keep = new Set(t.blocks.map((b) => b.id));
      for (const b of existing) if (!keep.has(b)) sql.push(db.prepare('DELETE FROM blocks WHERE id = ?').bind(b));
      t.blocks.forEach((b) => { if (!existing.includes(b.id)) b.id = null; });
    } else {
      sql.push(insertTerritory(db, me, id, t));
      t.blocks.forEach((b) => { b.id = null; });
    }
    t.blocks.forEach((b, pos) => sql.push(b.id
      ? db.prepare('UPDATE blocks SET pos=?, label=?, shape=? WHERE id=?').bind(pos, b.label, b.shape, b.id)
      : db.prepare('INSERT INTO blocks (id, territory_id, space_id, pos, label, shape) VALUES (?,?,?,?,?,?)').bind(random(12), id, me.space_id, pos, b.label, b.shape)));
    await db.batch(sql);
    return { id };
  },
  // Restaura um território da cópia de segurança, com marcações e histórico.
  async restore({ db, me, body }) {
    const t = readTerritory(body);
    await ownImage(db, me, t.imageId);
    const id = random(12);
    const sql = [insertTerritory(db, me, id, t)];
    t.blocks.forEach((b, pos) => {
      const status = [0, 1, 2].includes(b.status) ? b.status : 0;
      sql.push(db.prepare('INSERT INTO blocks (id, territory_id, space_id, pos, label, shape, status, worked_on, note, strokes, updated_by) VALUES (?,?,?,?,?,?,?,?,?,?,?)')
        .bind(random(12), id, me.space_id, pos, b.label, b.shape, status, status ? date(b.worked_on) : null, text(b.note, 1000, 'Observações', false), strokes(b.strokes || []), text(b.updated_by, 80, 'Nome', false)));
    });
    let openOne = false;
    for (const h of (Array.isArray(body.history) ? body.history : []).slice(0, 400)) {
      if (!h.in_on && openOne) continue;
      if (!h.in_on) openOne = true;
      sql.push(db.prepare('INSERT INTO assignments (id, territory_id, space_id, person, out_on, in_on, done, total) VALUES (?,?,?,?,?,?,?,?)')
        .bind(random(12), id, me.space_id, text(h.person, 80, 'Nome'), date(h.out_on), h.in_on ? date(h.in_on) : null, Number(h.done) || 0, Number(h.total) || 0));
    }
    await db.batch(sql);
    return { id };
  },
  async remove({ db, me, body }) {
    const t = await territoryOf(db, me, body.id);
    await db.batch([
      ...['blocks', 'assignments'].map((table) => db.prepare(`DELETE FROM ${table} WHERE territory_id = ?`).bind(t.id)),
      db.prepare('DELETE FROM territories WHERE id = ?').bind(t.id),
      db.prepare('DELETE FROM images WHERE id = ? AND id NOT IN (SELECT image_id FROM territories WHERE image_id IS NOT NULL)').bind(t.image_id || ''),
    ]);
    return {};
  },
  async assign({ db, me, body }) {
    const t = await territoryOf(db, me, body.id);
    const result = await db.prepare(
      `INSERT INTO assignments (id, territory_id, space_id, person, out_on)
       SELECT ?1, ?2, ?3, ?4, ?5 WHERE NOT EXISTS (SELECT 1 FROM assignments WHERE territory_id = ?2 AND in_on IS NULL)`,
    ).bind(random(12), t.id, me.space_id, text(body.person, 80, 'Com quem fica'), date(body.date)).run();
    if (!result.meta.changes) bad('Este território já está com alguém.');
    return {};
  },
  async finish({ db, me, body }) {
    const t = await territoryOf(db, me, body.id);
    const out = await db.prepare('SELECT out_on FROM assignments WHERE territory_id = ? AND in_on IS NULL').bind(t.id).first();
    if (!out) bad('Este território não está com ninguém.');
    if (date(body.date) < out.out_on) bad('A devolução não pode ser antes da entrega.');
    const sql = [db.prepare(
      `UPDATE assignments SET in_on = ?1, done = (SELECT COUNT(*) FROM blocks WHERE territory_id = ?2 AND status = 2),
       total = (SELECT COUNT(*) FROM blocks WHERE territory_id = ?2) WHERE territory_id = ?2 AND in_on IS NULL`,
    ).bind(body.date, t.id)];
    if (body.clear) sql.push(clearMarks(db, t.id));
    await db.batch(sql);
    return {};
  },
  async clear({ db, me, body }) {
    await clearMarks(db, (await territoryOf(db, me, body.id)).id).run();
    return {};
  },
  async people({ db, me }) {
    return { people: (await db.prepare('SELECT id, username, name, admin, must_change FROM users WHERE space_id = ? ORDER BY name COLLATE NOCASE').bind(me.space_id).all()).results };
  },
  async person({ db, me, body }) {
    const name = text(body.name, 80, 'Nome'), isAdmin = body.admin ? 1 : 0;
    if (body.id) {
      const row = await memberOf(db, me, body.id);
      if (row.admin && !isAdmin && (await adminCount(db, me)) < 2) bad('É preciso ficar pelo menos um administrador.');
      await db.prepare('UPDATE users SET name = ?, admin = ? WHERE id = ?').bind(name, isAdmin, row.id).run();
      return {};
    }
    const user = username(body.username), salt = random(16);
    if (await db.prepare('SELECT 1 FROM users WHERE space_id = ? AND username = ?').bind(me.space_id, user).first()) bad('Este usuário já existe. Escolha outro.');
    if ((await db.prepare('SELECT COUNT(*) AS n FROM users WHERE space_id = ?').bind(me.space_id).first('n')) >= 300) bad('Limite de 300 pessoas.');
    await db.prepare('INSERT INTO users (id, space_id, username, name, admin, salt, hash, must_change) VALUES (?,?,?,?,?,?,?,1)')
      .bind(random(12), me.space_id, user, name, isAdmin, salt, await sha(salt + passKey(body.key))).run();
    return {};
  },
  async reset({ db, me, body }) {
    const row = await memberOf(db, me, body.id), salt = random(16);
    if (row.id === me.id) bad('Para a sua própria senha, use "Trocar minha senha".');
    await db.batch([
      db.prepare('UPDATE users SET salt = ?, hash = ?, must_change = 1 WHERE id = ?').bind(salt, await sha(salt + passKey(body.key)), row.id),
      db.prepare('DELETE FROM sessions WHERE user_id = ?').bind(row.id),
    ]);
    return {};
  },
  async 'remove-person'({ db, me, body }) {
    const row = await memberOf(db, me, body.id);
    if (row.id === me.id) bad('Você não pode excluir o seu próprio acesso.');
    await db.batch([db.prepare('DELETE FROM sessions WHERE user_id = ?').bind(row.id), db.prepare('DELETE FROM users WHERE id = ?').bind(row.id)]);
    return {};
  },
  // Limite da congregação inteira. Sem pontos, apaga.
  async border({ db, me, body }) {
    await (body.points
      ? db.prepare('INSERT INTO borders (space_id, points) VALUES (?1, ?2) ON CONFLICT(space_id) DO UPDATE SET points = ?2').bind(me.space_id, JSON.stringify(points(body.points, 3000)))
      : db.prepare('DELETE FROM borders WHERE space_id = ?').bind(me.space_id)).run();
    return {};
  },
  async rename({ db, me, body }) {
    await db.prepare('UPDATE spaces SET name = ? WHERE id = ?').bind(text(body.name, 80, 'Nome da congregação'), me.space_id).run();
    return {};
  },
  async 'delete-space'({ db, me, body }) {
    if (body.confirm !== me.space_name) bad('O nome digitado não confere.');
    await db.batch([
      db.prepare('DELETE FROM sessions WHERE user_id IN (SELECT id FROM users WHERE space_id = ?)').bind(me.space_id),
      ...['blocks', 'assignments', 'images', 'territories', 'users', 'borders'].map((table) => db.prepare(`DELETE FROM ${table} WHERE space_id = ?`).bind(me.space_id)),
      db.prepare('DELETE FROM spaces WHERE id = ?').bind(me.space_id),
    ]);
    return {};
  },
};

const insertTerritory = (db, me, id, t) =>
  db.prepare('INSERT INTO territories (id, space_id, number, name, notes, kind, image_id, img_w, img_h, view, created_at) VALUES (?,?,?,?,?,?,?,?,?,?,?)')
    .bind(id, me.space_id, t.number, t.name, t.notes, t.kind, t.imageId, t.imgW, t.imgH, t.view, Date.now());
const clearMarks = (db, id) =>
  db.prepare(`UPDATE blocks SET status = 0, worked_on = NULL, note = '', strokes = '[]', updated_by = NULL WHERE territory_id = ?`).bind(id);

let ready;
const has = (group, action) => Object.hasOwn(group, action);

export async function handle(request, env) {
  const url = new URL(request.url);
  const action = url.pathname.slice(5);
  if (request.method !== 'POST') throw new Fail(405, 'Método não aceito.');
  const origin = request.headers.get('origin');
  if (origin && origin !== url.origin) throw new Fail(403, 'Origem não aceita.');
  if (!(request.headers.get('content-type') || '').startsWith('application/json')) throw new Fail(415, 'Formato não aceito.');
  const db = env.DB;
  ready ||= db.batch(TABLES.map((sql) => db.prepare(sql))).catch((error) => { ready = null; throw error; });
  await ready;
  const raw = await request.text();
  if (raw.length > 4000000) throw new Fail(413, 'Conteúdo grande demais.');
  let body;
  try { body = JSON.parse(raw); } catch { bad('Pedido inválido.'); }
  if (!body || typeof body !== 'object') bad('Pedido inválido.');
  const ctx = { db, body, request, many: env.VARIAS_CONGREGACOES === 'sim', ip: request.headers.get('cf-connecting-ip') || 'local', me: await currentUser(db, request) };
  if (has(open, action)) return open[action](ctx);
  if (!has(member, action) && !has(admin, action)) throw new Fail(404, 'Não encontrado.');
  if (!ctx.me) throw new Fail(401, 'Entre de novo para continuar.');
  if (ctx.me.must_change && action !== 'password') throw new Fail(403, 'Troque a senha provisória para continuar.');
  if (has(member, action)) return member[action](ctx);
  if (!ctx.me.admin) throw new Fail(403, 'Só o administrador pode fazer isso.');
  return admin[action](ctx);
}
