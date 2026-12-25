// Sugere as quadras de um território a partir da borda e das ruas do OpenStreetMap.
// Pinta a borda e as ruas numa grade de pontos e separa o que sobra entre as ruas.
// A grade aceita bem ruas que não se encostam direito, comuns nesses mapas.

/* ---------- arquivo do Google My Maps ---------- */
async function unzipKml(buffer) {
  const v = new DataView(buffer), bytes = new Uint8Array(buffer);
  let end = buffer.byteLength - 22;
  while (end >= 0 && v.getUint32(end, true) !== 0x06054b50) end -= 1;
  if (end < 0) throw new Error('Este arquivo KMZ está com defeito.');
  let at = v.getUint32(end + 16, true);
  for (let i = v.getUint16(end + 10, true); i > 0; i -= 1) {
    const method = v.getUint16(at + 10, true), size = v.getUint32(at + 20, true), n = v.getUint16(at + 28, true);
    const name = new TextDecoder().decode(bytes.subarray(at + 46, at + 46 + n)), local = v.getUint32(at + 42, true);
    if (/\.kml$/i.test(name)) {
      const from = local + 30 + v.getUint16(local + 26, true) + v.getUint16(local + 28, true);
      const data = new Blob([bytes.subarray(from, from + size)]);
      return method ? new Response(data.stream().pipeThrough(new DecompressionStream('deflate-raw'))).text() : data.text();
    }
    at += 46 + n + v.getUint16(at + 30, true) + v.getUint16(at + 32, true);
  }
  throw new Error('Não achei nenhum mapa dentro deste arquivo.');
}

// Devolve as áreas do arquivo: [{ name, points: [[lat, lng], …] }].
export async function readBorders(file) {
  if (file.size > 10e6) throw new Error('Este arquivo é grande demais. Exporte só a camada dos territórios.');
  const buffer = await file.arrayBuffer(), head = new Uint8Array(buffer.slice(0, 2));
  const xml = head[0] === 0x50 && head[1] === 0x4b ? await unzipKml(buffer) : new TextDecoder().decode(buffer);
  const doc = new DOMParser().parseFromString(xml, 'text/xml');
  const all = (node, tag) => [...node.getElementsByTagNameNS('*', tag)];
  if (doc.querySelector('parsererror') || !all(doc, 'kml').length) throw new Error('Este arquivo não é KML nem KMZ. No Google My Maps, use "Exportar para KML/KMZ".');
  const areas = [];
  for (const mark of all(doc, 'Placemark')) {
    const rings = [...all(mark, 'outerBoundaryIs'), ...all(mark, 'LineString')];
    for (const ring of rings) {
      const points = (all(ring, 'coordinates')[0]?.textContent || '').trim().split(/\s+/)
        .map((p) => p.split(',').map(Number)).filter((p) => Number.isFinite(p[0]) && Number.isFinite(p[1])).map(([lng, lat]) => [lat, lng]);
      if (points.length > 1 && points[0][0] === points.at(-1)[0] && points[0][1] === points.at(-1)[1]) points.pop();
      if (points.length > 2) areas.push({ name: (all(mark, 'name')[0]?.textContent || '').trim(), points: thin(points) });
    }
  }
  if (!areas.length) {
    throw new Error(all(doc, 'NetworkLink').length ? 'Este arquivo só tem um link. Ao exportar, desmarque a opção de manter os dados atualizados.' : 'O arquivo não tem nenhuma área desenhada. No Google My Maps, desenhe a borda com a ferramenta de linha.');
  }
  return areas;
}

/* ---------- contas no plano, em metros ---------- */
const box = (pts) => pts.reduce((b, [y, x]) => [Math.min(b[0], y), Math.min(b[1], x), Math.max(b[2], y), Math.max(b[3], x)], [90, 180, -90, -180]);

function plane(border) {
  const [s, w, n, e] = box(border), k = 111320 * Math.cos((((s + n) / 2) * Math.PI) / 180);
  return { w: (e - w) * k, h: (n - s) * 110574, to: ([lat, lng]) => [(lng - w) * k, (n - lat) * 110574], from: ([x, y]) => [+(n - y / 110574).toFixed(6), +(w + x / k).toFixed(6)] };
}

