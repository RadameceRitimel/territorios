// Teste de ponta a ponta, do app em branco até a cópia de segurança.
// Antes: npx wrangler dev --port 8799 --var VARIAS_CONGREGACOES:sim
// e, para a cópia de uma congregação só, com banco vazio: npx wrangler dev --port 8798 --persist-to .wrangler/uma
// Uso: CHROMIUM=/caminho node test/fluxo.mjs [pasta-das-telas]
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { chromium } from 'playwright-core';

const URL_ = 'http://localhost:8799/', SHOTS = process.argv[2];
const browser = await chromium.launch({ executablePath: process.env.CHROMIUM });
const errors = [];
async function device(options = {}) {
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, locale: 'pt-BR', acceptDownloads: true, ...options });
  const page = await ctx.newPage();
  page.setDefaultTimeout(8000);
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => { if (m.type() === 'error' && !/status of 4\d\d/.test(m.text())) errors.push(m.text()); });
  // Sem internet no teste: mapas e busca de lugar são simulados.
  await page.route(/arcgisonline|tile\.openstreetmap/, (r) => r.fulfill({ contentType: 'image/svg+xml', body: '<svg xmlns="http://www.w3.org/2000/svg" width="256" height="256"><rect width="256" height="256" fill="#7d8b62" stroke="#a9b48d"/></svg>' }));
  await page.route(/nominatim/, (r) => r.fulfill({ json: [{ boundingbox: ['-3.95', '-3.93', '-38.40', '-38.37'] }], headers: { 'access-control-allow-origin': '*' } }));
  await page.route(/overpass/, (r) => r.fulfill({ json: { elements: ruas }, headers: { 'access-control-allow-origin': '*' } }));
  return page;
}
// Cidade inventada: 7 ruas por 6, mais uma rua sem saída no meio da primeira quadra.
const LAT = -5, LNG = -37, M = 1 / 110574, at = (x, y) => ({ lat: LAT - y * M, lon: LNG + x * M });
const way = (nodes, pts, highway = 'residential') => ({ type: 'way', nodes, tags: { highway }, geometry: pts.map(([x, y]) => at(x, y)) });
const ruas = [
  ...Array.from({ length: 7 }, (_, i) => way(Array.from({ length: 6 }, (_, j) => i * 10 + j), Array.from({ length: 6 }, (_, j) => [i * 100, j * 80]))),
  ...Array.from({ length: 6 }, (_, j) => way(Array.from({ length: 7 }, (_, i) => i * 10 + j), Array.from({ length: 7 }, (_, i) => [i * 100, j * 80]))),
  way([900, 901], [[50, 0], [50, 45]]), { type: 'node', tags: { name: 'Vila Teste', place: 'village' }, ...at(300, 200) },
];
const kml = (...areas) => ({ name: 'mapa.kml', mimeType: 'text/xml', buffer: Buffer.from(`<?xml version="1.0"?><kml xmlns="http://www.opengis.net/kml/2.2"><Document>${areas.map(([name, x1, y1, x2, y2]) => `<Placemark><name>${name}</name><Polygon><outerBoundaryIs><LinearRing><coordinates>${[[x1, y1], [x2, y1], [x2, y2], [x1, y2], [x1, y1]].map(([x, y]) => `${at(x, y).lon},${at(x, y).lat},0`).join(' ')}</coordinates></LinearRing></outerBoundaryIs></Polygon></Placemark>`).join('')}</Document></kml>`) });
const shot = async (page, name) => { if (SHOTS) { await page.waitForTimeout(300); await page.screenshot({ path: `${SHOTS}/${name}.png` }); } };
const tapMap = async (page, sel, pts) => { const el = page.locator(sel); await el.scrollIntoViewIfNeeded(); const b = await el.boundingBox(); for (const [x, y] of pts) { await page.mouse.click(b.x + b.width * x, b.y + b.height * y); await page.waitForTimeout(320); } };
const btn = (page, name) => page.getByRole('button', { name, exact: true });

async function photo(page) {
  const data = await page.evaluate(() => {
    const c = document.createElement('canvas'); c.width = 3000; c.height = 2400; const g = c.getContext('2d');
    g.fillStyle = '#efe9d8'; g.fillRect(0, 0, 3000, 2400); g.fillStyle = '#cfd8b4';
    for (let x = 0; x < 3; x++) for (let y = 0; y < 2; y++) g.fillRect(200 + x * 900, 200 + y * 1050, 750, 850);
    return c.toDataURL('image/png').split(',')[1];
  });
  return { name: 'cartao.png', mimeType: 'image/png', buffer: Buffer.from(data, 'base64') };
}

