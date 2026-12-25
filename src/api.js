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
  `CREATE TABLE IF NOT EXISTS groups (id TEXT PRIMARY KEY, space_id TEXT NOT NULL, name TEXT NOT NULL, color TEXT NOT NULL, area TEXT, created_at INTEGER NOT NULL)`,
  `CREATE INDEX IF NOT EXISTS groups_space ON groups(space_id)`,
  `CREATE TABLE IF NOT EXISTS territory_groups (territory_id TEXT PRIMARY KEY, space_id TEXT NOT NULL, group_id TEXT NOT NULL)`,
  `CREATE TABLE IF NOT EXISTS user_groups (user_id TEXT PRIMARY KEY, space_id TEXT NOT NULL, group_id TEXT NOT NULL)`,
  // status: 1 = feita em parte, 2 = feita. Cada vez que a quadra é trabalhada é um registro novo.
  `CREATE TABLE IF NOT EXISTS records (id TEXT PRIMARY KEY, space_id TEXT NOT NULL, block_id TEXT NOT NULL, status INTEGER NOT NULL, worked_on TEXT NOT NULL, person TEXT NOT NULL, note TEXT NOT NULL DEFAULT '', strokes TEXT NOT NULL DEFAULT '[]', user_id TEXT, created_at INTEGER NOT NULL)`,
  `CREATE INDEX IF NOT EXISTS records_block ON records(block_id, worked_on)`,
  `CREATE INDEX IF NOT EXISTS records_space ON records(space_id, worked_on)`,
  `CREATE TABLE IF NOT EXISTS user_roles (user_id TEXT PRIMARY KEY, space_id TEXT NOT NULL, role TEXT NOT NULL)`,
  // day: 0 a 6 = dia da semana, 7 = primeiro domingo do mês, 8 = data especial (on_date).
  `CREATE TABLE IF NOT EXISTS outings (id TEXT PRIMARY KEY, space_id TEXT NOT NULL, name TEXT NOT NULL, day INTEGER NOT NULL, on_date TEXT, time TEXT NOT NULL, place TEXT NOT NULL, leader TEXT NOT NULL, group_id TEXT, turns TEXT NOT NULL DEFAULT '[]')`,
  `CREATE INDEX IF NOT EXISTS outings_space ON outings(space_id)`,
  `CREATE TABLE IF NOT EXISTS plans (id TEXT PRIMARY KEY, space_id TEXT NOT NULL, outing_id TEXT NOT NULL, territory_id TEXT, block_id TEXT, lane TEXT NOT NULL, note TEXT NOT NULL, pos INTEGER NOT NULL, added_on TEXT NOT NULL)`,
  `CREATE INDEX IF NOT EXISTS plans_space ON plans(space_id)`,
  `CREATE INDEX IF NOT EXISTS plans_territory ON plans(territory_id)`,
  `CREATE TABLE IF NOT EXISTS borders (space_id TEXT PRIMARY KEY, points TEXT NOT NULL)`,
  `CREATE TABLE IF NOT EXISTS attempts (key TEXT PRIMARY KEY, count INTEGER NOT NULL, reset_at INTEGER NOT NULL)`,
  // Antes, cada quadra guardava só a última marcação. Ela vira o primeiro registro; na segunda vez não sobra nada para passar.
  `INSERT INTO records (id, space_id, block_id, status, worked_on, person, note, strokes, created_at) SELECT lower(hex(randomblob(12))), space_id, id, status, worked_on, COALESCE(NULLIF(updated_by, ''), 'Sem nome'), note, strokes, 0 FROM blocks WHERE status > 0`,
  `UPDATE blocks SET status = 0, worked_on = NULL, note = '', strokes = '[]', updated_by = NULL WHERE status > 0`,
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
// Dia de hoje em Brasília e começo do ano de serviço, que vai de setembro a agosto.
const dayNow = () => new Date(Date.now() - 3 * 3600000).toISOString().slice(0, 10);
const yearStart = () => { const [y, m] = dayNow().split('-').map(Number); return `${m >= 9 ? y : y - 1}-09-01`; };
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
    `SELECT u.id, u.space_id, u.username, u.name, u.admin, u.must_change, s.name AS space_name, s.code,
       (SELECT group_id FROM user_groups g WHERE g.user_id = u.id) AS group_id,
       u.admin OR EXISTS (SELECT 1 FROM user_roles r WHERE r.user_id = u.id AND r.role = 'servo') AS lead
     FROM sessions x JOIN users u ON u.id = x.user_id JOIN spaces s ON s.id = u.space_id
     WHERE x.hash = ? AND x.expires > ?`,
  ).bind(await sha(token), Date.now()).first();
}