function inside([x, y], poly) {
  let hit = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i, i += 1) {
    const [a, b] = poly[i], [c, d] = poly[j];
    if ((b > y) !== (d > y) && x < ((c - a) * (y - b)) / (d - b) + a) hit = !hit;
  }
  return hit;
}
export const contains = (shape, point) => inside(point, shape);

function simplify(pts, tol) {
  if (pts.length < 3) return pts;
  const [[ax, ay], [bx, by]] = [pts[0], pts.at(-1)], len = Math.hypot(bx - ax, by - ay);
  let far = 0, at = 0;
  for (let i = 1; i < pts.length - 1; i += 1) {
    const [x, y] = pts[i], d = len ? Math.abs((bx - ax) * (ay - y) - (ax - x) * (by - ay)) / len : Math.hypot(x - ax, y - ay);
    if (d > far) { far = d; at = i; }
  }
  return far > tol ? [...simplify(pts.slice(0, at + 1), tol).slice(0, -1), ...simplify(pts.slice(at), tol)] : [pts[0], pts.at(-1)];
}
function simplifyRing(ring, tol, max = 80) {
  let far = 0, best = -1;
  ring.forEach(([x, y], i) => { const d = Math.hypot(x - ring[0][0], y - ring[0][1]); if (d > best) { best = d; far = i; } });
  for (let t = tol; ; t *= 1.5) {
    const out = [...simplify(ring.slice(0, far + 1), t).slice(0, -1), ...simplify([...ring.slice(far), ring[0]], t).slice(0, -1)];
    if (out.length <= max || t > 1000) return out;
  }
}
function thin(points) {
  if (points.length <= 150) return points;
  const p = plane(points);
  return simplifyRing(points.map(p.to), 1, 150).map(p.from);
}

/* ---------- ruas ---------- */
const WIDTH = { motorway: 16, trunk: 14, primary: 12, secondary: 11, tertiary: 10 };
const KINDS = 'motorway|trunk|primary|secondary|tertiary|unclassified|residential|living_street|pedestrian|road|track|motorway_link|trunk_link|primary_link|secondary_link|tertiary_link';
const SERVERS = ['https://overpass.private.coffee/api/interpreter', 'https://overpass-api.de/api/interpreter'];

export const areaKm2 = (border) => { const pts = border.map(plane(border).to); return Math.abs(pts.reduce((sum, [x, y], i) => { const [a, b] = pts[(i + 1) % pts.length]; return sum + x * b - a * y; }, 0)) / 2e6; };

// Devolve as ruas e, junto, os nomes de bairros e povoados que o mapa tem.
export async function fetchStreets(border) {
  const p = plane(border);
  if (Math.max(p.w, p.h) > 80000) throw new Error('Esta borda é grande demais. Divida o arquivo em partes de até 80 km.');
  const [s, w, n, e] = box(border), m = 0.001, kinds = Math.max(p.w, p.h) > 15000 ? KINDS.replace('|track', '') : KINDS;
  const where = `(${[s - m, w - m, n + m, e + m].map((x) => x.toFixed(6)).join(',')})`;
  const query = `[out:json][timeout:60];way["highway"~"^(${kinds})$"]${where};out geom;node["place"~"^(town|suburb|quarter|neighbourhood|village|hamlet)$"]["name"]${where};out;`;
  for (const server of SERVERS) {
    try {
      const res = await fetch(server, { method: 'POST', body: new URLSearchParams({ data: query }), signal: AbortSignal.timeout(60000) });
      if (!res.ok) continue;
      const { elements, remark } = await res.json();
      if (remark && !elements.length) continue;
      const streets = elements.filter((x) => x.nodes && x.geometry).map((x) => ({ name: (x.tags.name || '').replace(/\s+/g, ' '), width: WIDTH[x.tags.highway] || 8, homes: /residential|living_street/.test(x.tags.highway), nodes: x.nodes, points: x.geometry.map((g) => [g.lat, g.lon]) }));
      streets.places = elements.filter((x) => x.type === 'node').map((x) => ({ name: x.tags.name, at: [x.lat, x.lon] }));
      return streets;
    } catch { /* tenta o próximo servidor */ }
  }
  throw new Error('O mapa de ruas não respondeu. Espere um minuto e tente de novo.');
}