const start = async (page, space, name, url = URL_) => {
  await page.goto(url); await page.getByRole('link', { name: 'Começar uma congregação' }).click();
  await page.fill('[name=space]', space); await page.fill('[name=name]', name);
  await page.fill('[name=password]', 'teste-1234'); await page.fill('[name=again]', 'teste-1234');
};

const ana = await device();
await ana.goto(URL_); await shot(ana, '1-inicio');
await start(ana, 'Congregação Teste', 'Ana Prado');
assert.equal(await ana.inputValue('[name=username]'), 'ana');
await btn(ana, 'Criar').click();
await ana.getByText('Vamos cadastrar o primeiro território').waitFor();

// Território por foto
await ana.getByRole('link', { name: 'Cadastrar um por um' }).click();
await ana.fill('[name=name]', 'Centro <b>x</b>');
await ana.setInputFiles('#photo input', await photo(ana));
await btn(ana, 'Desenhar quadra').click();
await tapMap(ana, '#map', [[0.1, 0.3], [0.32, 0.3], [0.32, 0.48], [0.1, 0.48]]);
await shot(ana, '2-desenhando');
await btn(ana, 'Quadra pronta').click();
await btn(ana, 'Marcar só um ponto').click();
await tapMap(ana, '#map', [[0.55, 0.4]]);
assert.equal(await ana.locator('.edit-quad').count(), 2);
await shot(ana, '3-cadastro');
await btn(ana, 'Salvar território').click();
await ana.getByRole('heading', { name: '1 · Centro <b>x</b>' }).waitFor();

// Marca em parte, com desenho e observação, e confere que tudo volta
await ana.locator('.quad').first().click();
await ana.getByLabel('Feita em parte').check();
await btn(ana, 'Desenhar').click();
await ana.waitForTimeout(400);
{ const el = ana.locator('#dmap'); await el.scrollIntoViewIfNeeded(); const b = await el.boundingBox(); await ana.mouse.move(b.x + 100, b.y + 90); await ana.mouse.down(); for (let i = 0; i < 12; i++) await ana.mouse.move(b.x + 100 + i * 12, b.y + 90 + (i % 2) * 30); await ana.mouse.up(); }
await ana.fill('[name=note]', 'Falta a rua de baixo');
await shot(ana, '4-em-parte');
await btn(ana, 'Salvar').click();
await ana.getByText('Falta a rua de baixo').waitFor();
await ana.locator('.quad').nth(1).click(); await btn(ana, 'Salvar').click();
await ana.getByText('1 de 2 quadras feitas, 1 em parte · faltam 1.').first().waitFor(); await ana.getByText('50%').waitFor();
await ana.locator('.quad').first().click(); await btn(ana, 'Corrigir').click();
assert.equal(await ana.inputValue('[name=note]'), 'Falta a rua de baixo');
assert.ok(await btn(ana, 'Desfazer').isEnabled());
await ana.waitForTimeout(300); assert.ok(await ana.locator('#dmap path[stroke="#e02020"]').count());
await btn(ana, 'Cancelar').click();
await shot(ana, '5-territorio');

// Cada vez é um registro: a quadra feita de novo conta duas vezes, e excluir o registro volta atrás
await ana.locator('.quad').nth(1).click(); await ana.getByText('Histórico da quadra').waitFor(); await ana.fill('[name=person]', 'José Alves'); await btn(ana, 'Salvar').click();
await ana.getByText('2 vezes · Feita em').waitFor(); await shot(ana, '5-duas-vezes');
await ana.goto(`${URL_}#historico`); await ana.getByText('3 registros.').waitFor(); await ana.fill('#q', 'jose'); assert.equal(await ana.locator('.record').count(), 1); await shot(ana, '5-historico');
await btn(ana, 'Corrigir').click(); await btn(ana, 'Excluir este registro').click(); await btn(ana, 'Excluir').click(); await ana.getByText('2 registros.').waitFor();
await ana.goto(`${URL_}#`); await ana.getByText('1 de 2 quadras feitas, 1 em parte · faltam 1').waitFor(); await ana.locator('.terr').click(); await ana.locator('.quad').getByText('Feita em').waitFor();

