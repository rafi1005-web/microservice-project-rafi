# Kode Modul "Resilience Pattern di API Gateway"

Isi:

| Folder | Isi |
|---|---|
| `gateway/` | Semua berkas gateway dari Lampiran A, `tools/chaos.js` dan `tools/stubs.js` (Lampiran B), uji otomatis `test/` (Bab 7), `package.json`, `.env.example` |
| `ecommerce-ui/src/` | Perubahan React: `api/aggregate.js` dan `pages/ProductListPage.jsx` (Bab 6, Lampiran B) |
| `opsional-auth/` | `auth.js` dan `users.js` versi minimal. HANYA dipakai kalau kamu belum punya dari panduan JWT. Kalau sudah punya, jangan ditimpa. |
| `bab8-opsional/` | Contoh Flask dan Laravel (Bab 8), tidak wajib untuk laporan |

## Pasang di proyekmu (yang sudah punya gateway JWT)

1. Salin ke folder gateway-mu: `config.js failures.js resilience.js upstream.js proxy.js catalog.js policy.js index.js` dan folder `tools/` serta `test/`.
   `auth.js` dan `users.js` milikmu tetap dipakai (harus meng-export `login`, `authenticate`, `rejectUnauthenticated`).
   `policy.js` di sini sudah memuat aturan `/catalog` dan `/health/circuits`; kalau aturan akses proyekmu berbeda, cukup tambahkan dua aturan itu ke `policy.js`-mu.
2. Tambahkan `scripts` dari `package.json` (start, test, stubs). Tidak ada paket baru selain yang sudah dipakai gateway.
3. Tambahkan ke `.env`: `PRODUCT_URL=http://localhost:3100` dan `REVIEW_URL=http://localhost:3102`.
4. Di React, salin dua berkas di `ecommerce-ui/src/`.

## Menjalankan (4 terminal di folder gateway)

```powershell
node tools/stubs.js                                                     # Terminal 1 (lewati kalau pakai service asli)
node tools/chaos.js --target http://localhost:3000 --port 3100          # Terminal 2
node tools/chaos.js --target http://localhost:3002 --port 3102          # Terminal 3
npm start                                                               # Terminal 4
```

Uji otomatis: `npm test` (38 uji, port 18080, 4000, 4002, 4100, 4102 harus kosong).

## Catatan PowerShell (Windows)

Di PowerShell, `curl` adalah alias `Invoke-WebRequest`. Pakai `curl.exe`, dan kutip JSON seperti ini:

```powershell
# Ubah mode chaos
curl.exe -X POST http://localhost:3100/__chaos -H "Content-Type: application/json" -d '{\"mode\":\"slow\",\"delayMs\":3000}'

# Timeout: status dan waktu jawab (untuk screenshot laporan)
curl.exe -s -w "\n%{http_code} %{time_total}s\n" http://localhost:8080/products/1

# Retry: failFirst lalu cek hits
curl.exe -X POST http://localhost:3102/__chaos -H "Content-Type: application/json" -d '{\"mode\":\"failFirst\",\"count\":2,\"status\":503}'
curl.exe -s -o NUL -w "%{http_code} %{time_total}s\n" http://localhost:8080/catalog
curl.exe -s http://localhost:3102/__chaos

# Circuit breaker: 7 request berturut-turut
curl.exe -X POST http://localhost:3100/__chaos -H "Content-Type: application/json" -d '{\"mode\":\"drop\"}'
1..7 | ForEach-Object { curl.exe -s -o NUL -w "$_`: %{http_code} %{time_total}s\n" http://localhost:8080/products/1 }

# Keadaan breaker (admin)
$token = (Invoke-RestMethod -Method Post http://localhost:8080/auth/login -ContentType "application/json" -Body '{"username":"admin","password":"rahasia123"}').data.token
curl.exe -s http://localhost:8080/health/circuits -H "Authorization: Bearer $token"
```

Kembalikan ke normal: `curl.exe -X POST http://localhost:3100/__chaos -H "Content-Type: application/json" -d '{\"mode\":\"ok\"}'`