// Rua sem saída não separa quadra: tira as pontas soltas que terminam dentro da borda.
function withoutDeadEnds(streets, border) {
  const links = new Map(), edges = [];
  for (const { nodes, points, width } of streets) {
    for (let i = 1; i < nodes.length; i += 1) {
      const edge = { ends: [nodes[i - 1], nodes[i]], points: [points[i - 1], points[i]], width };
      edges.push(edge);
      edge.ends.forEach((id, j) => { if (!links.has(id)) links.set(id, { edges: new Set(), at: edge.points[j] }); links.get(id).edges.add(edge); });
    }
  }
  const queue = [...links.keys()], gone = new Set();
  while (queue.length) {
    const node = links.get(queue.pop());
    if (node.edges.size !== 1 || !inside(node.at, border)) continue;
    const [edge] = node.edges;
    gone.add(edge);
    edge.ends.forEach((id) => { links.get(id).edges.delete(edge); queue.push(id); });
  }
  return edges.filter((x) => !gone.has(x));
}

/* ---------- sugestão ---------- */
// cuts: riscos que dividem, [[ponto, ponto], …]. joins: pares de pontos, um dentro de cada quadra a juntar.
// frame: só olha este pedaço [sul, oeste, norte, leste] e deixa de fora o que não é cercado por ruas.
export function suggest(border, streets, { cuts = [], joins = [], frame = null } = {}) {
  const corners = frame && [[frame[0], frame[1]], [frame[0], frame[3]], [frame[2], frame[3]], [frame[2], frame[1]]];
  const p = plane(corners || border), pad = 2;
  const s = frame ? Math.min(1, Math.sqrt(8e6 / (p.w * p.h))) : Math.min(2, 1400 / Math.max(p.w, p.h));
  const W = Math.ceil(p.w * s) + pad * 2, H = Math.ceil(p.h * s) + pad * 2, N = W * H;
  const px = (pt) => { const [x, y] = p.to(pt); return [x * s + pad, y * s + pad]; };
  const canvas = document.createElement('canvas'); canvas.width = W; canvas.height = H;
  const g = canvas.getContext('2d', { willReadFrequently: true });
  const path = (pts) => { g.beginPath(); pts.forEach((pt, i) => g[i ? 'lineTo' : 'moveTo'](...px(pt))); };
  const read = () => { const d = g.getImageData(0, 0, W, H).data, out = new Uint8Array(N); for (let i = 0; i < N; i += 1) out[i] = d[i * 4] > 127 ? 1 : 0; return out; };
  g.fillStyle = '#000'; g.fillRect(0, 0, W, H); g.fillStyle = '#fff'; path(border); g.closePath(); g.fill();
  const area = read();
  g.strokeStyle = '#000'; g.lineCap = 'round'; g.lineJoin = 'round';
  for (const e of withoutDeadEnds(streets, corners || border)) { g.lineWidth = Math.max(2, e.width * s); path(e.points); g.stroke(); }
  for (const c of cuts) { g.lineWidth = Math.max(2, 3 * s); path(c); g.stroke(); }
  const free = read();
  for (let x = 0; x < W; x += 1) free[x] = free[N - 1 - x] = 0;
  for (let y = 0; y < H; y += 1) free[y * W] = free[y * W + W - 1] = 0;

  // Distância de cada ponto até a rua ou a borda mais próxima.
  const dist = new Float32Array(N), D = Math.SQRT2;
  for (let i = W; i < N - W; i += 1) if (free[i]) dist[i] = Math.min(dist[i - 1] + 1, dist[i - W] + 1, dist[i - W - 1] + D, dist[i - W + 1] + D);
  for (let i = N - W - 1; i >= W; i -= 1) if (free[i]) dist[i] = Math.min(dist[i], dist[i + 1] + 1, dist[i + W] + 1, dist[i + W + 1] + D, dist[i + W - 1] + D);

  // Só o miolo vira quadra. Assim a tira fina entre a rua e a borda não conta.
  const label = new Int32Array(N), near = [1, -1, W, -W], blocks = [], core = 5 * s, deep = 8 * s;
  for (let i = 0; i < N; i += 1) {
    if (label[i] || dist[i] <= core) continue;
    const id = blocks.length + 1, stack = [i]; label[i] = id;
    const block = { id, at: i, size: 0, open: false };
    while (stack.length) {
      const a = stack.pop();
      if (dist[a] > dist[block.at]) block.at = a;
      block.size += 1;
      const x = a % W, rim = core + 4;
      if (x < rim || x > W - rim || a < rim * W || a > N - rim * W) block.open = true;
      for (const d of near) if (!label[a + d] && dist[a + d] > core) { label[a + d] = id; stack.push(a + d); }
    }
    blocks.push(block);
  }
  const grow = (seeds, steps, ok, visit) => { let edge = seeds; for (let n = 1; n <= steps && edge.length; n += 1) { const next = []; for (const a of edge) for (const d of near) if (ok(a + d)) { visit(a + d, a, n); next.push(a + d); } edge = next; } };
  const seeds = []; for (let i = 0; i < N; i += 1) if (label[i]) seeds.push(i);
  grow(seeds, Math.ceil(core * 1.5), (i) => free[i] && !label[i], (i, from) => { label[i] = label[from]; });

  const alive = new Map(blocks.filter((b) => dist[b.at] >= deep && !(frame && (b.open || b.size / s / s > MAX_BLOCK))).map((b) => [b.id, b]));
  const find = (pt) => { const [x, y] = px(pt).map(Math.floor); return x >= 0 && y >= 0 && x < W && y < H ? label[y * W + x] : 0; };
  for (const [p1, p2] of joins) {
    const a = find(p1), b = find(p2);
    if (!a || !b || a === b || !alive.has(a) || !alive.has(b)) continue;
    const reach = Math.ceil(26 * s), far = (id) => { const out = new Map(), from = []; for (let i = 0; i < N; i += 1) if (label[i] === id) from.push(i); grow(from, reach, (i) => area[i] && !label[i] && !out.has(i), (i, _, n) => out.set(i, n)); return out; };
    const da = far(a), db = far(b);
    const gap = [...da.keys()].filter((i) => db.has(i) && da.get(i) + db.get(i) <= reach);
    if (!gap.length) { const e = new Error('Essas duas quadras não são vizinhas.'); e.join = true; throw e; }
    gap.forEach((i) => { label[i] = a; });
    for (let i = 0; i < N; i += 1) if (label[i] === b) label[i] = a;
    if (dist[alive.get(b).at] > dist[alive.get(a).at]) alive.get(a).at = alive.get(b).at;
    alive.delete(b);
  }

  const back = (x, y) => p.from([(x - pad) / s, (y - pad) / s]);
  const out = [...alive.values()].map(({ id, at }) => {
    const ring = trace(label, id, W);
    return { inside: back((at % W) + 0.5, Math.floor(at / W) + 0.5), y: Math.floor(at / W) / s, x: (at % W) / s, shape: simplifyRing(ring, Math.max(1.5, 2.5 * s)).map(([x, y]) => back(x, y)) };
  }).filter((b) => b.shape.length > 2);
  // Numera como se lê: de cima para baixo, em faixas, da esquerda para a direita.
  const order = [];
  for (const b of out.sort((a, c) => a.y - c.y)) { const row = order.at(-1); if (row && b.y - row[0].y < 45) row.push(b); else order.push([b]); }
  return order.flatMap((row) => row.sort((a, c) => a.x - c.x)).map(({ inside: at, shape }) => ({ inside: at, shape }));
}

