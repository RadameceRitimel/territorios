# Territórios

App de territórios para congregações, para usar no celular ou no computador. Começa em branco: você
cadastra os territórios com a foto do cartão ou com o mapa da cidade, desenha as quadras,
cria os acessos e marca o que já foi feito.

[![Publicar no Cloudflare](https://deploy.workers.cloudflare.com/button)](https://deploy.workers.cloudflare.com/?url=https://github.com/RadameceRitimel/territorios)

## Como ter o seu

É melhor fazer pelo computador. Só precisa ser feito uma vez.

1. Crie uma conta gratuita no [GitHub](https://github.com/signup) e outra no [Cloudflare](https://dash.cloudflare.com/sign-up).
2. Clique no botão **Deploy to Cloudflare**, acima.
3. Em **Git account**, escolha a sua conta do GitHub. Se ela não aparecer, use **New GitHub connection** e autorize.
4. Deixe o resto como está e clique em **Deploy** (ou **Implantar**, se a página estiver em português). Leva cerca de um minuto.
5. Abra o endereço do app, terminado em `workers.dev`. Ele aparece em **Domains** (ou **Domínios**).
6. **Abra logo e toque em "Começar uma congregação".** Quem faz isso primeiro vira o administrador; depois ninguém mais consegue criar outra ali.

Daí em diante, tudo é feito no próprio app. Para as outras pessoas, use **Menu > Pessoas e acessos**:
o app monta o convite com o endereço, o usuário e a senha provisória.

## Como cadastrar os territórios

O jeito mais rápido é partir da borda da congregação:

1. No [Google My Maps](https://www.google.com/mymaps), abra o mapa da congregação, toque nos três pontinhos e em **Exportar para KML/KMZ**.
2. No app, toque em **Criar tudo com o arquivo do mapa** (ou **Criar com arquivo**, se já houver territórios) e escolha o arquivo.
3. O app lê as ruas do OpenStreetMap e sugere as quadras, já separadas em territórios. Escolha quantas quadras cada um deve ter e toque em **Criar**. Dá para desfazer.
4. Depois, em cada território, toque em **Editar** para tirar, juntar, dividir ou desenhar quadras.

É uma sugestão: confira antes de usar, principalmente em sítios e bairros novos, onde o mapa pode ter ruas faltando.

## Grupos

Se a congregação trabalha por grupos, abra **Menu > Grupos**:

1. Crie cada grupo, com nome e cor.
2. Toque em **Marcar a área** e contorne no mapa a parte de cada um.
3. Toque em **Dividir as quadras**. Cada território passa a ser de um grupo só, e o que ficar fora das áreas é o campo em conjunto, em verde.
4. Em **Pessoas e acessos**, diga o grupo de cada pessoa. Ela abre só os territórios do seu grupo e os do campo em conjunto.

## Registros e programação de campo

- Cada vez que uma quadra é trabalhada vira um registro, com quem fez, a data e, se foi só uma parte, o desenho no mapa. As cores mostram quantas vezes ela foi feita no ano de serviço (setembro a agosto).
- A tela inicial mostra a porcentagem feita; **Menu** tem o histórico e os territórios menos trabalhados.
- Em **Programação de campo** ficam as saídas, com horário, local e dirigente. O servo de territórios designa um território ou uma quadra para cada saída e acompanha o que já foi feito.
- No celular, um dedo rola a página e dois movem o mapa. No botão de tela cheia, um dedo basta.

Tipos de acesso, em **Menu > Pessoas e acessos**:

| Tipo | O que faz |
| --- | --- |
| Dirigente | Abre os territórios do seu grupo e os designados para as saídas, registra quadras e corrige os próprios registros. |
| Servo de territórios | Abre todos, cuida da programação de campo, entrega territórios e corrige qualquer registro. |
| Administrador | Faz tudo, inclusive mapas, grupos e acessos. |

Os dados ficam na conta do Cloudflare de quem publicou. Baixe de vez em quando a cópia de segurança em
**Menu > Congregação e cópia de segurança**.

## Para quem mexe no código

- `src/api.js`: servidor (acessos, territórios, registros, programação). Toda consulta filtra pela congregação da sessão.
- `public/app.js` e `public/app.css`: telas.
- `test/fluxo.mjs`: teste completo no navegador. O começo do arquivo diz como rodar.
- O banco (D1) é criado na publicação e as tabelas, no primeiro acesso.
- Um endereço pode atender várias congregações com a variável `VARIAS_CONGREGACOES` igual a `sim`.

Mapas: imagens Esri World Imagery, ruas e busca do OpenStreetMap, com [Leaflet](https://leafletjs.com).
