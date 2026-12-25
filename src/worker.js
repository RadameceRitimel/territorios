import { handle, Fail } from './api.js';

export default {
  async fetch(request, env) {
    if (!new URL(request.url).pathname.startsWith('/api/')) return env.ASSETS.fetch(request);
    const headers = { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' };
    try {
      const { cookie, ...data } = await handle(request, env);
      if (cookie) headers['set-cookie'] = cookie;
      return new Response(JSON.stringify(data), { headers });
    } catch (error) {
      if (!(error instanceof Fail)) console.error(error);
      const known = error instanceof Fail;
      return new Response(JSON.stringify({ error: known ? error.message : 'Algo deu errado. Tente de novo.' }), { status: known ? error.status : 500, headers });
    }
  },
};