/* ---------- congregação inteira ---------- */
const MAX_BLOCK = 80000; // m²: acima disso é terreno vazio, não quadra.

// Acha as cidades e povoados dentro da borda, pelos trechos com ruas de casas.
export function findTowns(border, streets) {
  const p = plane(border), size = 200, cells = new Map();
  for (const { homes, points } of streets) {
    if (!homes) continue;
    for (let i = 1; i < points.length; i += 1) {
      const a = p.to(points[i - 1]), b = p.to(points[i]), n = Math.ceil(Math.hypot(b[0] - a[0], b[1] - a[1]) / 40) || 1;
      for (let k = 0; k < n; k += 1) {
        const q = [a[0] + ((b[0] - a[0]) * k) / n, a[1] + ((b[1] - a[1]) * k) / n];
        if (!inside(p.from(q), border)) continue;
        const key = `${Math.floor(q[0] / size)},${Math.floor(q[1] / size)}`;
        cells.set(key, (cells.get(key) || 0) + 1);
      }
    }
  }
  const towns = [], seen = new Set();
  for (const first of cells.keys()) {
    if (seen.has(first)) continue;
    const stack = [first], town = [Infinity, Infinity, -Infinity, -Infinity]; let count = 0; seen.add(first);
    while (stack.length) {
      const key = stack.pop(), [x, y] = key.split(',').map(Number);
      count += cells.get(key);
      town[0] = Math.min(town[0], x); town[1] = Math.min(town[1], y); town[2] = Math.max(town[2], x + 1); town[3] = Math.max(town[3], y + 1);
      for (let dx = -2; dx <= 2; dx += 1) for (let dy = -2; dy <= 2; dy += 1) { const k = `${x + dx},${y + dy}`; if (cells.has(k) && !seen.has(k)) { seen.add(k); stack.push(k); } }
    }
    if (count < 8) continue;
    const [n, w] = p.from([town[0] * size - 150, town[1] * size - 150]), [s, e] = p.from([town[2] * size + 150, town[3] * size + 150]);
    towns.push({ frame: [s, w, n, e], count });
  }
  return towns.sort((a, b) => b.count - a.count);
}

