// worker.js অপরিবর্তিত থাকে। এই ফাইল তাকে ঘিরে শুধু backup/restore যোগ করে।
import app from "./worker.js";

const enc = new TextEncoder();
const day = () => new Date(Date.now() + 6 * 3600e3).toISOString().slice(0, 10); // বাংলাদেশ তারিখ

const toB64 = (u) => { let s = ""; for (let i = 0; i < u.length; i += 8192) s += String.fromCharCode(...u.subarray(i, i + 8192)); return btoa(s); };
const fromB64 = (s) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));

async function readAll(kv) {
  const out = [];
  let cursor;
  do {
    const page = await kv.list({ cursor });
    for (const k of page.keys) {
      const buf = await kv.get(k.name, "arrayBuffer");
      if (buf === null) continue;
      const rec = { name: k.name };
      try { rec.t = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(buf); }
      catch { rec.b = toB64(new Uint8Array(buf)); }
      if (k.expiration) rec.expiration = k.expiration;
      if (k.metadata) rec.metadata = k.metadata;
      out.push(rec);
    }
    cursor = page.list_complete ? undefined : page.cursor;
  } while (cursor);
  return out;
}

// পরপর দুবার একই ফল না এলে backup নেওয়া হয় না
async function snapshot(kv) {
  let a = await readAll(kv);
  for (let i = 0; i < 3; i++) {
    const b = await readAll(kv);
    if (JSON.stringify(a) === JSON.stringify(b)) return b;
    a = b;
  }
  throw new Error("Backup চলার সময় ডেটা বদলাচ্ছিল");
}

async function drive(env, body) {
  const r = await fetch(env.GAS_URL, { method: "POST", body: JSON.stringify({ key: env.BACKUP_KEY, ...body }) });
  const d = await r.json();
  if (!d.ok) throw new Error(d.error || "Drive error");
  return d;
}

async function backup(env, name) {
  const keys = await snapshot(env.DATA);
  if (!keys.length) throw new Error("KV খালি, backup নেওয়া হয়নি");
  const data = JSON.stringify({ app: "hisab-khata-kv", v: 1, at: new Date().toISOString(), count: keys.length, keys });
  const hash = await crypto.subtle.digest("SHA-256", enc.encode(data));
  const sha = [...new Uint8Array(hash)].map((x) => x.toString(16).padStart(2, "0")).join("");
  return drive(env, { name, data, sha });
}

async function daily(env) {
  try { await backup(env, `backup-${day()}.json`); }
  catch (e) {
    console.error("backup failed", e.message);
    await drive(env, { error: String(e.message) });
  }
}

async function restore(req, env) {
  const { file, only, confirm } = await req.json();
  if (!file || file.app !== "hisab-khata-kv" || !Array.isArray(file.keys) || file.keys.length !== file.count)
    return Response.json({ error: "Backup ফাইলটি সঠিক নয়" }, { status: 400 });

  const changed = [];
  for (const k of file.keys) {
    const want = k.t !== undefined ? enc.encode(k.t) : fromB64(k.b);
    const now = await env.DATA.get(k.name, "arrayBuffer");
    if (now === null || toB64(new Uint8Array(now)) !== toB64(want)) changed.push({ ...k, want, missing: now === null });
  }
  const picked = changed.filter((k) => (only || []).includes(k.name));

  // ফোন যেন restore করা ডেটাকে নতুন ধরে, তাই ts আপডেট
  let bumped = 0;
  for (const k of picked) {
    try {
      const o = JSON.parse(k.t);
      if (typeof o.ts === "number" && o.payload) { o.ts = Date.now(); k.want = enc.encode(JSON.stringify(o)); bumped++; }
    } catch {}
  }

  if (confirm !== "YES")
    return Response.json({ preview: true, different: changed.map((k) => k.name + (k.missing ? " (এখন নেই)" : "")), selected: picked.length, timestampWillUpdate: bumped });
  if (!picked.length) return Response.json({ error: "কোনো key বাছা হয়নি" }, { status: 400 });

  // আগে বর্তমান ডেটার backup। এটা ব্যর্থ হলে কিছুই লেখা হবে না।
  const pre = await backup(env, `pre-restore-${new Date().toISOString().replace(/[:.]/g, "-")}.json`);
  for (const k of picked) {
    const opt = {};
    if (k.expiration) {
      if (k.expiration < Date.now() / 1000 + 120) opt.expirationTtl = 30 * 86400;
      else opt.expiration = k.expiration;
    }
    if (k.metadata) opt.metadata = k.metadata;
    await env.DATA.put(k.name, k.want, opt);
  }
  return Response.json({ restored: picked.map((k) => k.name), safetyBackup: pre.name });
}

const PAGE = `<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<body style="font:16px sans-serif;max-width:520px;margin:auto;padding:16px">
<h3>Backup ও Restore</h3>
<p>RESTORE_KEY<br><input id="k" type="password" style="width:100%"></p>
<p><button onclick="go('backup')">এখনই Backup</button></p><hr>
<p>Backup ফাইল<br><input id="f" type="file" accept=".json"></p>
<p>যে key ফেরাবেন (কমা দিয়ে)<br><input id="o" style="width:100%"></p>
<p><button onclick="go('restore')">Preview</button> <button onclick="go('restore','YES')">Restore</button></p>
<pre id="r" style="white-space:pre-wrap"></pre>
<script>
const $=(i)=>document.getElementById(i);
async function go(what,c){
  try{
    let body;
    if(what==='restore'){
      if(c&&!confirm('নিশ্চিত? বাছাই করা ডেটা বদলে যাবে।'))return;
      body=JSON.stringify({file:JSON.parse(await $('f').files[0].text()),only:$('o').value.split(',').map(s=>s.trim()).filter(Boolean),confirm:c});
    }
    $('r').textContent='অপেক্ষা করুন...';
    const x=await fetch('/admin/'+what,{method:'POST',headers:{'x-key':$('k').value},body});
    $('r').textContent=x.status+' '+await x.text();
  }catch(e){$('r').textContent=e.message}
}
</script>`;

export default {
  ...app,
  async fetch(req, env, ctx) {
    const path = new URL(req.url).pathname;
    if (!path.startsWith("/admin/")) return app.fetch(req, env, ctx);
    if (req.method === "GET" && path === "/admin/restore")
      return new Response(PAGE, { headers: { "content-type": "text/html;charset=utf-8" } });
    if (req.method !== "POST" || !env.RESTORE_KEY || env.RESTORE_KEY.length < 30 || req.headers.get("x-key") !== env.RESTORE_KEY)
      return new Response("Forbidden", { status: 403 });
    try {
      if (path === "/admin/backup") return Response.json(await backup(env, `backup-${day()}.json`));
      if (path === "/admin/restore") return await restore(req, env);
      return new Response("Not found", { status: 404 });
    } catch (e) {
      return Response.json({ error: e.message }, { status: 500 });
    }
  },
  async scheduled(event, env, ctx) {
    if (app.scheduled) await app.scheduled(event, env, ctx);
    await daily(env);
  },
};
