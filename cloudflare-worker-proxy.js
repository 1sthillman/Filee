/**
 * Manav Görsel Analiz - Cloudflare Worker (Llama 3.2 Vision 11B, ücretsiz Workers AI)
 * Kurulum: Settings > Bindings > Add > Workers AI, değişken adı: AI
 * İsteğe bağlı: ALLOWED_ORIGINS, APP_KEY. Yedek: Secret CF_API_TOKEN.
 * v2: görsel istek başına bir kez çözülür (CPU tasarrufu), detect/caption Llama'ya uyarlandı,
 *     Meta lisans "agree" adımı otomatik, sıcaklık 0 desteklenir.
 */
const MODEL = "@cf/meta/llama-3.2-11b-vision-instruct";
const ACCOUNT_ID = "c103591153239ebcd12f30812552c2ae";
const DEFAULT_ORIGINS = ["https://1sthillman.github.io"];
const MAX_BODY_CHARS = 4_200_000;
const MAX_JOBS = 8;
const JOB_TIMEOUT_MS = 50_000;
const TASKS = new Set(["query", "caption", "point", "detect"]);

const hits = new Map();
function rateLimited(ip, limit) {
  const now = Date.now();
  const arr = (hits.get(ip) || []).filter((t) => now - t < 60_000);
  arr.push(now);
  hits.set(ip, arr);
  if (hits.size > 500) for (const [k, v] of hits) if (!v.length || now - v[v.length - 1] > 60_000) hits.delete(k);
  return arr.length > limit;
}
function origins(env) {
  const extra = String(env.ALLOWED_ORIGINS || "").split(",").map((s) => s.trim().replace(/\/+$/, "")).filter(Boolean);
  return DEFAULT_ORIGINS.concat(extra);
}
function corsFor(origin, env) {
  const list = origins(env);
  if (!origin) return {};
  if (!(list.includes("*") || list.includes(origin))) return null;
  return {
    "Access-Control-Allow-Origin": list.includes("*") ? "*" : origin,
    "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type, X-App-Key",
    "Access-Control-Max-Age": "86400",
    Vary: "Origin",
  };
}
const json = (body, status, cors) =>
  new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store", ...(cors || {}) } });
function safeEqual(a, b) {
  a = String(a || ""); b = String(b || "");
  if (a.length !== b.length) return false;
  let r = 0;
  for (let i = 0; i < a.length; i++) r |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return r === 0;
}
const num = (v, lo, hi, d) => { v = Number(v); return Number.isFinite(v) ? Math.min(hi, Math.max(lo, v)) : d; };

function cleanJob(j) {
  if (!j || typeof j !== "object") return null;
  const task = TASKS.has(j.task) ? j.task : "query";
  const o = { task, temperature: num(j.temperature, 0, 1, 0.1) };
  if (task === "query") {
    const q = String(j.question || "").trim().slice(0, 2000);
    if (!q) return null;
    o.question = q;
    o.max_tokens = Math.round(num(j.max_tokens, 8, 1500, 256));
  } else if (task === "caption") {
    o.max_tokens = Math.round(num(j.max_tokens, 16, 600, 200));
  } else {
    const t = String(j.target || "").trim().slice(0, 200);
    if (!t) return null;
    o.target = t;
  }
  return o;
}
function timeout(p, ms, ctl) {
  let t;
  const to = new Promise((_, rej) => { t = setTimeout(() => { try { ctl && ctl.abort(); } catch {} rej(new Error("Model yanıt vermedi (zaman aşımı)")); }, ms); });
  return Promise.race([p, to]).finally(() => clearTimeout(t));
}
// Görseli bir kez bayt dizisine çevir (Workers AI Llama Vision girdisi)
function toBytes(dataUrl) {
  const bin = atob(dataUrl.slice(dataUrl.indexOf(",") + 1));
  const out = new Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}
function promptOf(job) {
  if (job.task === "query") return job.question;
  if (job.task === "detect") return `Count how many separate ${job.target} are clearly visible in this image. Answer with only a whole number.`;
  if (job.task === "caption") return "Describe this image in one or two short sentences.";
  return null;
}

let agreed = false;
async function ensureAgree(env) {
  if (agreed || !(env.AI && typeof env.AI.run === "function")) return;
  try { await env.AI.run(MODEL, { prompt: "agree" }); } catch {}
  agreed = true;
}
async function callModel(env, payload) {
  if (env.AI && typeof env.AI.run === "function") return await timeout(env.AI.run(MODEL, payload), JOB_TIMEOUT_MS);
  if (!env.CF_API_TOKEN) throw new Error("AI binding veya CF_API_TOKEN tanımlı değil");
  const ctl = new AbortController();
  const res = await timeout(
    fetch(`https://api.cloudflare.com/client/v4/accounts/${ACCOUNT_ID}/ai/run/${MODEL}`, {
      method: "POST",
      headers: { Authorization: "Bearer " + env.CF_API_TOKEN, "Content-Type": "application/json" },
      body: JSON.stringify(payload),
      signal: ctl.signal,
    }), JOB_TIMEOUT_MS, ctl);
  let j = null;
  try { j = await res.json(); } catch {}
  if (!res.ok || (j && j.success === false)) {
    const m = j && j.errors && j.errors[0] && j.errors[0].message;
    const e = new Error(m ? String(m) : "Cloudflare hatası (" + res.status + ")");
    e.status = res.status;
    throw e;
  }
  return j && j.result && typeof j.result === "object" ? j.result : j;
}
function answerOf(r) {
  if (typeof r === "string") return r;
  if (!r || typeof r !== "object") return null;
  for (const k of ["response", "answer", "text", "output", "result", "description"]) {
    if (r[k] != null && r[k] !== "") return typeof r[k] === "object" ? JSON.stringify(r[k]) : String(r[k]);
  }
  return null;
}