// Junta quadras vizinhas em territórios de tamanho parecido, cortando sempre no lado mais comprido.
export function group(blocks, target) {
  if (!blocks.length) return [];
  const p = plane([...blocks.map((b) => b.inside), blocks[0].inside]);
  const split = (list, parts) => {
    if (parts < 2) return [list];
    const xs = list.map((b) => b.m[0]), ys = list.map((b) => b.m[1]);
    const axis = Math.max(...xs) - Math.min(...xs) > Math.max(...ys) - Math.min(...ys) ? 0 : 1;
    const half = Math.floor(parts / 2), sorted = [...list].sort((a, b) => a.m[axis] - b.m[axis]), ideal = Math.round((list.length * half) / parts);
    // Perto da metade, corta no maior vão, para um terreno vazio ou uma avenida larga não ficar no meio de um território.
    const play = Math.round(target * 0.35), gap = (i) => sorted[i].m[axis] - sorted[i - 1].m[axis] - Math.abs(i - ideal) * 4;
    let at = ideal;
    for (let i = Math.max(1, ideal - play); i <= Math.min(list.length - 1, ideal + play); i += 1) if (gap(i) > gap(at)) at = i;
    return [...split(sorted.slice(0, at), half), ...split(sorted.slice(at), parts - half)];
  };
  const order = new Map(blocks.map((b, i) => [b, i]));
  return split(blocks.map((b) => { b.m = p.to(b.inside); return b; }), Math.max(1, Math.round(blocks.length / target))).map((g) => g.sort((a, b) => order.get(a) - order.get(b)));
}

// Separa as quadras pela área de cada grupo. As linhas são traçadas à mão: quadra a até 120 m de uma área entra na mais próxima.
export function byArea(blocks, areas) {
  const p = plane(areas.flat()), polys = areas.map((area) => area.map(p.to));
  const away = ([x, y], poly) => Math.min(...poly.map(([ax, ay], i) => {
    const [bx, by] = poly[(i + 1) % poly.length], dx = bx - ax, dy = by - ay, k = Math.max(0, Math.min(1, ((x - ax) * dx + (y - ay) * dy) / (dx * dx + dy * dy || 1)));
    return Math.hypot(ax + k * dx - x, ay + k * dy - y);
  }));
  const out = areas.map(() => []);
  blocks.forEach((b) => {
    const at = p.to(b.inside); let best = polys.findIndex((poly) => inside(at, poly));
    if (best < 0) { const far = polys.map((poly) => away(at, poly)), near = Math.min(...far); if (near < 120) best = far.indexOf(near); }
    if (best >= 0) out[best].push(b);
  });
  return out;
}

