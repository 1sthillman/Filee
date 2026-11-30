# Push Notification Kurulum Rehberi

## Genel Bakış

Kilitli ekran bildirimlerinin çalışması için 3 bileşen gerekli:

1. **Service Worker** (`sw.js`) - Zaten index.html ile aynı klasörde
2. **Cloudflare Worker** - `cloudflare-worker-proxy.js` güncellendi
3. **KV Storage + VAPID Keys** - Şimdi kuracağız

## Adım 1: KV Namespace Oluştur

```bash
# Terminal'de çalıştır
wrangler kv namespace create PUSH
```

Çıktı şöyle olacak:
```
[[kv_namespaces]]
binding = "PUSH"
id = "abc123..."
```

Bu satırları `wrangler.toml` dosyana ekle.

## Adım 2: VAPID Anahtarları Üret

Node.js ile VAPID anahtarları üret:

```bash
node -e "crypto.subtle.generateKey({name:'ECDSA',namedCurve:'P-256'},true,['sign']).then(async k=>{console.log('PRIV',JSON.stringify(await crypto.subtle.exportKey('jwk',k.privateKey)));console.log('PUB',Buffer.from(await crypto.subtle.exportKey('raw',k.publicKey)).toString('base64url'))})"
```

Çıktı:
```
PRIV {"kty":"EC","crv":"P-256",...}
PUB BH6tZ...
```

## Adım 3: Secrets Ekle

```bash
# VAPID_PRIV - Yukarıdaki JSON'u yapıştır
wrangler secret put VAPID_PRIV

# VAPID_PUB - Yukarıdaki base64url string'i yapıştır
wrangler secret put VAPID_PUB

# VAPID_SUB - Email adresin
wrangler secret put VAPID_SUB
# Örnek: mailto:your@email.com
```

## Adım 4: Cron Trigger Ekle

`wrangler.toml` dosyana ekle:

```toml
[triggers]
crons = ["* * * * *"]  # Her dakika çalışır
```

## Adım 5: Worker'ı Deploy Et

```bash
wrangler deploy
```

## Adım 6: GitHub'a Push

```bash
cd c:\FiLE
git add -A
git commit -m "Push notification sistemi eklendi"
git push origin main
```

## Test Etme

1. https://1sthillman.github.io/Filee/ adresini aç
2. Depo sayfasına git
3. "Bildirimleri aç" düğmesine bas
4. İzin ver
5. "Kilitli ekran testi" düğmesine bas
6. Telefonu kilitle
7. 1-2 dakika içinde bildirim gelmeli

## Sorun Giderme

### "Bildirimler tam çalışmıyor" uyarısı

Kartın içindeki "Durum ve eksikler" listesine bak:

- ❌ **Güvenli bağlantı** → https kullanmalısın
- ❌ **Ana ekrandan açılmış** → iPhone: Safari → Paylaş → Ana Ekrana Ekle
- ❌ **sw.js yüklü** → `sw.js` dosyası `index.html` ile aynı klasörde olmalı
- ❌ **Worker push kurulu** → Bu rehberdeki adımları tamamla

### Worker Hataları

```bash
# Worker loglarını kontrol et
wrangler tail
```

### KV Kontrolü

```bash
# KV içeriğini listele
wrangler kv:key list --binding=PUSH
```

## Dosya Yapısı

```
c:\FiLE\
├── docs\
│   ├── index.html          ← PWA ana dosya
│   ├── sw.js               ← Service Worker (push events)
│   ├── manifest.webmanifest
│   ├── icon-192.png
│   ├── icon-512.png
│   └── badge-72.png        ← Bildirim badge icon
├── cloudflare-worker-proxy.js  ← Worker (push module entegre)
├── wrangler.toml           ← Worker config
└── PUSH-NOTIFICATION-KURULUM.md ← Bu dosya
```

## Worker Endpoint'leri

- `GET /push/key` → VAPID public key
- `POST /push/sub` → Push subscription kaydet
- `GET /push/due?h=xxx` → Bekleyen bildirimleri al

## VAPID Keys Nasıl Çalışır?

VAPID (Voluntary Application Server Identification):
- **Private Key**: Worker'da secret olarak saklanır, JWT imzalar
- **Public Key**: PWA'ya verilir, subscription yaratır
- **Subject**: Email adresi, push service için iletişim bilgisi

## Güvenlik Notları

- VAPID_PRIV asla GitHub'a commit etme
- Secrets sadece `wrangler secret put` ile ekle
- KV data otomatik 30 gün sonra siliniyor (expirationTtl)
- Push endpoint'leri CORS korumalı

## İleri Seviye

### Custom Notification Action'ları

`sw.js` içinde zaten tanımlı:
- `done` → Görevi tamamla
- `snooze` → 10 dakika ertele

### Bildirim Önceliği

Worker'da `Urgency: high` kullanıyor - anında gelmesi için.

### Toplu Bildirim

Birden fazla görev varsa hepsi aynı anda push edilir.

## Destek

Sorun yaşarsan:
1. Browser Console'u kontrol et (F12)
2. `wrangler tail` ile Worker loglarına bak
3. Service Worker durumunu kontrol et: DevTools → Application → Service Workers