// Editar não apaga as marcações
await ana.getByRole('link', { name: 'Editar' }).click(); await ana.fill('[name=notes]', 'Perto da praça'); await btn(ana, 'Salvar território').click();
await ana.getByText('Perto da praça').waitFor(); await ana.getByText('Falta a rua de baixo').waitFor();

// Pessoa nova recebe convite
await ana.getByRole('link', { name: 'Menu' }).click(); await ana.getByRole('link', { name: 'Pessoas e acessos' }).click();
await btn(ana, 'Criar').click(); await ana.fill('dialog [name=name]', 'João Lima'); await btn(ana, 'Criar acesso').click();
const invite = await ana.locator('.note.pre').innerText(); await shot(ana, '6-convite');
const link = /http\S+/.exec(invite)[0], temp = /provisória: (\S+)/.exec(invite)[1];
await btn(ana, 'Fechar').click();
const joao = await device(); await joao.goto(link);
await joao.getByRole('heading', { name: 'Congregação Teste' }).waitFor();
await joao.fill('[name=username]', 'joao'); await joao.fill('[name=password]', 'errada-123'); await btn(joao, 'Entrar').click();
await joao.getByText('Usuário ou senha não conferem.').waitFor();
await joao.fill('[name=password]', temp); await btn(joao, 'Entrar').click();
await joao.getByRole('heading', { name: 'Crie a sua senha' }).waitFor();
await joao.fill('[name=old]', temp); await joao.fill('[name=password]', 'outra-5678'); await joao.fill('[name=again]', 'outra-5678'); await btn(joao, 'Salvar senha').click();
await joao.getByText('Centro <b>x</b>').waitFor();
assert.equal(await joao.getByRole('link', { name: 'Cadastrar' }).count(), 0);
const call = (page, action, body) => page.evaluate(async ([a, b]) => { const r = await fetch(`/api/${a}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(b) }); return { status: r.status, ...(await r.json()) }; }, [action, body]);
const tid = (await call(ana, 'state', {})).territories[0].id;
for (const a of ['remove', 'assign', 'finish', 'people', 'names', 'outing', 'plan', 'remove-plan', 'delete-space']) assert.equal((await call(joao, a, { id: tid })).status, 403, a);

// Entrega e devolução
await ana.goto(`${URL_}#territorio-${tid}`);
await btn(ana, 'Entregar para alguém').click(); await ana.fill('[name=person]', 'João Lima'); await btn(ana, 'Entregar').click();
await ana.getByText('Entregue.').waitFor(); await ana.goto(`${URL_}#`); await ana.getByText('Com João Lima desde').waitFor();
await ana.locator('.terr').click(); await btn(ana, 'Registrar devolução').click(); await btn(ana, 'Registrar').click();
await ana.getByText('1 de 2', { exact: true }).waitFor();

// Programação de campo: saída, dirigente, território designado e acompanhamento
await ana.goto(`${URL_}#programacao`); await btn(ana, 'Criar').click(); await ana.fill('[name=time]', '09:00'); await ana.fill('[name=place]', 'Praça'); await ana.fill('[name=leader]', 'João Lima');
await ana.getByText('O dirigente muda a cada semana?').click(); await btn(ana, 'Adicionar data').click(); await btn(ana, 'Adicionar data').click(); await ana.locator('[name=who]').first().fill('José Alves'); await ana.locator('[name=who]').nth(1).fill('João Lima'); await shot(ana, '6-saida'); await btn(ana, 'Salvar').click();
await ana.getByRole('heading', { name: 'Sábado · 09:00' }).waitFor(); await ana.locator('.outing').getByText('José Alves').first().waitFor();
await btn(ana, 'Designar território').click(); await ana.selectOption('[name=territory]', tid); await ana.locator('[name=block] option').nth(2).waitFor({ state: 'attached' }); await shot(ana, '6-designar'); await btn(ana, 'Designar').click(); await ana.getByText('Na lista desde').or(ana.getByText('quadra feita desde')).or(ana.getByText('quadras feitas desde')).first().waitFor();
await btn(ana, 'Designar território').click(); await ana.selectOption('[name=territory]', tid); await btn(ana, 'Designar').click(); await ana.getByText('Este território já está na lista desta saída.').waitFor(); await btn(ana, 'Cancelar').click();
await btn(ana, 'Designar território').click(); await ana.selectOption('[name=territory]', tid); await ana.locator('[name=block] option').nth(1).waitFor({ state: 'attached' }); await ana.selectOption('[name=block]', { index: 1 }); await btn(ana, 'Designar').click(); await ana.getByText('Ainda não foi feita').waitFor();
await btn(ana, 'Descer').first().click(); await ana.locator('.plan').first().getByText('Quadra 1').waitFor();
await btn(ana, 'Designar território').click(); await ana.selectOption('[name=lane]', 'zoom'); await ana.fill('[name=note]', 'Cartas na sala 2'); await btn(ana, 'Designar').click(); await ana.getByText('Cartas na sala 2').waitFor(); await shot(ana, '6-programacao');
await joao.goto(`${URL_}#programacao`); await joao.getByText('Cartas na sala 2').waitFor(); assert.equal(await btn(joao, 'Tirar').count(), 0);
await joao.locator('.plan a').first().click(); await joao.locator('.quad').first().click(); await joao.getByText('Quem fez: João Lima').waitFor(); await joao.getByText('Falta a rua de baixo').last().waitFor(); await btn(joao, 'Ver desenho').click(); await joao.locator('#dmap path[stroke="#e02020"]').waitFor(); await shot(joao, '20-desenho'); await btn(joao, 'Voltar').click(); await shot(joao, '21-historico-quadra'); assert.equal(await joao.locator('[name=person]').count() + await btn(joao, 'Corrigir').count(), 0); await btn(joao, 'Salvar').click(); await joao.getByText('2 de 2 quadras feitas · faltam 0.').waitFor(); await joao.locator('.quad').first().click(); assert.equal(await btn(joao, 'Corrigir').count(), 1); await btn(joao, 'Cancelar').click();
const anaRecord = (await call(joao, 'territory', { id: tid })).blocks[1].records[0]; assert.equal((await call(joao, 'unmark', { id: anaRecord.id })).status, 400); assert.equal((await call(joao, 'mark', { id: anaRecord.id, status: 2, date: '2026-01-01' })).status, 400);
await ana.goto(`${URL_}#`); await ana.goto(`${URL_}#programacao`); await ana.getByText('✓ Concluído. Feita').waitFor(); await btn(ana, 'Tirar').first().click(); await ana.waitForFunction(() => document.querySelectorAll('.plan').length === 2);
// Data especial que já passou some para quem não cuida da programação
await call(ana, 'outing', { name: 'Feriado antigo', day: 8, on_date: '2026-01-01', time: '', turns: [] }); await joao.goto(`${URL_}#`); await joao.goto(`${URL_}#programacao`); await joao.getByText('Sábado · 09:00').waitFor(); assert.equal(await joao.getByText('Feriado antigo').count(), 0);
await ana.reload(); await ana.getByText('Já passou').waitFor();
await ana.goto(`${URL_}#menos`); await ana.getByText('Última vez em').waitFor();
// Servo de territórios: cuida da programação e das entregas, mas não dos acessos
await ana.goto(`${URL_}#pessoas`); await ana.getByRole('button', { name: /João Lima/ }).click(); await ana.selectOption('[name=role]', 'servo'); await btn(ana, 'Salvar').click(); await ana.getByText('servo de territórios').waitFor();
assert.equal((await call(joao, 'names', {})).status, 200); assert.equal((await call(joao, 'people', {})).status, 403); assert.equal((await call(joao, 'remove', { id: tid })).status, 403);
await joao.reload(); await btn(joao, 'Designar território').first().waitFor(); await call(ana, 'person', { id: (await call(ana, 'people', {})).people.find((x) => x.username === 'joao').id, name: 'João Lima' });

// Território por satélite
await ana.goto(`${URL_}#editar`); await ana.fill('[name=name]', 'Bairro Novo'); await btn(ana, 'Usar o mapa da cidade').click();
await ana.fill('#place', 'Minha cidade'); await btn(ana, 'Procurar').click(); await ana.waitForTimeout(500);
await btn(ana, 'Desenhar quadra').click(); await tapMap(ana, '#map', [[0.3, 0.3], [0.7, 0.35], [0.6, 0.7]]);
// Salvar com a quadra ainda aberta guarda a quadra, sem travar
await btn(ana, 'Salvar território').click(); await ana.getByRole('heading', { name: '2 · Bairro Novo' }).waitFor(); assert.equal(await ana.locator('.quad').count(), 1);
// Tocar no primeiro canto fecha a quadra
await ana.getByRole('link', { name: 'Editar' }).click(); await btn(ana, 'Desenhar outra quadra').click(); await tapMap(ana, '#map', [[0.2, 0.75], [0.35, 0.75], [0.35, 0.9], [0.2, 0.75]]);
assert.equal(await ana.locator('.edit-quad').count(), 2); await btn(ana, 'Salvar território').click(); await ana.getByText('0 de 2 quadras feitas').first().waitFor();
await ana.goto(`${URL_}#`); await ana.getByText('Bairro Novo').waitFor(); await shot(ana, '7-lista');

// Arquivo com a borda de um território: 3 por 2 quadras, apesar da rua sem saída
await ana.goto(`${URL_}#editar`); await ana.setInputFiles('#kml input', kml(['Bairro do Arquivo', 0, 0, 300, 160]));
await ana.getByText('6 quadras sugeridas').waitFor(); assert.equal(await ana.inputValue('[name=name]'), 'Bairro do Arquivo'); await shot(ana, '11-sugestoes');
const tapAt = async (...pts) => { const el = ana.locator('#map'), b = await el.boundingBox(); for (const [x, y] of pts) { await ana.mouse.click(b.x + x, b.y + y); await ana.waitForTimeout(320); } };
const tags = async () => { const b = await ana.locator('#map').boundingBox(); return ana.locator('#map .tag').evaluateAll((els, o) => els.map((e) => { const r = e.getBoundingClientRect(); return [r.x + r.width / 2 - o.x, r.y + r.height / 2 - o.y]; }), b); };
await ana.locator('#map').scrollIntoViewIfNeeded();
let q = await tags(); await tapAt(q[5]); await ana.getByText('5 quadras sugeridas').waitFor(); await tapAt(q[5]); await ana.getByText('6 quadras sugeridas').waitFor();
await btn(ana, 'Juntar duas').click(); await tapAt(q[0], q[1]); await ana.getByText('5 quadras sugeridas').waitFor();
q = await tags(); const right = q[1]; await btn(ana, 'Dividir uma').click(); await tapAt([right[0], right[1] - 55], [right[0], right[1] + 55]); await ana.getByText('6 quadras sugeridas').waitFor(); await shot(ana, '12-ajustes');
await btn(ana, 'Usar 6 quadras').click(); await btn(ana, 'Salvar território').click(); await ana.getByText('0 de 6 quadras feitas').first().waitFor(); await shot(ana, '13-do-arquivo');
// Borda marcada com o dedo
await ana.getByRole('link', { name: 'Editar' }).click(); await btn(ana, 'Refazer a borda').click(); await tapMap(ana, '#map', [[0.1, 0.2], [0.9, 0.2], [0.9, 0.8], [0.1, 0.8]]); await btn(ana, 'Borda pronta').click(); await btn(ana, 'Sugerir').click();
await ana.getByText(/quadras? sugeridas?/).waitFor(); await btn(ana, 'Desistir').click();

// Arquivo da congregação inteira: vira vários territórios, e dá para desfazer
await ana.goto(`${URL_}#`); await ana.goto(`${URL_}#editar`); await ana.setInputFiles('#kml input', kml(['Vizinha', 9000, 0, 9100, 100], ['Congregação', -2000, -2000, 3000, 3000]));
await btn(ana, 'Congregação').click(); await btn(ana, 'Dividir em territórios').click();
await ana.getByText('3 territórios, com 30 quadras no total.').waitFor(); await shot(ana, '14-territorios');
await ana.selectOption('#size', '15'); await ana.getByText('2 territórios, com 30 quadras no total.').waitFor();
await btn(ana, 'Criar 2 territórios').click(); await btn(ana, 'Criar').click(); await ana.getByText('Pronto: 2 territórios criados.').waitFor();
let list = (await call(ana, 'state', {})).territories.filter((x) => x.name.startsWith('Vila Teste')); assert.deepEqual(list.map((x) => x.name), ['Vila Teste', 'Vila Teste, parte 2']); assert.deepEqual(list.map((x) => x.total), [15, 15]);
assert.equal((await call(ana, 'map', {})).border.length, 4);
// O mapa da tela inicial mostra todos juntos, e tocar em um abre
await ana.goto(`${URL_}#`); await ana.locator('#whole .tag').first().waitFor(); await shot(ana, '15-mapa-geral');
await ana.locator('#whole').getByTitle(`Território ${list[1].number}`).click(); await ana.getByRole('heading', { name: `${list[1].number} · ${list[1].name}` }).waitFor(); assert.match(ana.url(), new RegExp(list[1].id));
for (const x of list) await call(ana, 'remove', { id: x.id });
assert.equal((await call(ana, 'border', { points: null })).status, 200);
await ana.goto(`${URL_}#sugerir`); await ana.setInputFiles('#file input', kml(['Congregação', -2000, -2000, 3000, 3000]));
await btn(ana, 'Criar 3 territórios').click(); await btn(ana, 'Criar').click(); await ana.getByText('Pronto: 3 territórios criados.').waitFor();
await btn(ana, 'Desfazer: apagar os que acabei de criar').click(); await ana.getByText('Desfeito.').waitFor(); assert.equal((await call(ana, 'map', {})).border, null); assert.equal((await call(ana, 'state', {})).territories.length, 3);

// Grupos: áreas no mapa, divisão das quadras sem perder marcações, e cada pessoa só com o seu
const before = await call(ana, 'map', {}), file6 = (await call(ana, 'state', {})).territories.find((x) => x.name === 'Bairro do Arquivo'), all6 = await call(ana, 'territory', { id: file6.id });
await call(ana, 'mark', { block: all6.blocks[0].id, status: 2, date: new Date().toISOString().slice(0, 10), note: 'fica' });
await ana.goto(`${URL_}#grupos`); await btn(ana, 'Criar').click(); await ana.fill('dialog [name=name]', 'Norte'); await btn(ana, 'Criar grupo').click(); await ana.getByRole('heading', { name: 'Norte' }).waitFor();
await btn(ana, 'Criar').click(); await ana.fill('dialog [name=name]', 'Sul'); await ana.getByLabel('Amarelo').check(); await btn(ana, 'Criar grupo').click(); await ana.getByRole('heading', { name: 'Sul' }).waitFor();
await btn(ana, 'Marcar a área').first().click(); await tapMap(ana, '#map', [[0.2, 0.2], [0.8, 0.2], [0.8, 0.8]]); await btn(ana, 'Área pronta').click(); await ana.getByText('Área salva.').waitFor();
let [norte, sul] = (await call(ana, 'state', {})).groups; assert.equal(norte.area.length, 3); assert.equal(sul.color, '#f2c500');
const zone = (y0, y1) => [[-50, y0], [350, y0], [350, y1], [-50, y1]].map(([x, y]) => { const q = at(x, y); return [q.lat, q.lon]; });
await call(ana, 'group', { ...norte, area: zone(-50, 80) }); await call(ana, 'group', { ...sul, area: zone(80, 210) });
await ana.goto(`${URL_}#`); await ana.goto(`${URL_}#grupos`); await ana.getByLabel('Preencher o que está sem quadra').uncheck(); await btn(ana, 'Dividir as quadras').click(); await ana.locator('dialog').getByRole('button', { name: 'Dividir' }).click(); await ana.getByText('2 territórios nos grupos.').waitFor(); await ana.locator('#teams').getByRole('button', { name: 'Todos 4' }).waitFor(); await shot(ana, '16-grupos');
const after = await call(ana, 'state', {}), part = (id) => after.territories.filter((x) => x.group_id === id);
assert.equal((await call(ana, 'map', {})).blocks.length, before.blocks.length); assert.equal(after.territories.length, 4);
assert.deepEqual(after.territories.map((x) => x.number).sort(), ['1', '2', '3', '4']);
const n1 = await call(ana, 'territory', { id: part(norte.id)[0].id }), s1 = part(sul.id)[0]; assert.equal(n1.blocks.filter((x) => x.records[0]?.note === 'fica').length, 1); assert.equal(n1.blocks.length + s1.total, 6);
const who = (await call(ana, 'people', {})).people.find((x) => x.username === 'joao');
assert.equal((await call(joao, 'state', {})).territories.length, 2);
await ana.goto(`${URL_}#pessoas`); await ana.getByRole('button', { name: /João Lima/ }).click(); await ana.selectOption('dialog [name=group]', { label: 'Norte' }); await btn(ana, 'Salvar').click(); await ana.getByText('Grupo Norte').waitFor();
assert.deepEqual((await call(joao, 'state', {})).territories.map((x) => x.group_id).sort(), [norte.id, null].concat(null).sort());
assert.equal((await call(joao, 'territory', { id: s1.id })).status, 400); assert.equal((await call(joao, 'territory', { id: n1.id })).status, 200);
const s1b = (await call(ana, 'territory', { id: s1.id })).blocks[0].id; assert.equal((await call(joao, 'mark', { block: s1b, status: 2, date: '2026-01-02' })).status, 400);
assert.equal((await call(joao, 'divide', {})).status, 403); assert.equal(who.group_id, null);
await joao.goto(`${URL_}#`); await joao.reload(); await joao.locator('#teams').getByRole('button', { name: /Norte/ }).waitFor(); await joao.locator('#whole .tag').first().waitFor(); await joao.getByText('4 vezes ou mais').waitFor(); await joao.waitForTimeout(500);
// No celular, o dedo em cima do mapa rola a página; em tela cheia, move o mapa
{
  const phone = await device({ isMobile: true }); await phone.context().addCookies(await joao.context().cookies());
  await phone.goto(URL_); await phone.locator('#whole .tag').first().waitFor(); await phone.locator('#map').scrollIntoViewIfNeeded();
  const cdp = await phone.context().newCDPSession(phone), pane = () => phone.locator('#map .leaflet-map-pane').getAttribute('style'), top = () => phone.evaluate(() => scrollY);
  const swipe = async (dy) => {
    const b = await phone.locator('#map').boundingBox(), y0 = Math.min(b.y + b.height * 0.6, 700), x = b.x + b.width / 2, touch = (type, y) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints: type === 'touchEnd' ? [] : [{ x, y }] });
    await touch('touchStart', y0); for (let i = 1; i <= 10; i++) await touch('touchMove', y0 + (dy * i) / 10); await touch('touchEnd');
  };
  let at = await top(), look = await pane(); await swipe(150); await shot(phone, '22-dois-dedos'); assert.notEqual(await top(), at); assert.equal(await pane(), look);
  await btn(phone, 'Tela cheia').click(); await phone.waitForTimeout(300); at = await top(); look = await pane(); await swipe(-150); await phone.waitForTimeout(400); assert.equal(await top(), at); assert.notEqual(await pane(), look); await shot(phone, '23-tela-cheia');
  assert.deepEqual(await phone.locator('#map').boundingBox(), { x: 0, y: 0, width: 390, height: 844 });
  await btn(phone, 'Sair da tela cheia').click(); await phone.waitForTimeout(200); assert.equal(await phone.locator('.map.full').count(), 0); 
  // Desenhar com o dedo continua funcionando e não rola a tela
  await phone.locator('#map .tag').first().tap(); await phone.waitForURL(/#territorio/); await phone.getByRole('button', { name: /^.{0,4}Quadra 2/ }).tap(); await phone.getByLabel('Feita em parte').check(); await btn(phone, 'Desenhar').click();
  await phone.locator('#dmap').scrollIntoViewIfNeeded(); await phone.waitForTimeout(400);
  { const b = await phone.locator('#dmap').boundingBox(), x = b.x + b.width / 2, y = b.y + b.height * 0.3, touch = (type, dy) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints: type === 'touchEnd' ? [] : [{ x: x + dy / 2, y: y + dy }] });
    await touch('touchStart', 0); for (let i = 1; i <= 8; i++) await touch('touchMove', i * 10); await touch('touchEnd');
    await phone.locator('#dmap path[stroke="#e02020"]').waitFor(); assert.deepEqual(await phone.locator('#dmap').boundingBox(), b); await shot(phone, '24-desenho-celular'); }
  await phone.context().close();
} await shot(joao, '17-pessoa-do-grupo');
assert.equal(await joao.locator('#teams').getByRole('button', { name: /Sul/ }).count(), 0);
// Preencher: a sobra dentro das áreas vira quadra, e o que já existia continua com as marcações
await ana.goto(`${URL_}#`); await ana.goto(`${URL_}#grupos`); await btn(ana, 'Dividir as quadras').click(); await ana.locator('dialog').getByRole('button', { name: 'Dividir' }).click(); await ana.getByText(/territórios? nos grupos/).waitFor(); await ana.locator('#whole .tag').first().waitFor(); await shot(ana, '18-preenchido'); await btn(ana, 'Ver quantas vezes foi feita').click(); await ana.waitForTimeout(200); assert.ok(await ana.locator('#whole path[fill="#b878f3"]').count()); await shot(ana, '19-feito'); await btn(ana, 'Ver os grupos').click();
const full = await call(ana, 'map', {}); assert.ok(full.blocks.length > before.blocks.length); for (const x of before.blocks) assert.ok(full.blocks.some((y) => y[3] === x[3]));
assert.equal((await Promise.all((await call(ana, 'state', {})).territories.map((x) => call(ana, 'territory', { id: x.id })))).flatMap((x) => x.blocks).filter((x) => x.records[0]?.note === 'fica').length, 1);