// Preenche o que ficou sem quadra dentro das áreas dos grupos: casas na beirada, em rua sem saída ou em volta de terreno
// vazio. As ruas continuam separando, e campo grande é repartido. Devolve [{ inside, shape, area }], sem furos nos desenhos.
export function fillGaps(border, areas, shapes, streets) {
  const p = plane(areas.flat()), pad = 2, s = Math.min(1, Math.sqrt(1.4e7 / (p.w * p.h)));
  const W = Math.ceil(p.w * s) + pad * 2, H = Math.ceil(p.h * s) + pad * 2, N = W * H, near = [1, -1, W, -W];
  const canvas = document.createElement('canvas'); canvas.width = W; canvas.height = H;
  const g = canvas.getContext('2d', { willReadFrequently: true });
  const path = (pts) => { g.beginPath(); pts.forEach((pt, i) => { const [x, y] = p.to(pt); g[i ? 'lineTo' : 'moveTo'](x * s + pad, y * s + pad); }); };
  const read = () => { const d = g.getImageData(0, 0, W, H).data, out = new Uint8Array(N); for (let i = 0; i < N; i += 1) out[i] = d[i * 4] > 127 ? 1 : 0; return out; };
  const clear = () => { g.fillStyle = '#000'; g.fillRect(0, 0, W, H); g.fillStyle = '#fff'; };
  const owner = new Uint8Array(N);
  areas.forEach((area, n) => { clear(); path(area); g.fill(); const on = read(); for (let i = 0; i < N; i += 1) if (on[i] && !owner[i]) owner[i] = n + 1; });
  clear(); if (border) { path(border); g.fill(); } else g.fillRect(0, 0, W, H);
  g.fillStyle = g.strokeStyle = '#000'; g.lineCap = g.lineJoin = 'round'; g.lineWidth = 2;
  shapes.forEach((shape) => { path(shape); g.closePath(); g.fill(); g.stroke(); });
  for (const e of withoutDeadEnds(streets, [[0, 0], [p.w, 0], [p.w, p.h], [0, p.h]].map(p.from))) { g.lineWidth = Math.max(2, e.width * s); path(e.points); g.stroke(); }
  const free = read();
  for (let i = 0; i < N; i += 1) { const x = i % W; if (!owner[i] || x < 2 || x > W - 3 || i < 2 * W || i >= N - 2 * W) free[i] = 0; }

  const dist = new Float32Array(N), D = Math.SQRT2, core = Math.max(1.5, 4 * s);
  for (let i = W; i < N - W; i += 1) if (free[i]) dist[i] = Math.min(dist[i - 1] + 1, dist[i - W] + 1, dist[i - W - 1] + D, dist[i - W + 1] + D);
  for (let i = N - W - 1; i >= W; i -= 1) if (free[i]) dist[i] = Math.min(dist[i], dist[i + 1] + 1, dist[i + W] + 1, dist[i + W + 1] + D, dist[i + W - 1] + D);

  // Pedaços ligados dentro de uma lista de pontos.
  const mark = new Uint8Array(N);
  const pieces = (list) => {
    const out = [];
    list.forEach((i) => { mark[i] = 1; });
    for (const first of list) {
      if (!mark[first]) continue;
      const piece = [first]; mark[first] = 0;
      for (let n = 0; n < piece.length; n += 1) for (const d of near) { const b = piece[n] + d; if (mark[b]) { mark[b] = 0; piece.push(b); } }
      out.push(piece);
    }
    return out;
  };
  const least = 500 * s * s, field = 200000 * s * s;
  const halve = (piece) => {
    if (piece.length < least) return [];
    if (piece.length < field * 1.5) return [piece];
    let x0 = W, x1 = 0, y0 = H, y1 = 0;
    for (const i of piece) { const x = i % W, y = (i - x) / W; if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y; }
    const at = x1 - x0 > y1 - y0 ? (i) => i % W : (i) => Math.floor(i / W), sorted = piece.map(at).sort((a, b) => a - b), mid = sorted[sorted.length >> 1];
    return [...pieces(piece.filter((i) => at(i) < mid)), ...pieces(piece.filter((i) => at(i) >= mid))].flatMap(halve);
  };
  const inner = []; for (let i = 0; i < N; i += 1) if (dist[i] > core) inner.push(i);
  const label = new Int32Array(N), done = [];
  for (const whole of pieces(inner)) {
    if (whole.length < least) continue;
    const count = areas.map(() => 0); whole.forEach((i) => { count[owner[i] - 1] += 1; });
    // Sobra pequena do outro lado do traço vai junto; pedaço que atravessa mesmo dois grupos é cortado no traço.
    const main = count.indexOf(Math.max(...count));
    const parts = count[main] > whole.length * 0.85 ? [[main, whole]] : areas.flatMap((_, n) => (count[n] ? pieces(whole.filter((i) => owner[i] === n + 1)).map((x) => [n, x]) : []));
    for (const [area, part] of parts) for (const piece of halve(part)) { done.push({ area, piece }); for (const i of piece) label[i] = done.length; }
  }
  // Volta a encostar na rua, na quadra vizinha e no traço.
  let edge = done.flatMap(({ piece }) => piece.filter((i) => near.some((d) => !label[i + d])));
  for (let n = 0; n < Math.ceil(core * 1.5) && edge.length; n += 1) { const next = []; for (const a of edge) for (const d of near) if (free[a + d] && !label[a + d]) { label[a + d] = label[a]; done[label[a] - 1].piece.push(a + d); next.push(a + d); } edge = next; }

  return done.map(({ area, piece }, n) => {
    const id = n + 1;
    let x0 = W, x1 = 0, y0 = H, y1 = 0, best = piece[0];
    for (const i of piece) { const x = i % W, y = (i - x) / W; if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y; if (dist[i] > dist[best]) best = i; }
    // Um desenho não pode ter furo: abre um corte fino do furo até a beirada.
    const w = x1 - x0 + 3, hh = y1 - y0 + 3, seen = new Uint8Array(w * hh), at = (k) => (Math.floor(k / w) + y0 - 1) * W + (k % w) + x0 - 1;
    const flood = (from) => { const list = [from]; seen[from] = 1; for (let k = 0; k < list.length; k += 1) { const x = list[k] % w, y = Math.floor(list[k] / w); for (let dy = -1; dy <= 1; dy += 1) for (let dx = -1; dx <= 1; dx += 1) { const xx = x + dx, yy = y + dy, q = yy * w + xx; if (xx >= 0 && yy >= 0 && xx < w && yy < hh && !seen[q] && label[at(q)] !== id) { seen[q] = 1; list.push(q); } } } return list; };
    flood(0);
    for (let k = 0; k < seen.length; k += 1) {
      if (seen[k] || label[at(k)] === id) continue;
      const hole = flood(k);
      if (hole.length < 150 * s * s) { hole.forEach((q) => { label[at(q)] = id; }); continue; }
      for (let i = at(k) - W; label[i] === id; i -= W) { label[i] = 0; if (label[i + 1] === id) label[i + 1] = 0; }
    }
    // O corte pode soltar um cantinho: fica o pedaço maior.
    const [main, ...bits] = pieces(piece.filter((i) => label[i] === id)).sort((a, b) => b.length - a.length);
    bits.flat().forEach((i) => { label[i] = 0; });
    best = main.reduce((a, b) => (dist[b] > dist[a] ? b : a));
    const back = ([x, y]) => p.from([(x - pad) / s, (y - pad) / s]), shape = simplifyRing(trace(label, id, W), Math.max(1.2, 2.5 * s), 180);
    return { area, inside: back([(best % W) + 0.5, Math.floor(best / W) + 0.5]), shape: shape.map(back) };
  }).filter((b) => b.shape.length > 2);
}

