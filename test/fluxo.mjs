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
  return page;
}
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
await ana.getByRole('link', { name: 'Cadastrar território' }).click();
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
await ana.locator('.quad').nth(1).click(); await ana.getByLabel('Feita', { exact: true }).check(); await btn(ana, 'Salvar').click();
await ana.getByText('1 de 2 quadras feitas, 1 em parte.').first().waitFor();
await ana.locator('.quad').first().click();
assert.equal(await ana.inputValue('[name=note]'), 'Falta a rua de baixo');
assert.ok(await btn(ana, 'Desfazer').isEnabled());
await ana.waitForTimeout(300); assert.ok(await ana.locator('#dmap path[stroke="#e02020"]').count());
await btn(ana, 'Cancelar').click();
await shot(ana, '5-territorio');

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
for (const a of ['remove', 'clear', 'assign', 'people', 'delete-space']) assert.equal((await call(joao, a, { id: tid })).status, 403, a);

// Entrega e devolução
await ana.goto(`${URL_}#territorio-${tid}`);
await btn(ana, 'Entregar para alguém').click(); await ana.fill('[name=person]', 'João Lima'); await btn(ana, 'Entregar').click();
await ana.getByText('Entregue.').waitFor(); await ana.goto(`${URL_}#`); await ana.getByText('Com João Lima desde').waitFor();
await ana.locator('.terr').click(); await btn(ana, 'Registrar devolução').click(); await ana.getByLabel('Limpar as marcações').check(); await btn(ana, 'Registrar').click();
await ana.getByText('1 de 2', { exact: true }).waitFor(); await ana.getByText('0 de 2 quadras feitas.').first().waitFor();

// Território por satélite
await ana.goto(`${URL_}#editar`); await ana.fill('[name=name]', 'Bairro Novo'); await btn(ana, 'Usar mapa de satélite').click();
await ana.fill('#place', 'Minha cidade'); await btn(ana, 'Procurar').click(); await ana.waitForTimeout(500);
await btn(ana, 'Desenhar quadra').click(); await tapMap(ana, '#map', [[0.3, 0.3], [0.7, 0.35], [0.6, 0.7]]);
// Salvar com a quadra ainda aberta guarda a quadra, sem travar
await btn(ana, 'Salvar território').click(); await ana.getByRole('heading', { name: '2 · Bairro Novo' }).waitFor(); assert.equal(await ana.locator('.quad').count(), 1);
// Tocar no primeiro canto fecha a quadra
await ana.getByRole('link', { name: 'Editar' }).click(); await btn(ana, 'Desenhar outra quadra').click(); await tapMap(ana, '#map', [[0.2, 0.75], [0.35, 0.75], [0.35, 0.9], [0.2, 0.75]]);
assert.equal(await ana.locator('.edit-quad').count(), 2); await btn(ana, 'Salvar território').click(); await ana.getByText('0 de 2 quadras feitas').first().waitFor();
await ana.goto(`${URL_}#`); await ana.getByText('Bairro Novo').waitFor(); await shot(ana, '7-lista');

// Outra congregação não enxerga nada; a cópia de segurança leva tudo para ela
await ana.goto(`${URL_}#ajustes`); const wait = ana.waitForEvent('download'); await btn(ana, 'Baixar cópia').click(); const file = await (await wait).path();
const bia = await device({ colorScheme: 'dark' }); await start(bia, 'Outra Congregação', 'Bia Souza'); await btn(bia, 'Criar').click();
await bia.getByText('Vamos cadastrar').waitFor(); await shot(bia, '8-escuro');
const other = await call(ana, 'territory', { id: tid });
for (const [a, b] of [['territory', { id: tid }], ['image', { id: other.imageId }], ['mark', { id: other.blocks[0].id, status: 2, date: '2026-01-01' }], ['remove', { id: tid }], ['save', { id: tid, number: '1', kind: 'map', blocks: [] }], ['save', { number: '9', kind: 'image', imageId: other.imageId, imgW: 9, imgH: 9, blocks: [] }]]) assert.equal((await call(bia, a, b)).status, 400, a);
await bia.goto(`${URL_}#ajustes`);
await bia.setInputFiles('#import input', { name: 'c.json', mimeType: 'application/json', buffer: readFileSync(file) }); await btn(bia, 'Trazer').click();
await bia.getByText('2 de 2 trazidos.').waitFor(); await bia.goto(`${URL_}#`); await bia.getByText('Bairro Novo').waitFor();
await bia.getByText('Centro <b>x</b>').click(); await bia.getByText('João Lima').waitFor(); await bia.locator('.leaflet-image-layer').waitFor(); await shot(bia, '9-copia');

// Apagar tudo só apaga a própria congregação
await bia.goto(`${URL_}#ajustes`); await btn(bia, 'Apagar a congregação').click(); await bia.fill('[name=confirm]', 'Outra Congregação'); await btn(bia, 'Apagar tudo').click();
await bia.getByText('Começar uma congregação').waitFor();
assert.equal((await call(ana, 'state', {})).territories.length, 2);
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
