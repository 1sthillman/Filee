/**
 * Manav Görsel Analiz - Cloudflare Worker (Llama 3.2 Vision 11B)
 * Kurulum: Settings > Bindings > Add > Workers AI, değişken adı: AI
 * (Token koda YAZILMAZ. Binding varsa anahtar gerekmez.)
 * İsteğe bağlı: ALLOWED_ORIGINS, APP_KEY
 * Binding yoksa yedek olarak Secret: CF_API_TOKEN kullanılır.
 */
const MODEL = "@cf/meta/llama-3.2-11b-vision-instruct";
const ACCOUNT_ID = "c103591153239ebcd12f30812552c2ae";
const DEFAULT_ORIGINS = ["https://1sthillman.github.io"];
const MAX_BODY_CHARS = 4_200_000;
const MAX_JOBS = 8;
const JOB_TIMEOUT_MS = 50_000;
const TASKS = new Set(["query", "caption", "point", "detect"]);
const CAPTION_LENGTHS = new Set(["short", "normal", "long"]);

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
  const o = { task, stream: false, temperature: num(j.temperature, 0, 1, 0.2), top_p: num(j.top_p, 0.1, 1, 0.9) };
  if (task === "query") {
    const q = String(j.question || "").trim().slice(0, 2000);
    if (!q) return null;
    o.question = q;
    o.reasoning = j.reasoning === true;
    o.max_tokens = Math.round(num(j.max_tokens, 16, 3000, 512));
  } else if (task === "caption") {
    o.caption_length = CAPTION_LENGTHS.has(j.caption_length) ? j.caption_length : "normal";
    o.max_tokens = Math.round(num(j.max_tokens, 16, 1500, 400));
  } else {
    const t = String(j.target || "").trim().slice(0, 200);
    if (!t) return null;
    o.target = t;
    o.max_objects = Math.round(num(j.max_objects, 1, 500, 100));
  }
  return o;
}
function timeout(p, ms, ctl) {
  let t;
  const to = new Promise((_, rej) => { t = setTimeout(() => { try { ctl && ctl.abort(); } catch {} rej(new Error("Model yanıt vermedi (zaman aşımı)")); }, ms); });
  return Promise.race([p, to]).finally(() => clearTimeout(t));
}

async function callModel(env, input) {
  // Llama 3.2 için doğru format: image array + prompt
  const isLlama = MODEL.includes("llama");
  let payload = input;
  
  if (isLlama && input.question && input.image) {
    // Base64 görselini byte array'e çevir
    const base64Data = input.image.split(',')[1]; // "data:image/jpeg;base64," kısmını çıkar
    const binaryString = atob(base64Data);
    const bytes = new Uint8Array(binaryString.length);
    for (let i = 0; i < binaryString.length; i++) {
      bytes[i] = binaryString.charCodeAt(i);
    }
    
    // Llama 3.2 formatı: image array + prompt
    payload = {
      image: Array.from(bytes),  // Uint8Array'i normal array'e çevir
      prompt: input.question,    // "question" yerine "prompt"
      max_tokens: input.max_tokens || 512,
      temperature: input.temperature || 0.2
    };
  }
  
  // 1) Workers AI binding (önerilen, token gerekmez)
  if (env.AI && typeof env.AI.run === "function") {
    return await timeout(env.AI.run(MODEL, payload), JOB_TIMEOUT_MS);
  }
  // 2) Yedek: REST + Secret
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

// Model yanıt alanı hangi adla gelirse gelsin "answer"a topla
function normalize(r, task) {
  // Llama 3.2 string döndürüyorsa direkt kullan
  if (typeof r === "string") return { answer: r, caption: null, objects: null, points: null, finish_reason: null };
  if (!r || typeof r !== "object") return { answer: null, caption: null, objects: null, points: null, finish_reason: null };
  
  const pick = (...ks) => { for (const k of ks) if (r[k] != null && r[k] !== "") return r[k]; return null; };
  let answer = pick("answer", "response", "text", "output", "result", "description");
  
  // Nested obje ise içeriğini al
  if (answer && typeof answer === "object") {
    answer = answer.answer ?? answer.response ?? answer.text ?? answer.description ?? JSON.stringify(answer);
  }
  
  return {
    answer: answer != null ? String(answer) : null,
    caption: r.caption != null ? String(r.caption) : null,
    objects: Array.isArray(r.objects) ? r.objects.slice(0, 500) : null,
    points: Array.isArray(r.points) ? r.points.slice(0, 500) : null,
    finish_reason: r.finish_reason || null,
  };
}

async function runOne(env, image, job) {
  for (let a = 0; a < 2; a++) {
    try {
      const r = await callModel(env, { ...job, image });
      console.log("Model raw response:", JSON.stringify(r).slice(0, 500)); // DEBUG
      if (!r || (typeof r === "object" && typeof r.getReader === "function")) throw new Error("Beklenmeyen model yanıtı");
      const n = normalize(r, job.task);
      console.log("Normalized response:", JSON.stringify(n).slice(0, 300)); // DEBUG
      if (job.task === "query" && n.answer == null) {
        return { ok: false, task: job.task, error: "Boş yanıt. Ham: " + JSON.stringify(r).slice(0, 200) };
      }
      return { ok: true, task: job.task, ...n };
    } catch (e) {
      console.error("Model error:", e.message, e.status); // DEBUG
      const retry = a === 0 && (e.status === 429 || e.status >= 500);
      if (!retry) return { ok: false, task: job.task, error: String((e && e.message) || e).slice(0, 300) };
      await new Promise((r) => setTimeout(r, 600));
    }
  }
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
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

    const t0 = Date.now();
    const results = await Promise.all(jobs.map((j) => runOne(env, image, j)));
    if (results.every((r) => !r.ok)) return json({ ok: false, success: false, error: results[0].error || "Model hatası", results }, 502, cors);
    return json({ ok: true, success: true, model: MODEL, ms: Date.now() - t0, results }, 200, cors);
  },
};