// Ordem da numeração: começa no centro da cidade maior e vai para o vizinho mais próximo; povoados e sítios ficam por último.
export function inOrder(towns, places) {
  towns = towns.filter((groups) => groups.length);
  const spots = towns.map((groups) => groups.map((blocks) => ({ blocks, at: [0, 1].map((i) => blocks.reduce((sum, b) => sum + b.inside[i] / blocks.length, 0)) })));
  const all = spots.flat();
  if (!all.length) return [];
  const p = plane([...all.map((g) => g.at), ...places.map((q) => q.at)]), dist = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1]);
  all.forEach((g) => { g.m = p.to(g.at); });
  const middle = [0, 1].map((i) => spots[0].map((g) => g.m[i]).sort((a, b) => a - b)[spots[0].length >> 1]);
  const downtown = places.filter((q) => /^centro\b/i.test(q.name)).map((q) => p.to(q.at)).sort((a, b) => dist(a, middle) - dist(b, middle))[0];
  const start = downtown && dist(downtown, middle) < 4000 ? downtown : middle, out = [];
  let last = start;
  for (const rest of [[...spots[0]], spots.slice(1).flat()]) {
    while (rest.length) {
      const cost = (g) => dist(g.m, last) + dist(g.m, start), next = rest.reduce((a, b) => (cost(b) < cost(a) ? b : a));
      rest.splice(rest.indexOf(next), 1); out.push(next.blocks); last = next.m;
    }
  }
  return out;
}