// Cada pessoa abre os territórios do seu grupo, os que não são de grupo nenhum e os designados para uma saída.
// O administrador e o servo de territórios (lead) abrem todos.
const mine = (me, column) => (me.lead ? '1 = 1' : `(NOT EXISTS (SELECT 1 FROM territory_groups g WHERE g.territory_id = ${column} AND g.group_id IS NOT ${me.group_id ? `'${me.group_id}'` : 'NULL'}) OR EXISTS (SELECT 1 FROM plans p WHERE p.territory_id = ${column}))`);

// Quadras feitas e em parte de um território, contando os registros a partir de uma data.
const doneIn = (territory, since) => `(SELECT COUNT(*) FROM blocks b WHERE b.territory_id = ${territory} AND EXISTS (SELECT 1 FROM records r WHERE r.block_id = b.id AND r.status = 2 AND r.worked_on >= ${since}))`;
const partIn = (territory, since) => `(SELECT COUNT(*) FROM blocks b WHERE b.territory_id = ${territory} AND EXISTS (SELECT 1 FROM records r WHERE r.block_id = b.id AND r.worked_on >= ${since}) AND NOT EXISTS (SELECT 1 FROM records r WHERE r.block_id = b.id AND r.status = 2 AND r.worked_on >= ${since}))`;
const readRecord = (r, person) => ({
  status: [1, 2].includes(r.status) ? r.status : bad('Escolha se a quadra foi feita ou feita em parte.'), worked_on: date(r.worked_on),
  person: text(person, 80, 'Quem fez'), note: text(r.note, 1000, 'Observações', false), strokes: r.status === 1 ? strokes(r.strokes || []) : '[]',
});

const territoryOf = async (db, me, id) =>
  (await db.prepare(`SELECT t.*, (SELECT group_id FROM territory_groups g WHERE g.territory_id = t.id) AS group_id FROM territories t WHERE t.id = ? AND t.space_id = ? AND ${mine(me, 't.id')}`).bind(String(id), me.space_id).first())
  || bad('Este território não existe mais ou é de outro grupo.');

// Liga um território ou uma pessoa a um grupo da mesma congregação. Sem grupo, desliga.
const link = (db, me, table, id, group) => {
  const column = table === 'user_groups' ? 'user_id' : 'territory_id';
  return [
    db.prepare(`DELETE FROM ${table} WHERE ${column} = ?`).bind(id),
    db.prepare(`INSERT INTO ${table} (${column}, space_id, group_id) SELECT ?, space_id, id FROM groups WHERE id = ? AND space_id = ?`).bind(id, String(group || ''), me.space_id),
  ];
};

const setRole = (db, me, id, servo) => [
  db.prepare('DELETE FROM user_roles WHERE user_id = ?').bind(id),
  ...(servo ? [db.prepare("INSERT INTO user_roles (user_id, space_id, role) VALUES (?, ?, 'servo')").bind(id, me.space_id)] : []),
];

const memberOf = async (db, me, id) =>
  (await db.prepare('SELECT * FROM users WHERE id = ? AND space_id = ?').bind(String(id), me.space_id).first())
  || bad('Esta pessoa não está mais na lista.');

const adminCount = (db, me) => db.prepare('SELECT COUNT(*) AS n FROM users WHERE space_id = ? AND admin = 1').bind(me.space_id).first('n');