async function runOne(env, bytes, job) {
  const prompt = promptOf(job);
  if (!prompt) return { ok: false, task: job.task, error: "Bu model '" + job.task + "' görevini desteklemiyor" };
  const payload = { image: bytes, prompt, max_tokens: job.max_tokens || (job.task === "detect" ? 16 : 200), temperature: job.temperature };
  for (let a = 0; a < 2; a++) {
    try {
      const r = await callModel(env, payload);
      if (!r || (typeof r === "object" && typeof r.getReader === "function")) throw new Error("Beklenmeyen model yanıtı");
      const ans = answerOf(r);
      if (ans == null) return { ok: false, task: job.task, error: "Boş yanıt" };
      const out = { ok: true, task: job.task, answer: ans.trim(), caption: job.task === "caption" ? ans.trim() : null, objects: null, points: null };
      if (job.task === "detect") { const m = ans.match(/\d+/); out.count = m ? parseInt(m[0], 10) : null; }
      return out;
    } catch (e) {
      const msg = String((e && e.message) || e);
      if (a === 0 && /agree/i.test(msg)) { agreed = false; await ensureAgree(env); continue; }
      const retry = a === 0 && (e.status === 429 || e.status >= 500);
      if (!retry) return { ok: false, task: job.task, error: msg.slice(0, 300) };
      await new Promise((r) => setTimeout(r, 600));
    }
  }
}

export default {
  async fetch(request, env) {
    const origin = request.headers.get("Origin") || "";
    const cors = corsFor(origin, env);
    if (request.method === "OPTIONS") return cors ? new Response(null, { status: 204, headers: cors }) : new Response(null, { status: 403 });
    if (cors === null) return json({ ok: false, error: "Bu siteye izin verilmemiş (ALLOWED_ORIGINS)" }, 403, {});
    if (request.method === "GET") {
      return json({ ok: true, model: MODEL, mode: env.AI ? "binding" : env.CF_API_TOKEN ? "token" : "YAPILANDIRILMAMIŞ", keyRequired: !!env.APP_KEY }, 200, cors);
    }
    if (request.method !== "POST") return json({ ok: false, error: "Yöntem desteklenmiyor" }, 405, cors);
    if (env.APP_KEY && !safeEqual(request.headers.get("X-App-Key"), env.APP_KEY)) return json({ ok: false, error: "Erişim anahtarı hatalı veya eksik" }, 401, cors);
    if (rateLimited(request.headers.get("CF-Connecting-IP") || "x", Number(env.RATE_PER_MIN) || 40)) return json({ ok: false, error: "Çok fazla istek. Bir dakika sonra deneyin" }, 429, cors);

    let raw;
    try { raw = await request.text(); } catch { return json({ ok: false, error: "İstek okunamadı" }, 400, cors); }
    if (raw.length > MAX_BODY_CHARS) return json({ ok: false, error: "Görsel çok büyük" }, 413, cors);
    let body;
    try { body = JSON.parse(raw); } catch { return json({ ok: false, error: "Geçersiz JSON" }, 400, cors); }

    const image = body && body.image;
    if (typeof image !== "string" || !/^data:image\/(jpeg|png|webp);base64,/.test(image.slice(0, 40)) || image.length < 100) {
      return json({ ok: false, error: "Geçerli bir görsel (JPEG, PNG, WebP) gerekli" }, 400, cors);
    }
    const jobs = (Array.isArray(body.jobs) ? body.jobs : []).slice(0, MAX_JOBS).map(cleanJob).filter(Boolean);
    if (!jobs.length) return json({ ok: false, error: "Geçerli iş yok" }, 400, cors);

    let bytes;
    try { bytes = toBytes(image); } catch { return json({ ok: false, error: "Görsel çözülemedi" }, 400, cors); }
    const t0 = Date.now();
    const results = await Promise.all(jobs.map((j) => runOne(env, bytes, j)));
    if (results.every((r) => !r.ok)) return json({ ok: false, success: false, error: results[0].error || "Model hatası", results }, 502, cors);
    return json({ ok: true, success: true, model: MODEL, ms: Date.now() - t0, results }, 200, cors);
  },
};