function placeName(places, blocks) {
  const at = blocks.reduce((sum, b) => [sum[0] + b.inside[0] / blocks.length, sum[1] + b.inside[1] / blocks.length], [0, 0]);
  const near = places.map((q) => ({ name: q.name, d: Math.hypot(q.at[0] - at[0], q.at[1] - at[1]) * 111320 })).sort((a, b) => a.d - b.d)[0];
  return near && near.d < 1200 ? near.name : '';
}

// Ruas com nome que passam encostadas nas quadras, da que mais encosta para a que menos encosta.
function streetNames(p, streets, blocks) {
  const edges = blocks.flatMap(({ shape }) => { const q = shape.map(p.to); return q.map((a, i) => [a, q[(i + 1) % q.length]]); });
  const xs = edges.map(([a]) => a[0]), ys = edges.map(([a]) => a[1]), far = 20;
  const [x0, x1, y0, y1] = [Math.min(...xs) - far, Math.max(...xs) + far, Math.min(...ys) - far, Math.max(...ys) + far];
  const near = ([x, y]) => edges.some(([[ax, ay], [bx, by]]) => {
    const dx = bx - ax, dy = by - ay, k = Math.max(0, Math.min(1, ((x - ax) * dx + (y - ay) * dy) / (dx * dx + dy * dy || 1)));
    return Math.hypot(ax + k * dx - x, ay + k * dy - y) < far;
  });
  const total = new Map();
  for (const { name, points } of streets) {
    if (!name) continue;
    const q = points.map(p.to);
    for (let i = 1; i < q.length; i += 1) {
      const [a, b] = [q[i - 1], q[i]], long = Math.hypot(b[0] - a[0], b[1] - a[1]), steps = Math.ceil(long / 40);
      for (let n = 0; n < steps; n += 1) {
        const k = (n + 0.5) / steps, at = [a[0] + k * (b[0] - a[0]), a[1] + k * (b[1] - a[1])];
        if (at[0] > x0 && at[0] < x1 && at[1] > y0 && at[1] < y1 && near(at)) total.set(name, (total.get(name) || 0) + long / steps);
      }
    }
  }
  return [...total].sort((a, b) => b[1] - a[1]).map(([name]) => name);
}

// Bairro e rua principal. Nenhum nome se repete: sem rua, vale só o bairro, e os seguintes viram "parte 2", "parte 3".
export function nameAll(groups, streets, taken = []) {
  const used = new Set(taken), usedStreets = new Set();
  return groups.map((blocks) => {
    const p = plane(blocks.flatMap((b) => b.shape)), place = placeName(streets.places, blocks);
    const all = streetNames(p, streets, blocks), free = all.filter((name) => !usedStreets.has(name));
    const options = [...free, ...all].map((name) => (place ? `${place}, ${name}` : name));
    if (place) options.push(place);
    let name = options.find((x) => !used.has(x));
    for (let n = place ? 2 : 1; !name; n += 1) { const x = place ? `${place}, parte ${n}` : `Sem nome ${n}`; if (!used.has(x)) name = x; }
    const street = all.find((x) => name.endsWith(x));
    if (street) usedStreets.add(street);
    used.add(name);
    return name.slice(0, 100);
  });
}

// Contorno de fora de uma quadra, andando pelos cantos dos pontos com a quadra sempre à direita.
function trace(label, id, W) {
  const start = label.indexOf(id), is = (x, y) => label[y * W + x] === id;
  const x0 = start % W, y0 = Math.floor(start / W), ring = [];
  let x = x0, y = y0, d = 0;
  do {
    const right = [is(x, y), is(x - 1, y), is(x - 1, y - 1), is(x, y - 1)][d], left = [is(x, y - 1), is(x, y), is(x - 1, y), is(x - 1, y - 1)][d];
    const turn = !right ? 1 : left ? 3 : 0;
    if (turn) { ring.push([x, y]); d = (d + turn) % 4; }
    if (turn !== 1) { x += [1, 0, -1, 0][d]; y += [0, 1, 0, -1][d]; }
  } while (x !== x0 || y !== y0 || d !== 0);
  return ring;
}