const groupsOf = async (db, me) =>
  (await db.prepare('SELECT id, name, color, area FROM groups WHERE space_id = ? ORDER BY created_at, name').bind(me.space_id).all()).results.map((g) => ({ ...g, area: JSON.parse(g.area || 'null') }));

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
        (SELECT group_id FROM territory_groups g WHERE g.territory_id = t.id) AS group_id,
        (SELECT COUNT(*) FROM blocks b WHERE b.territory_id = t.id) AS total,
        ${doneIn('t.id', '?2')} AS done, ${partIn('t.id', '?2')} AS partial,
        (SELECT MAX(r.worked_on) FROM blocks b JOIN records r ON r.block_id = b.id WHERE b.territory_id = t.id) AS last,
        (SELECT person FROM assignments a WHERE a.territory_id = t.id AND a.in_on IS NULL) AS person,
        (SELECT out_on FROM assignments a WHERE a.territory_id = t.id AND a.in_on IS NULL) AS out_on,
        (SELECT MAX(in_on) FROM assignments a WHERE a.territory_id = t.id) AS closed_on
       FROM territories t WHERE t.space_id = ?1 AND ${mine(me, 't.id')}`,
    ).bind(me.space_id, yearStart()).all();
    return {
      me: { id: me.id, name: me.name, username: me.username, admin: !!me.admin, lead: !!me.lead, mustChange: !!me.must_change, group: me.group_id },
      space: { name: me.space_name, code: me.code },
      many, year: yearStart(),
      groups: await groupsOf(db, me),
      territories: territories.results,
    };
  },
};

// Ações de quem já entrou.
const member = {
  async map({ db, me }) {
    const rows = await db.prepare(`SELECT b.id, b.territory_id, b.shape,
      (SELECT COUNT(*) FROM records r WHERE r.block_id = b.id AND r.status = 2 AND r.worked_on >= ?2) AS times, EXISTS (SELECT 1 FROM records r WHERE r.block_id = b.id AND r.status = 1 AND r.worked_on >= ?2) AS part, (SELECT group_id FROM territory_groups g WHERE g.territory_id = t.id) AS group_id FROM blocks b JOIN territories t ON t.id = b.territory_id WHERE t.space_id = ?1 AND t.kind = 'map' ORDER BY b.pos`).bind(me.space_id, yearStart()).all();
    const border = await db.prepare('SELECT points FROM borders WHERE space_id = ?').bind(me.space_id).first();
    return { border: JSON.parse(border?.points || 'null'), blocks: rows.results.map((b) => [b.territory_id, JSON.parse(b.shape), b.group_id, b.id, b.times, b.part]) };
  },
  async territory({ db, me, body }) {
    const t = await territoryOf(db, me, body.id);
    const [blocks, history, records] = await db.batch([
      db.prepare('SELECT id, label, shape FROM blocks WHERE territory_id = ? ORDER BY pos').bind(t.id),
      db.prepare('SELECT id, person, out_on, in_on, done, total FROM assignments WHERE territory_id = ? ORDER BY in_on IS NOT NULL, in_on DESC, out_on DESC').bind(t.id),
      db.prepare('SELECT r.id, r.block_id, r.status, r.worked_on, r.person, r.note, r.strokes, r.user_id FROM records r JOIN blocks b ON b.id = r.block_id WHERE b.territory_id = ? ORDER BY r.worked_on DESC, r.created_at DESC').bind(t.id),
    ]);
    const of = Map.groupBy(records.results, (x) => x.block_id);
    return {
      id: t.id, number: t.number, name: t.name, notes: t.notes, group: t.group_id, kind: t.kind, imageId: t.image_id, imgW: t.img_w, imgH: t.img_h,
      view: JSON.parse(t.view || 'null'),
      blocks: blocks.results.map((b) => ({ ...b, shape: JSON.parse(b.shape), records: (of.get(b.id) || []).map(({ block_id, user_id, ...x }) => ({ ...x, strokes: JSON.parse(x.strokes), own: !!me.lead || user_id === me.id })) })),
      history: history.results,
    };
  },
  async image({ db, me, body }) {
    const row = await db.prepare(`SELECT data FROM images i WHERE id = ? AND space_id = ? AND ${me.lead ? '1 = 1' : `EXISTS (SELECT 1 FROM territories t WHERE t.image_id = i.id AND ${mine(me, 't.id')})`}`).bind(String(body.id), me.space_id).first();
    return { data: row?.data || bad('A imagem do mapa não foi encontrada.') };
  },
  // Registra uma quadra trabalhada ou corrige um registro. O dirigente assina com o próprio nome e só corrige os seus.
  async mark({ db, me, body }) {
    const x = readRecord({ ...body, worked_on: body.date }, me.lead ? body.person || me.name : me.name);
    if (x.status === 1 && !x.note) bad('Escreva o que foi feito e o que ficou faltando.');
    const values = [x.status, x.worked_on, x.note, x.strokes];
    const result = await (body.id
      ? db.prepare('UPDATE records SET status = ?1, worked_on = ?2, note = ?3, strokes = ?4, person = CASE WHEN ?5 THEN ?6 ELSE person END WHERE id = ?7 AND space_id = ?8 AND (?5 OR user_id = ?9)')
        .bind(...values, me.lead ? 1 : 0, x.person, String(body.id), me.space_id, me.id)
      : db.prepare(`INSERT INTO records (id, space_id, block_id, status, worked_on, note, strokes, person, user_id, created_at) SELECT ?1, space_id, id, ?2, ?3, ?4, ?5, ?6, ?7, ?8 FROM blocks b WHERE id = ?9 AND space_id = ?10 AND ${mine(me, 'b.territory_id')}`)
        .bind(random(12), ...values, x.person, me.id, Date.now(), String(body.block), me.space_id)).run();
    if (!result.meta.changes) bad(body.id ? 'Só quem registrou ou o servo de territórios pode mudar este registro.' : 'Esta quadra não existe mais. Abra o território de novo.');
    return {};
  },
  async unmark({ db, me, body }) {
    const result = await db.prepare('DELETE FROM records WHERE id = ?1 AND space_id = ?2 AND (?3 OR user_id = ?4)').bind(String(body.id), me.space_id, me.lead ? 1 : 0, me.id).run();
    if (!result.meta.changes) bad('Só quem registrou ou o servo de territórios pode excluir este registro.');
    return {};
  },
  async history({ db, me }) {
    const { results } = await db.prepare(`SELECT r.id, r.block_id, r.status, r.worked_on, r.person, r.note, r.user_id, b.label, t.id AS territory_id, t.number, t.name
      FROM records r JOIN blocks b ON b.id = r.block_id JOIN territories t ON t.id = b.territory_id WHERE r.space_id = ? AND r.worked_on >= ? AND ${mine(me, 't.id')} ORDER BY r.worked_on DESC, r.created_at DESC LIMIT 1000`).bind(me.space_id, yearStart()).all();
    return { records: results.map(({ user_id, ...x }) => ({ ...x, own: !!me.lead || user_id === me.id })) };
  },
  async outings({ db, me }) {
    const scope = '(SELECT COUNT(*) FROM blocks b WHERE b.id = p.block_id AND EXISTS (SELECT 1 FROM records r WHERE r.block_id = b.id AND r.status = 2 AND r.worked_on >= ';
    const [outings, plans] = await db.batch([
      db.prepare('SELECT id, name, day, on_date, time, place, leader, group_id, turns FROM outings WHERE space_id = ?').bind(me.space_id),
      // "done" conta desde que o território entrou na lista; "year", o ano de serviço inteiro.
      db.prepare(`SELECT p.id, p.outing_id, p.territory_id, p.block_id, p.lane, p.note, p.added_on, t.number, t.name, t.kind, (SELECT label FROM blocks b WHERE b.id = p.block_id) AS label,
        CASE WHEN p.block_id IS NULL THEN (SELECT COUNT(*) FROM blocks b WHERE b.territory_id = t.id) ELSE 1 END AS total,
        CASE WHEN p.block_id IS NULL THEN ${doneIn('t.id', 'p.added_on')} ELSE ${scope} p.added_on)) END AS done,
        CASE WHEN p.block_id IS NULL THEN ${doneIn('t.id', '?2')} ELSE ${scope} ?2)) END AS year
        FROM plans p LEFT JOIN territories t ON t.id = p.territory_id WHERE p.space_id = ?1 ORDER BY p.pos, p.added_on`).bind(me.space_id, yearStart()),
    ]);
    return { outings: outings.results.map((o) => ({ ...o, turns: JSON.parse(o.turns) })), plans: plans.results };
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

// Administrador e servo de territórios.
const lead = {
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
    await db.prepare(
      `UPDATE assignments SET in_on = ?1, done = ${doneIn('?2', 'out_on')},
       total = (SELECT COUNT(*) FROM blocks WHERE territory_id = ?2) WHERE territory_id = ?2 AND in_on IS NULL`,
    ).bind(body.date, t.id).run();
    return {};
  },
  async names({ db, me }) {
    return { names: (await db.prepare('SELECT name FROM users WHERE space_id = ? ORDER BY name COLLATE NOCASE').bind(me.space_id).all()).results.map((x) => x.name) };
  },
  async outing({ db, me, body }) {
    const day = Number.isInteger(body.day) && body.day >= 0 && body.day <= 8 ? body.day : bad('Escolha o dia da saída.');
    const time = String(body.time || '');
    if (time && !/^\d{2}:\d{2}$/.test(time)) bad('Horário inválido.');
    const turns = (Array.isArray(body.turns) ? body.turns : []).slice(0, 200).map(([on, name]) => [date(on), text(name, 80, 'Dirigente')]).sort((a, b) => (a[0] < b[0] ? -1 : 1));
    const id = body.id ? String(body.id) : random(12);
    if (!body.id && (await db.prepare('SELECT COUNT(*) AS n FROM outings WHERE space_id = ?').bind(me.space_id).first('n')) >= 100) bad('Limite de 100 saídas. Exclua as que já passaram.');
    const values = [text(body.name, 80, 'Nome', false), day, day === 8 ? date(body.on_date) : null, time, text(body.place, 120, 'Local', false), text(body.leader, 80, 'Dirigente', false), String(body.group_id || ''), JSON.stringify(turns), id, me.space_id];
    const group = '(SELECT id FROM groups WHERE id = ?7 AND space_id = ?10)';
    const result = await db.prepare(body.id
      ? `UPDATE outings SET name = ?1, day = ?2, on_date = ?3, time = ?4, place = ?5, leader = ?6, group_id = ${group}, turns = ?8 WHERE id = ?9 AND space_id = ?10`
      : `INSERT INTO outings (id, space_id, name, day, on_date, time, place, leader, group_id, turns) VALUES (?9, ?10, ?1, ?2, ?3, ?4, ?5, ?6, ${group}, ?8)`).bind(...values).run();
    if (!result.meta.changes) bad('Esta saída não existe mais.');
    return { id };
  },
  async 'remove-outing'({ db, me, body }) {
    await db.batch(['plans WHERE outing_id', 'outings WHERE id'].map((from) => db.prepare(`DELETE FROM ${from} = ? AND space_id = ?`).bind(String(body.id), me.space_id)));
    return {};
  },
  // Designa um território, ou uma quadra dele, para uma saída. "Pelo Zoom" não tem território, só a orientação.
  async plan({ db, me, body }) {
    const lane = ['carro', 'sem-carro', 'zoom'].includes(body.lane) ? body.lane : bad('Escolha com carro, sem carro ou pelo Zoom.');
    const note = text(body.note, 500, 'Orientação', lane === 'zoom'), t = lane === 'zoom' ? null : await territoryOf(db, me, body.territory);
    const block = t && body.block ? (await db.prepare('SELECT id FROM blocks WHERE id = ? AND territory_id = ?').bind(String(body.block), t.id).first())?.id || bad('Esta quadra não existe mais.') : null;
    const result = await db.prepare(`INSERT INTO plans (id, space_id, outing_id, territory_id, block_id, lane, note, pos, added_on)
      SELECT ?1, ?2, o.id, ?4, ?5, ?6, ?7, (SELECT COALESCE(MAX(pos), 0) + 1 FROM plans WHERE outing_id = o.id), ?8 FROM outings o WHERE o.id = ?3 AND o.space_id = ?2
      AND NOT EXISTS (SELECT 1 FROM plans p WHERE p.outing_id = o.id AND p.territory_id = ?4 AND p.block_id IS ?5)`).bind(random(12), me.space_id, String(body.outing), t?.id || null, block, lane, note, dayNow()).run();
    if (!result.meta.changes) bad('Este território já está na lista desta saída.');
    return {};
  },
  async 'move-plan'({ db, me, body }) {
    const list = (await db.prepare('SELECT p.id, p.lane FROM plans p JOIN plans me ON me.outing_id = p.outing_id AND me.id = ? WHERE p.space_id = ? ORDER BY p.pos, p.added_on').bind(String(body.id), me.space_id).all()).results;
    const at = list.findIndex((p) => p.id === body.id), step = body.up ? -1 : 1;
    let to = at + step;
    while (list[to] && list[to].lane !== list[at].lane) to += step;
    if (at < 0 || !list[to]) return {};
    [list[at], list[to]] = [list[to], list[at]];
    await db.prepare('UPDATE plans SET pos = j.key + 1 FROM json_each(?1) j WHERE plans.id = j.value AND plans.space_id = ?2').bind(JSON.stringify(list.map((p) => p.id)), me.space_id).run();
    return {};
  },
  async 'remove-plan'({ db, me, body }) {
    await db.prepare('DELETE FROM plans WHERE id = ? AND space_id = ?').bind(String(body.id), me.space_id).run();
    return {};
  },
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
      for (const b of existing) if (!keep.has(b)) sql.push(...['records WHERE block_id', 'plans WHERE block_id', 'blocks WHERE id'].map((from) => db.prepare(`DELETE FROM ${from} = ?`).bind(b)));
      t.blocks.forEach((b) => { if (!existing.includes(b.id)) b.id = null; });
    } else {
      sql.push(insertTerritory(db, me, id, t));
      t.blocks.forEach((b) => { b.id = null; });
    }
    t.blocks.forEach((b, pos) => sql.push(b.id
      ? db.prepare('UPDATE blocks SET pos=?, label=?, shape=? WHERE id=?').bind(pos, b.label, b.shape, b.id)
      : db.prepare('INSERT INTO blocks (id, territory_id, space_id, pos, label, shape) VALUES (?,?,?,?,?,?)').bind(random(12), id, me.space_id, pos, b.label, b.shape)));
    if (body.group !== undefined) sql.push(...link(db, me, 'territory_groups', id, body.group));
    await db.batch(sql);
    return { id };
  },
  // Restaura um território da cópia de segurança, com marcações e histórico.
  async restore({ db, me, body }) {
    const t = readTerritory(body);
    await ownImage(db, me, t.imageId);
    const id = random(12);
    const sql = [insertTerritory(db, me, id, t)];
    const records = [];
    t.blocks.forEach((b, pos) => {
      const block = random(12);
      sql.push(db.prepare('INSERT INTO blocks (id, territory_id, space_id, pos, label, shape) VALUES (?,?,?,?,?,?)').bind(block, id, me.space_id, pos, b.label, b.shape));
      // Cópias antigas guardavam só a última marcação, na própria quadra.
      const list = Array.isArray(b.records) ? b.records.slice(0, 500) : b.status ? [{ ...b, person: b.updated_by }] : [];
      list.forEach((x) => records.push({ id: random(12), block, ...readRecord(x, x.person || 'Sem nome') }));
    });
    if (records.length) sql.push(db.prepare(`INSERT INTO records (id, space_id, block_id, status, worked_on, person, note, strokes, created_at)
      SELECT json_extract(value, '$.id'), ?1, json_extract(value, '$.block'), json_extract(value, '$.status'), json_extract(value, '$.worked_on'), json_extract(value, '$.person'), json_extract(value, '$.note'), json_extract(value, '$.strokes'), ?3 FROM json_each(?2)`).bind(me.space_id, JSON.stringify(records), Date.now()));
    let openOne = false;
    for (const h of (Array.isArray(body.history) ? body.history : []).slice(0, 400)) {
      if (!h.in_on && openOne) continue;
      if (!h.in_on) openOne = true;
      sql.push(db.prepare('INSERT INTO assignments (id, territory_id, space_id, person, out_on, in_on, done, total) VALUES (?,?,?,?,?,?,?,?)')
        .bind(random(12), id, me.space_id, text(h.person, 80, 'Nome'), date(h.out_on), h.in_on ? date(h.in_on) : null, Number(h.done) || 0, Number(h.total) || 0));
    }
    sql.push(...link(db, me, 'territory_groups', id, body.group));
    await db.batch(sql);
    return { id };
  },
  async remove({ db, me, body }) {
    const t = await territoryOf(db, me, body.id);
    await db.batch([
      db.prepare('DELETE FROM records WHERE block_id IN (SELECT id FROM blocks WHERE territory_id = ?)').bind(t.id),
      ...['blocks', 'assignments', 'territory_groups', 'plans'].map((table) => db.prepare(`DELETE FROM ${table} WHERE territory_id = ?`).bind(t.id)),
      db.prepare('DELETE FROM territories WHERE id = ?').bind(t.id),
      db.prepare('DELETE FROM images WHERE id = ? AND id NOT IN (SELECT image_id FROM territories WHERE image_id IS NOT NULL)').bind(t.image_id || ''),
    ]);
    return {};
  },
  async people({ db, me }) {
    return { people: (await db.prepare('SELECT id, username, name, admin, must_change, (SELECT group_id FROM user_groups g WHERE g.user_id = users.id) AS group_id, (SELECT role FROM user_roles r WHERE r.user_id = users.id) AS role FROM users WHERE space_id = ? ORDER BY name COLLATE NOCASE').bind(me.space_id).all()).results };
  },
  async person({ db, me, body }) {
    const name = text(body.name, 80, 'Nome'), isAdmin = body.admin ? 1 : 0;
    if (body.id) {
      const row = await memberOf(db, me, body.id);
      if (row.admin && !isAdmin && (await adminCount(db, me)) < 2) bad('É preciso ficar pelo menos um administrador.');
      await db.batch([db.prepare('UPDATE users SET name = ?, admin = ? WHERE id = ?').bind(name, isAdmin, row.id), ...link(db, me, 'user_groups', row.id, body.group), ...setRole(db, me, row.id, body.servo)]);
      return {};
    }
    const user = username(body.username), salt = random(16);
    if (await db.prepare('SELECT 1 FROM users WHERE space_id = ? AND username = ?').bind(me.space_id, user).first()) bad('Este usuário já existe. Escolha outro.');
    if ((await db.prepare('SELECT COUNT(*) AS n FROM users WHERE space_id = ?').bind(me.space_id).first('n')) >= 300) bad('Limite de 300 pessoas.');
    const id = random(12);
    await db.batch([
      db.prepare('INSERT INTO users (id, space_id, username, name, admin, salt, hash, must_change) VALUES (?,?,?,?,?,?,?,1)')
        .bind(id, me.space_id, user, name, isAdmin, salt, await sha(salt + passKey(body.key))),
      ...link(db, me, 'user_groups', id, body.group), ...setRole(db, me, id, body.servo),
    ]);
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
    await db.batch([db.prepare('DELETE FROM sessions WHERE user_id = ?').bind(row.id), ...['user_groups', 'user_roles'].map((table) => db.prepare(`DELETE FROM ${table} WHERE user_id = ?`).bind(row.id)), db.prepare('DELETE FROM users WHERE id = ?').bind(row.id)]);
    return {};
  },
  async group({ db, me, body }) {
    const name = text(body.name, 40, 'Nome do grupo'), color = /^#[0-9a-f]{6}$/.test(body.color) ? body.color : bad('Escolha a cor.');
    const area = body.area ? JSON.stringify(points(body.area, 300)) : null;
    if (body.id) {
      const done = await db.prepare('UPDATE groups SET name = ?, color = ?, area = ? WHERE id = ? AND space_id = ?').bind(name, color, area, String(body.id), me.space_id).run();
      if (!done.meta.changes) bad('Este grupo não existe mais.');
      return { id: body.id };
    }
    if ((await groupsOf(db, me)).length >= 30) bad('Limite de 30 grupos.');
    const id = random(12);
    await db.prepare('INSERT INTO groups (id, space_id, name, color, area, created_at) VALUES (?,?,?,?,?,?)').bind(id, me.space_id, name, color, area, Date.now()).run();
    return { id };
  },
  async 'remove-group'({ db, me, body }) {
    await db.prepare('UPDATE outings SET group_id = NULL WHERE group_id = ? AND space_id = ?').bind(String(body.id), me.space_id).run();
    await db.batch(['territory_groups WHERE group_id', 'user_groups WHERE group_id', 'groups WHERE id'].map((from) => db.prepare(`DELETE FROM ${from} = ? AND space_id = ?`).bind(String(body.id), me.space_id)));
    return {};
  },
  // Redistribui quadras que já existem em territórios novos, sem perder as marcações. Os territórios que ficam vazios saem.
  // Tudo vai em listas JSON, porque o plano gratuito limita a quantidade de comandos por pedido.
  async divide({ db, me, body }) {
    if (!Array.isArray(body.territories) || !Array.isArray(body.keep) || !body.territories.length || body.territories.length > 500 || body.keep.length > 1000) bad('Pedido inválido.');
    const made = body.territories.map((t) => ({
      id: random(12), number: text(t.number, 20, 'Número'), name: text(t.name, 100, 'Nome', false), group: String(t.group || ''),
      view: JSON.stringify({ center: isPoint(t.center) ? t.center : bad('Pedido inválido.'), zoom: 17 }), blocks: Array.isArray(t.blocks) && t.blocks.length <= 300 ? t.blocks : bad('Pedido inválido.'),
    }));
    const moves = JSON.stringify(made.flatMap((t) => t.blocks.flatMap((b, i) => (Array.isArray(b) ? [] : [[String(b), t.id, i]]))));
    // No lugar do código de uma quadra pode vir um desenho: é quadra nova.
    const fresh = JSON.stringify(made.flatMap((t) => t.blocks.flatMap((b, i) => (Array.isArray(b) ? [[random(12), t.id, i, JSON.stringify(points(b, 200))]] : []))));
    const from = `SELECT DISTINCT territory_id FROM blocks WHERE space_id = ?1 AND id IN (SELECT json_extract(value, '$[0]') FROM json_each(?2))`;
    const old = JSON.stringify((await db.prepare(from).bind(me.space_id, moves).all()).results.map((x) => x.territory_id));
    const busy = await db.prepare('SELECT t.number FROM territories t JOIN assignments a ON a.territory_id = t.id AND a.in_on IS NULL WHERE t.space_id = ?1 AND t.id IN (SELECT value FROM json_each(?2)) LIMIT 1').bind(me.space_id, old).first();
    if (busy) bad(`O território ${busy.number} está com alguém. Registre a devolução antes de dividir de novo.`);
    const empty = 'IN (SELECT value FROM json_each(?2)) AND space_id = ?1 AND NOT EXISTS (SELECT 1 FROM blocks b WHERE b.territory_id =';
    await db.batch([
      db.prepare(`INSERT INTO territories (id, space_id, number, name, notes, kind, view, created_at)
        SELECT json_extract(value, '$.id'), ?1, json_extract(value, '$.number'), json_extract(value, '$.name'), '', 'map', json_extract(value, '$.view'), ?3 FROM json_each(?2)`).bind(me.space_id, JSON.stringify(made.map(({ blocks, ...t }) => t)), Date.now()),
      db.prepare(`INSERT INTO territory_groups (territory_id, space_id, group_id)
        SELECT json_extract(j.value, '$.id'), ?1, g.id FROM json_each(?2) j JOIN groups g ON g.id = json_extract(j.value, '$.group') AND g.space_id = ?1`).bind(me.space_id, JSON.stringify(made)),
      db.prepare(`UPDATE blocks SET territory_id = j.t, pos = j.p, label = CAST(j.p + 1 AS TEXT)
        FROM (SELECT json_extract(value, '$[0]') AS b, json_extract(value, '$[1]') AS t, json_extract(value, '$[2]') AS p FROM json_each(?2)) j WHERE blocks.id = j.b AND blocks.space_id = ?1`).bind(me.space_id, moves),
      db.prepare(`INSERT INTO blocks (id, territory_id, space_id, pos, label, shape)
        SELECT json_extract(value, '$[0]'), json_extract(value, '$[1]'), ?1, json_extract(value, '$[2]'), CAST(json_extract(value, '$[2]') + 1 AS TEXT), json_extract(value, '$[3]') FROM json_each(?2)`).bind(me.space_id, fresh),
      db.prepare(`UPDATE territories SET number = j.n FROM (SELECT json_extract(value, '$[0]') AS t, json_extract(value, '$[1]') AS n FROM json_each(?2)) j WHERE territories.id = j.t AND territories.space_id = ?1`)
        .bind(me.space_id, JSON.stringify(body.keep.map(([id, number]) => [String(id), text(number, 20, 'Número')]))),
      ...['territory_groups', 'assignments'].map((table) => db.prepare(`DELETE FROM ${table} WHERE territory_id ${empty} ${table}.territory_id)`).bind(me.space_id, old)),
      db.prepare(`DELETE FROM territories WHERE id ${empty} territories.id)`).bind(me.space_id, old),
      // Na programação, a quadra designada acompanha o território novo; o território que deixou de existir sai da lista.
      db.prepare('UPDATE plans SET territory_id = (SELECT territory_id FROM blocks b WHERE b.id = plans.block_id) WHERE space_id = ? AND block_id IS NOT NULL').bind(me.space_id),
      db.prepare('DELETE FROM plans WHERE space_id = ?1 AND territory_id IS NOT NULL AND territory_id NOT IN (SELECT id FROM territories WHERE space_id = ?1)').bind(me.space_id),
    ]);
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
      ...['blocks', 'assignments', 'images', 'territories', 'users', 'borders', 'groups', 'territory_groups', 'user_groups', 'user_roles', 'records', 'outings', 'plans'].map((table) => db.prepare(`DELETE FROM ${table} WHERE space_id = ?`).bind(me.space_id)),
      db.prepare('DELETE FROM spaces WHERE id = ?').bind(me.space_id),
    ]);
    return {};
  },
};

const insertTerritory = (db, me, id, t) =>
  db.prepare('INSERT INTO territories (id, space_id, number, name, notes, kind, image_id, img_w, img_h, view, created_at) VALUES (?,?,?,?,?,?,?,?,?,?,?)')
    .bind(id, me.space_id, t.number, t.name, t.notes, t.kind, t.imageId, t.imgW, t.imgH, t.view, Date.now());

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
  if (![member, lead, admin].some((group) => has(group, action))) throw new Fail(404, 'Não encontrado.');
  if (!ctx.me) throw new Fail(401, 'Entre de novo para continuar.');
  if (ctx.me.must_change && action !== 'password') throw new Fail(403, 'Troque a senha provisória para continuar.');
  if (has(member, action)) return member[action](ctx);
  if (has(lead, action)) {
    if (!ctx.me.lead) throw new Fail(403, 'Só o servo de territórios ou o administrador pode fazer isso.');
    return lead[action](ctx);
  }
  if (!ctx.me.admin) throw new Fail(403, 'Só o administrador pode fazer isso.');
  return admin[action](ctx);
}