// Outra congregação não enxerga nada; a cópia de segurança leva tudo para ela
await ana.goto(`${URL_}#ajustes`); const wait = ana.waitForEvent('download'); await btn(ana, 'Baixar cópia').click(); const file = await (await wait).path();
const bia = await device({ colorScheme: 'dark' }); await start(bia, 'Outra Congregação', 'Bia Souza'); await btn(bia, 'Criar').click();
await bia.getByText('Vamos cadastrar').waitFor(); await shot(bia, '8-escuro');
assert.deepEqual((await call(bia, 'map', {})).blocks, []);
const other = await call(ana, 'territory', { id: tid });
for (const [a, b] of [['territory', { id: tid }], ['image', { id: other.imageId }], ['mark', { block: other.blocks[0].id, status: 2, date: '2026-01-01' }], ['remove', { id: tid }], ['save', { id: tid, number: '1', kind: 'map', blocks: [] }], ['save', { number: '9', kind: 'image', imageId: other.imageId, imgW: 9, imgH: 9, blocks: [] }]]) assert.equal((await call(bia, a, b)).status, 400, a);
await bia.goto(`${URL_}#ajustes`);
await bia.setInputFiles('#import input', { name: 'c.json', mimeType: 'application/json', buffer: readFileSync(file) }); await btn(bia, 'Trazer').click();
await bia.getByText('4 de 4 trazidos.').waitFor(); await bia.goto(`${URL_}#`); await bia.getByText('Bairro Novo').waitFor();
await bia.getByText('Centro <b>x</b>').click(); await bia.getByText('João Lima').first().waitFor(); await bia.locator('.leaflet-image-layer').waitFor(); await bia.getByText('2 de 2 quadras feitas').first().waitFor(); await shot(bia, '9-copia'); assert.deepEqual((await call(bia, 'outings', {})).outings.map((x) => x.turns.length).sort(), [0, 2]);

