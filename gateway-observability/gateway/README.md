# API Gateway + Observability

Kode lengkap dari panduan "Observability di API Gateway" (Arif Nofriadi, Polnep, Desember 2026):
log terstruktur, request ID lintas service, metrics (format Prometheus), `/health/stats`,
dan `tools/monitor.js`. Tanpa paket baru selain yang sudah dipakai gateway sebelumnya.

## Isi

| Berkas | Dari |
|---|---|
| `config.js` `logger.js` `context.js` `accesslog.js` `metrics.js` | Bab 3, 4, 6, 7 + Lampiran A |
| `resilience.js` `upstream.js` `proxy.js` `catalog.js` | Bab 5, 6 (hook, log, metrics) |
| `policy.js` `index.js` | Bab 3, 4, 6, 7 |
| `tools/stubs.js` `tools/chaos.js` `tools/monitor.js` | Lampiran B |
| `auth.js` `users.js` `failures.js` | **Tidak ada di PDF ini**, ditulis ulang agar proyek bisa jalan sendiri |
| `test/observability.test.js` | Ditulis ulang (40 uji), bukan 44 uji dari paket referensi |
| `extras/` | Bab 8: Flask dan Laravel |

Kalau gateway kamu sudah punya `auth.js`, `users.js`, `failures.js` dari panduan sebelumnya,
pakai punyamu. Di `auth.js` cukup tambahkan `import { log } from './logger.js'` dan dua baris log di `login`
(lihat Bab 3, Langkah 5 atau berkas `auth.js` di sini).

## Menjalankan (PowerShell, 4 terminal di folder gateway)

```powershell
npm install
copy .env.example .env      # lalu isi JWT_SECRET

node tools/stubs.js                                              # terminal 1
node tools/chaos.js --target http://localhost:3000 --port 3100   # terminal 2
node tools/chaos.js --target http://localhost:3002 --port 3102   # terminal 3
npm start                                                        # terminal 4
npm run monitor                                                  # terminal 5 (opsional)
```

Di PowerShell pakai `curl.exe`, bukan `curl`. Contoh:

```powershell
curl.exe -i -H "X-Request-Id: pesanan-gagal-0042" http://localhost:8080/catalog
curl.exe -X POST http://localhost:3100/__chaos -H "Content-Type: application/json" -d '{\"mode\":\"failFirst\",\"count\":2}'
```

Menelusuri satu ID di dua log (PowerShell):

```powershell
node tools/stubs.js > stubs.log
npm start > gateway.log
Select-String -Path gateway.log,stubs.log -Pattern "pesanan-gagal-0042" | Sort-Object Line
```

## Uji

```powershell
npm test
```

Akun latihan: `budi`, `sari` (user) dan `admin`, semuanya `rahasia123`. Hanya untuk latihan.
