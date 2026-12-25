# Territórios

App de territórios para congregações, para usar no celular ou no computador. Começa em branco: você
cadastra os territórios com a foto do cartão ou com o mapa de satélite, desenha as quadras,
cria os acessos e marca o que já foi feito.

[![Publicar no Cloudflare](https://deploy.workers.cloudflare.com/button)](https://deploy.workers.cloudflare.com/?url=https://github.com/RadameceRitimel/territorios)

## Como ter o seu

É melhor fazer pelo computador. Só precisa ser feito uma vez.

1. Crie uma conta gratuita no [GitHub](https://github.com/signup) e outra no [Cloudflare](https://dash.cloudflare.com/sign-up).
2. Clique no botão **Deploy to Cloudflare**, acima.
3. Entre no Cloudflare e ligue a sua conta do GitHub quando ele pedir.
4. Deixe tudo como está e confirme a publicação. Espere terminar.
5. Abra o endereço que aparece, terminado em `workers.dev`.
6. **Abra logo e toque em "Começar uma congregação".** Quem faz isso primeiro vira o administrador; depois ninguém mais consegue criar outra ali.

Daí em diante, tudo é feito no próprio app. Para as outras pessoas, use **Menu > Pessoas e acessos**:
o app monta o convite com o endereço, o usuário e a senha provisória.

Os dados ficam na conta do Cloudflare de quem publicou. Baixe de vez em quando a cópia de segurança em
**Menu > Congregação e cópia de segurança**.

## Para quem mexe no código

- `src/api.js`: servidor (acessos, territórios, marcações). Toda consulta filtra pela congregação da sessão.
- `public/app.js` e `public/app.css`: telas.
- `test/fluxo.mjs`: teste completo no navegador. O começo do arquivo diz como rodar.
- O banco (D1) é criado na publicação e as tabelas, no primeiro acesso.
- Um endereço pode atender várias congregações com a variável `VARIAS_CONGREGACOES` igual a `sim`.

Mapas: imagens Esri World Imagery, ruas e busca do OpenStreetMap, com [Leaflet](https://leafletjs.com).