assert.deepEqual((await call(bia, 'state', {})).groups.map((x) => x.name), ['Norte', 'Sul']); assert.equal((await call(bia, 'state', {})).territories.filter((x) => x.group_id).length, 2);

// Apagar tudo só apaga a própria congregação
await bia.goto(`${URL_}#ajustes`); await btn(bia, 'Apagar a congregação').click(); await bia.fill('[name=confirm]', 'Outra Congregação'); await btn(bia, 'Apagar tudo').click();
await bia.getByText('Começar uma congregação').waitFor();
assert.equal((await call(ana, 'state', {})).territories.length, 4);
await btn(ana, 'Baixar cópia').waitFor(); await ana.goto(`${URL_}#menu`); await btn(ana, 'Sair').click(); await btn(ana, 'Entrar').waitFor();
// Cópia de uma congregação só: depois de criada, ninguém cria outra, e a entrada não pede código
const ONE = 'http://localhost:8798/';
const caio = await device(); await start(caio, 'Congregação Única', 'Caio Reis', ONE); await btn(caio, 'Criar').click(); await caio.getByText('Vamos cadastrar').waitFor();
const eva = await device(); await eva.goto(`${ONE}#comecar`); await eva.getByRole('heading', { name: 'Congregação Única' }).waitFor();
assert.equal(await eva.getByText('Código da congregação').count() + await btn(eva, 'Não é a sua congregação?').count(), 0);
assert.equal((await call(eva, 'create', { space: 'X', name: 'Eva', username: 'eva', code: 'abcdefgh', key: 'a'.repeat(64) })).status, 403);
await shot(eva, '10-uma-so');
await caio.goto(`${ONE}#menu`); await btn(caio, 'Sair').click(); await caio.fill('[name=username]', 'caio'); await caio.fill('[name=password]', 'teste-1234'); await btn(caio, 'Entrar').click(); await caio.getByText('Vamos cadastrar').waitFor();
await caio.goto(`${ONE}#ajustes`); await btn(caio, 'Apagar a congregação').click(); await caio.fill('[name=confirm]', 'Congregação Única'); await btn(caio, 'Apagar tudo').click(); await caio.getByText('Começar uma congregação').waitFor();
assert.deepEqual(errors, []);
console.log('Tudo certo.');
await browser.close();
