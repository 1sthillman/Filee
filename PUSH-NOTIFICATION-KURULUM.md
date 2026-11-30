# Push Notification Kurulum Rehberi

## 1. VAPID Anahtarları Oluşturma

Terminalde şu komutu çalıştır:

```bash
node -e "crypto.subtle.generateKey({name:'ECDSA',namedCurve:'P-256'},true,['sign']).then(async k=>{console.log('VAPID_PRIV:',JSON.stringify(await crypto.subtle.exportKey('jwk',k.privateKey)));console.log('VAPID_PUB:',Buffer.from(await crypto.subtle.exportKey('raw',k.publicKey)).toString('base64url'))})"
```

Çıktıyı not et:
- `VAPID_PRIV`: JSON objesi (örn: {"crv":"P-256",...})
- `VAPID_PUB`: Base64 string (örn: BH4f...)

## 2. Cloudflare KV Namespace Oluşturma

```bash
wrangler kv namespace create PUSH
```

Çıktıdaki `id` değerini not et.

## 3. wrangler.toml Güncelleme

```toml
[[kv_namespaces]]
binding = "PUSH"
id = "YOUR_KV_ID_HERE"
preview_id = "YOUR_PREVIEW_KV_ID_HERE"

[triggers]
crons = ["* * * * *"]
```

## 4. Cloudflare Secrets Ekleme

```bash
wrangler secret put VAPID_PRIV
# Paste the VAPID_PRIV JSON

wrangler secret put VAPID_PUB
# Paste the VAPID_PUB string

wrangler secret put VAPID_SUB
# Enter: mailto:your-email@example.com
```

## 5. Worker Koduna Entegrasyon

`cloudflare-worker-proxy.js` dosyasının başına ekle:

```javascript
import {pushFetch, pushScheduled} from './cloudflare-worker-push.js';
```

`fetch()` fonksiyonunun başına ekle:

```javascript
const r = await pushFetch(request, env, cors);
if (r) return r;
```

`scheduled()` fonksiyonu ekle (yoksa):

```javascript
export default {
  async fetch(request, env) {
    // ... mevcut kod
  },
  
  async scheduled(event, env, ctx) {
    ctx.waitUntil(pushScheduled(env));
  }
}
```

## 6. Deploy

```bash
wrangler deploy
```

## 7. Test

Tarayıcı console'da:

```javascript
// VAPID public key al
const keyRes = await fetch('https://your-worker.dev/push/key');
const {key} = await keyRes.json();

// Push notification izni al
const permission = await Notification.requestPermission();
if (permission === 'granted') {
  // Service worker subscription
  const reg = await navigator.serviceWorker.ready;
  const sub = await reg.pushManager.subscribe({
    userVisibleOnly: true,
    applicationServerKey: key
  });
  
  // Worker'a kaydet
  await fetch('https://your-worker.dev/push/sub', {
    method: 'POST',
    headers: {'Content-Type': 'application/json'},
    body: JSON.stringify({
      h: 'test-user-123',
      sub: sub.toJSON(),
      tasks: [{
        id: 'task1',
        title: 'Test Görevi',
        body: 'Bu bir test bildirimi',
        due: Date.now() + 60000 // 1 dakika sonra
      }]
    })
  });
  
  console.log('Push notification kaydedildi!');
}
```

## Notlar

- Cron her dakika çalışır ve zamanı gelen bildirimleri gönderir
- KV'de maksimum 30 gün saklanır
- Worker'ın base URL'ini frontend'de ayarlaman gerekir
- Service Worker'da `cfg` mesajı ile base URL ve kullanıcı hash'i gönderilmeli
