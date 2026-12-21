/* Hisab Khata: Cloudflare Worker.
   - POST /api/data  -> login + saves / loads one account's data in KV (account = email + password)
   - everything else -> your normal site files (static assets in ./public)
   The website and the Android app both use /api/data. After login the client keeps a token, not the password.
   The APP_KEY secret is only used on the server (mixed into hashes and tokens). Do not change it,
   or existing passwords stop working.
   KV keys:  p:<email> = password hash   u:<email> = data   b:<day>:<email> = daily safety copy
             f:<email> = wrong tries (15 min)   d:<day>:<email> = wrong tries (that day) */
const MAX_BYTES = 2000000;
const MAX_FAILS = 8;          /* wrong passwords allowed ... */
const LOCK_SECONDS = 900;     /* ... within 15 minutes */
const MAX_DAY_FAILS = 30;     /* ... and per day */
const NEW_MIN = 6;            /* new passwords; old 4 digit PINs still log in */
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const H = { "Content-Type": "application/json", "Cache-Control": "no-store" };
const out = (o, s = 200) => new Response(JSON.stringify(o), { status: s, headers: H });

function same(a, b) {
  if (typeof a !== "string" || typeof b !== "string" || a.length !== b.length) return false;
  let d = 0;
  for (let i = 0; i < a.length; i++) d |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return d === 0;
}
async function hash(email, pin, pepper) {
  const buf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(email + ":" + pin + ":" + pepper));
  return [...new Uint8Array(buf)].map((x) => x.toString(16).padStart(2, "0")).join("");
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (url.pathname === "/api/data") {
      if (request.method !== "POST") return out({ error: "method" }, 405);
      if (!env.DATA) return out({ error: "KV binding DATA is missing" }, 500);
      if (!env.APP_KEY) return out({ error: "APP_KEY secret is missing" }, 503);
      const pepper = String(env.APP_KEY);
      const tokenFor = (email, stored) => hash("token:" + email, stored, pepper);
      const text = await request.text();
      if (text.length > MAX_BYTES) return out({ error: "too large" }, 413);
      let b;
      try { b = JSON.parse(text); } catch (e) { return out({ error: "bad json" }, 400); }
      const email = String((b && b.email) || "").trim().toLowerCase();
      if (!EMAIL.test(email) || email.length > 200) return out({ error: "bad email" }, 400);
      const pin = String((b && b.pin) || "");
      const token = String((b && b.token) || "");
      let stored = await env.DATA.get("p:" + email);

      if (token && b.op !== "login" && b.op !== "passwd") {
        /* already logged in: the token stops working when the password changes */
        if (stored === null || !same(token, await tokenFor(email, stored))) return out({ error: "session" }, 403);
      } else {
        if (pin.length < 4 || pin.length > 64) return out({ error: "bad password" }, 400);
        /* too many wrong tries lock password login for a while */
        const fk = "f:" + email, dk = "d:" + new Date().toISOString().slice(0, 10) + ":" + email;
        const fails = parseInt((await env.DATA.get(fk)) || "0", 10) || 0;
        const dayFails = parseInt((await env.DATA.get(dk)) || "0", 10) || 0;
        if (fails >= MAX_FAILS || dayFails >= MAX_DAY_FAILS) return out({ error: "locked" }, 429);
        if (stored === null) {
          if (b.op === "login" && b.create === true) {          /* start a new account */
            if (pin.length < NEW_MIN) return out({ error: "short" }, 400);
            stored = await hash(email, pin, pepper);
            await env.DATA.put("p:" + email, stored);
            return out({ ok: true, created: true, token: await tokenFor(email, stored) });
          }
          return out({ error: "none" }, 404);
        }
        if (!same(stored, await hash(email, pin, pepper))) {
          await env.DATA.put(fk, String(fails + 1), { expirationTtl: LOCK_SECONDS });
          await env.DATA.put(dk, String(dayFails + 1), { expirationTtl: 86400 });
          return out({ error: "pin" }, 403);
        }
        if (fails) await env.DATA.delete(fk);
      }

      if (b.op === "login") return out({ ok: true, token: await tokenFor(email, stored) });
      if (b.op === "passwd") {
        const next = String(b.newpin || "");
        if (next.length < NEW_MIN || next.length > 64) return out({ error: "short" }, 400);
        const h = await hash(email, next, pepper);
        await env.DATA.put("p:" + email, h);
        return out({ ok: true, token: await tokenFor(email, h) });
      }
      const key = "u:" + email;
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
          const bk = "b:" + day + ":" + email;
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
