/* Hisab Khata: Cloudflare Worker.
   - POST /api/data  -> saves / loads the shop's data in KV (one record)
   - everything else -> your normal site files (static assets in ./public)
   Only the Android app can use /api/data: it must send the header X-App-Key
   that matches the APP_KEY set at deploy time. */
const MAX_BYTES = 2000000;
const H = { "Content-Type": "application/json", "Cache-Control": "no-store" };
const out = (o, s = 200) => new Response(JSON.stringify(o), { status: s, headers: H });

function same(a, b) {
  if (typeof a !== "string" || typeof b !== "string" || a.length !== b.length) return false;
  let d = 0;
  for (let i = 0; i < a.length; i++) d |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return d === 0;
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (url.pathname === "/api/data") {
      if (request.method !== "POST") return out({ error: "method" }, 405);
      if (!env.DATA) return out({ error: "KV binding DATA is missing" }, 500);
      if (!env.APP_KEY || !same(request.headers.get("X-App-Key") || "", String(env.APP_KEY))) return out({ error: "unauthorized" }, 401);
      const text = await request.text();
      if (text.length > MAX_BYTES) return out({ error: "too large" }, 413);
      let b;
      try { b = JSON.parse(text); } catch (e) { return out({ error: "bad json" }, 400); }
      const key = "hisab";

      if (b.op === "get") {
        const v = await env.DATA.get(key);
        if (v === null) return out({ error: "none" }, 404);
        return new Response(v, { headers: H });
      }
      if (b.op === "put") {
        const p = b.payload;
        if (typeof b.ts !== "number" || !isFinite(b.ts) || !p || !Array.isArray(p.tx) || !Array.isArray(p.baki)) return out({ error: "bad body" }, 400);
        const curText = await env.DATA.get(key);
        if (curText !== null) {
          let cur = null;
          try { cur = JSON.parse(curText); } catch (e) {}
          if (cur && typeof cur.ts === "number" && cur.ts > b.ts) return out({ error: "stale", ts: cur.ts }, 409);
          /* one safety copy per day, kept 30 days */
          const day = new Date().toISOString().slice(0, 10);
          const bk = "b:" + day;
          if ((await env.DATA.get(bk)) === null) await env.DATA.put(bk, curText, { expirationTtl: 2592000 });
        }
        await env.DATA.put(key, JSON.stringify({ ts: b.ts, payload: p }));
        return out({ ok: true, ts: b.ts });
      }
      return out({ error: "op" }, 400);
    }
    if (env.ASSETS) return env.ASSETS.fetch(request);
    return new Response("Not found", { status: 404 });
  }
};
