import { getStore } from "@netlify/blobs";

const PIN = "4321";
// Nube compartida: Status Planta y Cavidades Inyección guardan sus datos en almacenes separados.
const CORS = { "access-control-allow-origin": "*", "access-control-allow-methods": "GET,POST,PUT,DELETE,OPTIONS", "access-control-allow-headers": "content-type,x-pin", "access-control-max-age": "86400" };
const json = (data, status = 200) =>
  new Response(JSON.stringify(data), { status, headers: { "content-type": "application/json", "cache-control": "no-store", ...CORS } });
const okId = s => typeof s === "string" && /^[a-zA-Z0-9_-]{3,40}$/.test(s);

export default async (req) => {
  const url = new URL(req.url);
  const parts = url.pathname.replace(/^\/api\/?/, "").split("/").filter(Boolean);
  const pinOk = req.headers.get("x-pin") === PIN;
  if (req.method === "OPTIONS") return new Response(null, { status: 204, headers: CORS });
  const [r, a, b] = parts;
  const store = getStore({ name: r === "iny" ? "cavidades-inyeccion" : "status-planta", consistency: "strong" });
  try {
    if (r === "pin") return json({ ok: pinOk }, pinOk ? 200 : 401);

    if (r === "iny") {
      const sub = a;
      if (sub === "config") {
        if (req.method === "GET") return json(await store.get("iny/config", { type: "json" }));
        if (req.method === "PUT") {
          if (!pinOk) return json({ error: "pin" }, 401);
          const body = await req.json();
          if (!body || !Array.isArray(body.maq) || typeof body.cat !== "object") return json({ error: "datos" }, 400);
          await store.setJSON("iny/config", { ...body, ver: Date.now() });
          return json({ ok: true });
        }
      }
      if (sub === "eventos" && b && req.method === "DELETE") {
        if (!pinOk) return json({ error: "pin" }, 401);
        const ts = Number(url.searchParams.get("ts"));
        if (!okId(b) || !Number.isFinite(ts)) return json({ error: "datos" }, 400);
        const key = "iny/dia/" + new Date(ts - 5 * 3600e3).toISOString().slice(0, 10);
        for (let i = 0; i < 6; i++) {
          const cur = await store.getWithMetadata(key, { type: "json" });
          if (!cur || !Array.isArray(cur.data)) return json({ ok: true });
          const arr = cur.data.filter(x => x.id !== b);
          if (arr.length === cur.data.length) return json({ ok: true });
          const res = await store.setJSON(key, arr, { onlyIfMatch: cur.etag });
          if (!res || res.modified !== false) return json({ ok: true });
          await new Promise(r => setTimeout(r, 150 + Math.random() * 300));
        }
        return json({ error: "ocupado" }, 503);
      }
      if (sub === "eventos" && req.method === "POST") {
        const e = await req.json();
        if (!e || !okId(e.id) || !okId(e.maq) || !Number.isFinite(e.ts)) return json({ error: "datos" }, 400);
        const dia = new Date(e.ts - 5 * 3600e3).toISOString().slice(0, 10);
        const key = "iny/dia/" + dia;
        for (let i = 0; i < 6; i++) {
          const cur = await store.getWithMetadata(key, { type: "json" });
          const arr = cur && Array.isArray(cur.data) ? cur.data : [];
          if (arr.some(x => x.id === e.id)) return json({ ok: true });
          arr.push(e);
          const res = cur ? await store.setJSON(key, arr, { onlyIfMatch: cur.etag }) : await store.setJSON(key, arr, { onlyIfNew: true });
          if (!res || res.modified !== false) return json({ ok: true });
          await new Promise(r => setTimeout(r, 150 + Math.random() * 300));
        }
        return json({ error: "ocupado" }, 503);
      }
      if (sub === "eventos" && req.method === "GET") {
        const desde = url.searchParams.get("desde") || "2000-01-01";
        const { blobs } = await store.list({ prefix: "iny/dia/" });
        const hasta = url.searchParams.get("hasta") || "9999-12-31";
        const keys = blobs.map(b => b.key).filter(k => k.slice(8) >= desde && k.slice(8) <= hasta).sort();
        const out = [];
        for (const k of keys) { const v = await store.get(k, { type: "json" }); if (Array.isArray(v)) out.push(...v); }
        return json(out);
      }
      return json({ error: "ruta" }, 404);
    }
    if (r === "config") {
      if (req.method === "GET") return json(await store.get("config", { type: "json" }));
      if (req.method === "PUT") {
        if (!pinOk) return json({ error: "pin" }, 401);
        const body = await req.json();
        if (!body || !Array.isArray(body.maq) || typeof body.cat !== "object") return json({ error: "datos" }, 400);
        body.ver = Date.now();
        await store.setJSON("config", body);
        return json({ ok: true, ver: body.ver });
      }
    }

    if (r === "compacto" && req.method === "GET") {
      const { blobs } = await store.list({ prefix: "rec/" });
      const metas = [];
      for (const bl of blobs) { const m = await store.getMetadata(bl.key); if (m) metas.push({ key: bl.key, inicio: m.metadata.inicio || 0 }); }
      metas.sort((x, y) => y.inicio - x.inicio);
      const out = [];
      for (const it of metas.slice(0, 120)) {
        const v = await store.get(it.key, { type: "json" }); if (!v) continue;
        const reg = {};
        for (const [k, x] of Object.entries(v.reg || {})) if (x && (x.est || x.vr != null || x.obs)) reg[k] = { est: x.est, mot: x.mot, vs: x.vs, vr: x.vr, cs: x.cs, cr: x.cr, op: x.op, obs: x.obs, prod: x.prod, t: x.t, foto: x.foto };
        out.push({ id: v.id, inicio: v.inicio, turno: v.turno, resp: v.resp || "", reg });
      }
      return json(out);
    }
    if (r === "recorridos" && !a && req.method === "GET") {
      const { blobs } = await store.list({ prefix: "rec/" });
      const out = [];
      for (const bl of blobs) {
        const m = await store.getMetadata(bl.key);
        if (m) out.push({ id: bl.key.slice(4), ...m.metadata });
      }
      out.sort((x, y) => (y.inicio || 0) - (x.inicio || 0));
      return json(out.slice(0, 200));
    }
    if (r === "recorridos" && okId(a)) {
      const key = "rec/" + a;
      if (req.method === "GET") { const v = await store.get(key, { type: "json" }); return v ? json(v) : json({ error: "no" }, 404); }
      if (req.method === "PUT") {
        const body = await req.json();
        if (!body || typeof body.reg !== "object") return json({ error: "datos" }, 400);
        const s = body.resumen || {};
        const meta = { inicio: Number(body.inicio) || Date.now(), turno: String(body.turno || "").slice(0, 20), resp: String(body.resp || "").slice(0, 60),
          ok: s.ok | 0, st: s.st | 0, mt: s.mt | 0, na: s.na | 0, tal: s.tal | 0, act: Date.now() };
        await store.setJSON(key, body, { metadata: meta });
        return json({ ok: true });
      }
      if (req.method === "DELETE") {
        if (!pinOk) return json({ error: "pin" }, 401);
        await store.delete(key);
        const { blobs } = await store.list({ prefix: "foto/" + a + "/" });
        for (const f of blobs) await store.delete(f.key);
        return json({ ok: true });
      }
    }

    if (r === "foto" && okId(a) && okId(b)) {
      const key = `foto/${a}/${b}`;
      if (req.method === "GET") { const v = await store.get(key); return v ? new Response(v, { headers: { "content-type": "text/plain", "cache-control": "no-store", ...CORS } }) : json({ error: "no" }, 404); }
      if (req.method === "PUT") {
        const t = await req.text();
        if (!t.startsWith("data:image/") || t.length > 3_000_000) return json({ error: "foto" }, 400);
        await store.set(key, t);
        return json({ ok: true });
      }
      if (req.method === "DELETE") { await store.delete(key); return json({ ok: true }); }
    }
    return json({ error: "ruta" }, 404);
  } catch (e) {
    console.error(e);
    return json({ error: "servidor", detalle: String(e && e.message || e) }, 500);
  }
};

export const config = { path: "/api/*" };
