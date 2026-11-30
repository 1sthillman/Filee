# Cloudflare Worker Kurulum Talimatları

## CORS Sorunu ve Çözümü

Tarayıcı güvenlik politikaları (CORS) nedeniyle Cloudflare AI API'sine doğrudan erişim engellenmiştir.

**Çözüm:** Cloudflare Workers üzerinde basit bir proxy kurulumu gerekiyor.

## Adım 1: Cloudflare Workers'a Giriş

1. https://dash.cloudflare.com/ adresine gidin
2. Sol menüden **Workers & Pages** seçin
3. **Create Application** butonuna tıklayın
4. **Create Worker** seçin

## Adım 2: Worker Kodu

1. Worker editörü açılacak
2. Varsayılan kodu tamamen silin
3. `cloudflare-worker-proxy.js` dosyasının içeriğini yapıştırın
4. Sağ üstten **Save and Deploy** butonuna tıklayın

## Adım 2.5: Workers AI Binding (Gerekli)

Worker'ın AI modellerine erişebilmesi için binding ekleyin:

1. Worker sayfasında **Settings** > **Bindings** > **Add** > **Workers AI**
2. **Variable name**: `AI` (büyük harfle)
3. **Save** butonuna tıklayın
4. Worker'ı tekrar deploy edin (gerekirse)

**VEYA** `wrangler.toml` kullanıyorsanız:
```toml
[ai]
binding = "AI"
```

## Adım 3: STT (Speech-to-Text) Kurulumu (Opsiyonel)

Worker artık `/stt` endpoint'i ile Türkçe ses tanıma desteği sunar.

### STT Token (Opsiyonel Güvenlik)

Eğer STT endpoint'ini korumak istiyorsanız:

```bash
wrangler secret put STT_TOKEN
# Örnek: "gizli-anahtar-123"
```

Sonra uygulamanızda `/stt` isteğine `x-wt` header'ı ekleyin:
```javascript
headers: { 'x-wt': 'gizli-anahtar-123' }
```

Token ayarlamazsanız `/stt` herkese açık olur (CORS korumalı).

## Adım 4: Worker URL'ini Alın

1. Deploy edildikten sonra worker URL'iniz şu formatta olacak:
   ```
   https://manav-vision.HESABINIZ.workers.dev
   ```
2. Bu URL'i kopyalayın

**Endpoint'ler:**
- `POST /` - Görsel analiz (Llama Vision)
- `POST /stt` - Türkçe ses tanıma (Whisper)
- `POST /push/sub` - Push notification abonelik
- `GET /push/key` - VAPID public key
- `GET /push/due` - Bekleyen bildirimler

## Adım 5: Uygulamada Ayarlama
   ```
   https://manav-vision.HESABINIZ.workers.dev
   ```
2. Bu URL'i kopyalayın

## Adım 4: Uygulamada Ayarlama

1. Manav uygulamasını açın: https://1sthillman.github.io/Filee/
2. Sağ üst menüden **☰** > **Görsel analiz** > **Ayarlar**
3. **Yedek Worker adresi** bölümünü açın
4. Worker URL'inizi yapıştırın
5. **Yedek adresi kaydet** butonuna tıklayın

## Alternatif: Doğrudan Kod Güncelleme

Eğer her kullanıcının ayar yapmasını istemiyorsanız, `index (1).html` dosyasında:

**Satır 3163 civarında:**
```javascript
const DEF_URL='';
```

**Şu şekilde değiştirin:**
```javascript
const DEF_URL='https://manav-vision.HESABINIZ.workers.dev';
```

Sonra docs/index.html'e kopyalayıp GitHub'a push edin.

## Test

1. Uygulamada **Sayım** sekmesine gidin
2. **📸 Fotoğrafla kasa tahmini** butonuna tıklayın
3. Bir fotoğraf seçin veya çekin
4. Artık CORS hatası almadan çalışmalı

## Güvenlik Notu

Worker kodunda API token açık şekilde duruyor. Bu normal ve güvenlidir çünkü:
- Token sadece "Workers AI: Read" yetkisine sahip
- Worker kodunu sadece siz görebilirsiniz
- GitHub Pages'te token encode edilmiş
- Cloudflare bu kullanım için tasarlanmış

---

**Sorun mu var?** Worker deploy edilmedi mi, URL hatalı mı? Konsolu kontrol edin.


---

## Push Notification Kurulumu (Opsiyonel)

Worker artık kilitli ekran bildirimleri için hazır. Push notification'ları aktif etmek için:

1. **KV Namespace oluştur**:
   ```bash
   wrangler kv namespace create PUSH
   ```
   Çıktıyı `wrangler.toml` dosyasına ekle.

2. **VAPID anahtarları üret ve secrets olarak ekle**:
   ```bash
   # Anahtarları üret
   node -e "crypto.subtle.generateKey({name:'ECDSA',namedCurve:'P-256'},true,['sign']).then(async k=>{console.log('PRIV',JSON.stringify(await crypto.subtle.exportKey('jwk',k.privateKey)));console.log('PUB',Buffer.from(await crypto.subtle.exportKey('raw',k.publicKey)).toString('base64url'))})"
   
   # Secrets ekle
   wrangler secret put VAPID_PRIV
   wrangler secret put VAPID_PUB
   wrangler secret put VAPID_SUB  # mailto:your@email.com
   ```

3. **Cron trigger ekle** (`wrangler.toml`):
   ```toml
   [triggers]
   crons = ["* * * * *"]
   ```

4. **Deploy et**:
   ```bash
   wrangler deploy
   ```

Detaylı talimatlar için: `PUSH-NOTIFICATION-KURULUM.md`
