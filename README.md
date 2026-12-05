# Microservice Toko Online

Sistem toko online berbasis microservice: empat service dengan database masing-masing, di belakang satu API Gateway yang menangani login (JWT) dan aturan akses. Semuanya dijalankan bersama lewat Docker Compose, dengan antarmuka React di `ecommerce-ui`.

Service `order-service` (Laravel + MySQL) dibuat untuk UTS. `product-service`, `cart-service`, dan `review-service` berasal dari kelas. Gateway, login, dan pemeriksaan akses mengikuti modul "Autentikasi dan Otorisasi di API Gateway".

## Arsitektur

| Komponen        | Teknologi         | Database   | Akses                                        |
| --------------- | ----------------- | ---------- | -------------------------------------------- |
| gateway         | Node.js (Express) | -          | Port 8080, satu-satunya yang terbuka         |
| product-service | Node.js (Express) | MySQL      | Internal (3000)                              |
| cart-service    | Laravel           | PostgreSQL | Internal (3001)                              |
| review-service  | Python (Flask)    | MongoDB    | Internal (3002)                              |
| order-service   | Laravel           | MySQL      | Internal (3003)                              |
| ecommerce-ui    | React (Vite)      | -          | `npm run dev`, port 5173                     |

Setiap service memiliki database sendiri. Antar-service hanya berkomunikasi lewat HTTP, memakai nama service di jaringan Docker (misalnya `http://product-service:3000`). Port service dan database tidak dibuka ke komputer. Semua permintaan dari luar harus lewat gateway di port 8080.

Tugas gateway:

1. Menerbitkan token JWT saat login dan memverifikasinya di setiap permintaan.
2. Menerapkan aturan akses per rute (siapa saja, harus login, atau khusus admin). Rute yang tidak terdaftar ditolak dengan 404.
3. Meneruskan identitas yang sudah diverifikasi ke service lewat header `X-User-Id` dan `X-User-Role`. Header serupa yang dikirim client dibuang.
4. Membatasi percobaan login.

Alur `POST /orders` pada order-service:

1. Ambil keranjang user dari cart-service.
2. Jika keranjang kosong, tolak (409).
3. Untuk tiap item, ambil produk dari product-service lalu periksa ketersediaan dan stok.
4. Simpan pesanan dan item dalam satu transaksi database, dengan nama dan harga produk disalin ke item (snapshot).
5. Kosongkan keranjang di cart-service. Kegagalan di langkah ini tidak membatalkan pesanan yang sudah tersimpan.

Lapisan di order-service: route -> `OrderController` -> `OrderService` (aturan bisnis) -> `ProductClient` dan `CartClient` (komunikasi HTTP) -> model `Order` dan `OrderItem`.

## Menjalankan Sistem

Prasyarat: Docker dan Docker Compose. Node.js hanya dibutuhkan untuk antarmuka React dan untuk membuat secret dengan perintah di bawah.

```
git clone https://github.com/rafi1005-web/microservice-project-rafi.git
cd microservice-project-rafi
```

Buat file `.env` di folder yang sama dengan `docker-compose.yml`. Isinya satu baris, yaitu secret untuk menandatangani token. File ini tidak ikut repo, dan compose akan berhenti dengan pesan `JWT_SECRET belum diisi` kalau file ini tidak ada.

Bash, Git Bash, Linux, atau macOS:

```
echo "JWT_SECRET=$(node -p "require('crypto').randomBytes(32).toString('hex')")" > .env
```

PowerShell (opsi `-Encoding ascii` penting, supaya file terbaca benar):

```
$secret = node -p "require('crypto').randomBytes(32).toString('hex')"
"JWT_SECRET=$secret" | Out-File -FilePath .env -Encoding ascii
```

Tanpa Node.js, isi `.env` dengan string acak sepanjang minimal 32 karakter, misalnya hasil `openssl rand -hex 32`.

Jalankan semua service:

```
docker compose -f docker-compose.yml up --build
```

Opsi `-f` diperlukan karena folder ini juga memuat `compose.yaml`, yang dipilih lebih dulu oleh Docker Compose kalau `-f` tidak disebut.

Migrasi database dijalankan otomatis saat service menyala, dan data awal produk dimuat dari `product-service/database/init.sql`. Build pertama bisa memakan waktu cukup lama (hingga puluhan menit pada koneksi lambat) karena mengunduh image dasar. Tunggu sampai semua container berstatus `Up`, lalu cek:

```
curl http://localhost:8080/products
```

Untuk antarmuka React, di terminal lain:

```
cd ecommerce-ui
npm install
npm run dev
```

Buka `http://localhost:5173`. File `ecommerce-ui/.env` sudah menunjuk ke gateway (`http://localhost:8080`).

Untuk menghentikan sistem dan menghapus data: `docker compose -f docker-compose.yml down -v`.

## Data Awal Produk

| id | Nama               | Harga   | Stok |
| -- | ------------------ | ------- | ---- |
| 1  | Keyboard Mekanikal | 450000  | 25   |
| 2  | Mouse Wireless     | 150000  | 40   |
| 3  | Monitor 24 Inch    | 1800000 | 10   |

## Akun Contoh

Semua akun memakai password `rahasia123`. Daftar user ada di `gateway/users.js`, tersimpan sebagai hash bcrypt. Kolom `id` harus sama dengan `user_id` pada data keranjang, review, dan pesanan.

| Username | id | Peran    |
| -------- | -- | -------- |
| `budi`   | 1  | customer |
| `siti`   | 2  | customer |
| `admin`  | 3  | admin    |

## Autentikasi

| Method | Path          | Keterangan                                        | Status             |
| ------ | ------------- | ------------------------------------------------- | ------------------ |
| POST   | `/auth/login` | Body `{"username": "...", "password": "..."}`    | 200, 400, 401, 429 |
| GET    | `/auth/me`    | Profil user dari token                            | 200, 401           |

Login yang berhasil mengembalikan token di `data.token`. Kirim token itu di header `Authorization: Bearer <token>` pada permintaan berikutnya.

- Token memakai HS256 dan berlaku 15 menit (`JWT_EXPIRES_IN`).
- Token yang kedaluwarsa dijawab 401 dengan pesan `Sesi sudah berakhir, silakan login lagi`. Token yang rusak atau dipalsukan dijawab 401 dengan pesan `Token tidak valid`.
- Pesan login yang gagal sama untuk username yang salah maupun password yang salah.
- Login dibatasi 10 percobaan per menit per alamat IP (`LOGIN_LIMIT`). Selebihnya dijawab 429.

## Aturan Akses

Aturan ada di `gateway/policy.js`, dibaca dari atas ke bawah. Admin boleh mengakses data milik siapa pun.

| Rute                                                           | Siapa yang boleh                                              |
| -------------------------------------------------------------- | ------------------------------------------------------------- |
| `GET /products`, `GET /products/{id}`, `GET /reviews/product/{id}`, `GET /catalog` | Siapa saja                                      |
| `POST`, `PUT`, `PATCH`, `DELETE` pada `/products`              | Hanya admin (403 untuk selainnya)                             |
| `POST /reviews`, `POST /carts`, `POST /orders`                 | Harus login, `user_id` di body harus milik user yang login    |
| `GET` dan `DELETE /carts/{userId}`, `GET /orders/user/{userId}` | Harus login, id di path harus milik user yang login          |
| `PUT` dan `DELETE /carts/items/{id}`, `GET /orders/{id}`, `PATCH /orders/{id}/pay` | Harus login, pemilik data diperiksa oleh service |
| Rute lain                                                      | Ditolak dengan 404                                            |

Tanpa token atau dengan token yang tidak sah, jawabannya 401. Token yang sah tetapi tidak berhak mengakses data itu dijawab 403.

## Endpoint order-service (melalui gateway, `http://localhost:8080`)

| Method | Path                            | Keterangan                                                 | Status                       |
| ------ | ------------------------------- | ---------------------------------------------------------- | ---------------------------- |
| POST   | `/orders`                       | Buat pesanan dari keranjang                                | 201, 400, 401, 403, 409, 503, 500 |
| GET    | `/orders/{id}`                  | Detail pesanan                                             | 200, 401, 403, 404           |
| GET    | `/orders/user/{userId}?status=` | Daftar pesanan user, filter opsional `PENDING` atau `PAID` | 200, 401, 403, 422           |
| PATCH  | `/orders/{id}/pay`              | Bayar pesanan `PENDING`                                    | 200, 401, 403, 404, 409      |

Id pada path harus berupa angka. Selain itu dibalas 404.

Contoh request. Login dulu sebagai Budi (user id 1), lalu salin nilai `token` dari hasilnya:

```
curl -X POST http://localhost:8080/auth/login -H "Content-Type: application/json" -d '{"username":"budi","password":"rahasia123"}'
export TOKEN="isi-dengan-token-dari-hasil-login"

# isi keranjang
curl -X POST http://localhost:8080/carts -H "Authorization: Bearer $TOKEN" -H "Content-Type: application/json" -d '{"user_id":1,"product_id":1,"quantity":2}'

# buat pesanan
curl -X POST http://localhost:8080/orders -H "Authorization: Bearer $TOKEN" -H "Content-Type: application/json" -d '{"user_id":1}'

# daftar pesanan user, hanya yang sudah dibayar
curl "http://localhost:8080/orders/user/1?status=PAID" -H "Authorization: Bearer $TOKEN"

# bayar pesanan
curl -X PATCH http://localhost:8080/orders/1/pay -H "Authorization: Bearer $TOKEN"
```

Pada PowerShell gunakan `curl.exe`, simpan body JSON ke file (`-d "@body.json"`), dan ambil token dengan:

```
$TOKEN = (Invoke-RestMethod -Method Post -Uri http://localhost:8080/auth/login -ContentType "application/json" -Body '{"username":"budi","password":"rahasia123"}').data.token
```

Kasus gagal `POST /orders`:

| Kondisi                                                                        | Status |
| ------------------------------------------------------------------------------ | ------ |
| Tanpa token atau token tidak sah                                               | 401    |
| `user_id` bukan milik user yang login                                          | 403    |
| `user_id` tidak ada (admin sampai ke order-service dan mendapat 422)           | 400    |
| Keranjang kosong                                                               | 409    |
| Produk di keranjang sudah tidak ada                                            | 409    |
| Stok tidak mencukupi                                                           | 409    |
| product-service atau cart-service tidak dapat dihubungi, atau melewati timeout | 503    |
| Kesalahan tak terduga                                                          | 500    |

Detail teknis pada respons error hanya muncul bila `APP_DEBUG=true`.

## Environment Variable

### gateway

| Variabel                                                         | Fungsi                                                   | Nilai                                      |
| ---------------------------------------------------------------- | -------------------------------------------------------- | ------------------------------------------ |
| `JWT_SECRET`                                                     | Secret penandatangan token. Wajib, tanpa ini gateway berhenti | Dari file `.env` di folder compose    |
| `JWT_EXPIRES_IN`                                                 | Masa berlaku token                                       | `15m` (bawaan)                             |
| `LOGIN_LIMIT`                                                    | Batas login per menit per alamat IP                      | `10` (bawaan)                              |
| `PRODUCT_URL`, `CART_URL`, `REVIEW_URL`, `ORDER_URL`             | Alamat tiap service                                      | Diisi di compose (nama service di Docker)  |
| `PORT`                                                           | Port gateway                                             | `8080` (bawaan)                            |

`JWT_EXPIRES_IN` dan `LOGIN_LIMIT` tidak diisi di compose. Untuk mengubahnya, tambahkan di bagian `environment` milik gateway.

### order-service

| Variabel                                    | Fungsi                                                            | Nilai di compose                    |
| ------------------------------------------- | ----------------------------------------------------------------- | ----------------------------------- |
| `APP_NAME`                                  | Nama aplikasi                                                     | `order-service`                     |
| `APP_ENV`                                   | Lingkungan                                                        | `local`                             |
| `APP_KEY`                                   | Kunci aplikasi Laravel (kunci khusus pengembangan, bukan rahasia) | tercantum di compose                |
| `APP_DEBUG`                                 | Menampilkan detail teknis pada error                              | `false`                             |
| `DB_CONNECTION`, `DB_HOST`, `DB_PORT`       | Koneksi database                                                  | `mysql`, `order-db`, `3306`         |
| `DB_DATABASE`, `DB_USERNAME`, `DB_PASSWORD` | Akses database                                                    | `orderdb`, `appuser`, `apppassword` |
| `PRODUCT_SERVICE_URL`                       | Alamat product-service                                            | `http://product-service:3000`       |
| `CART_SERVICE_URL`                          | Alamat cart-service                                               | `http://cart-service:3001`          |
| `HTTP_TIMEOUT`                              | Batas waktu panggilan antar-service (detik)                       | `5`                                 |
| `LOG_CHANNEL`                               | Log ke stderr agar terbaca lewat `docker compose logs`            | `stderr`                            |

Contoh nilai tersedia di `order-service/.env.example`. File `.env` tidak ikut repo.

## Pengujian

Folder `kode-jwt-gateway/` berisi salinan kode modul beserta skrip uji `tes/uji-gateway.sh`. Dengan sistem yang sedang berjalan, jalankan dari Git Bash atau terminal Linux (perlu `curl` dan `node`):

```
bash kode-jwt-gateway/tes/uji-gateway.sh
```

Skrip ini memeriksa 16 hal: login, aturan akses, dan percobaan membobol (token yang isinya diubah, token dari secret lain, header identitas palsu, dan path yang diakali seperti `/carts/1/../2`). Skrip tidak menghapus data. Pemeriksaan "token dari secret lain" membutuhkan `npm install` di folder `kode-jwt-gateway/gateway`, kalau belum dijalankan baris itu dilewati. Skrip ikut memakai jatah batas login, jadi tunggu semenit kalau sebelumnya banyak login.

Token kedaluwarsa dan batas login diuji manual dengan menambahkan `JWT_EXPIRES_IN: 8s` dan `LOGIN_LIMIT: "3"` ke environment gateway sementara.

## Perubahan untuk Autentikasi

- **gateway:** login, verifikasi token, aturan akses (`policy.js`), batas login, dan penerusan identitas lewat header. Tetap menyediakan `GET /catalog` yang terbuka untuk umum.
- **docker-compose.yml:** `JWT_SECRET` dan `ORDER_URL` ditambahkan ke gateway, dan bagian `ports` dihapus dari semua service dan database selain gateway.
- **cart-service:** middleware `EnsureCartItemOwner` memeriksa pemilik item pada `PUT` dan `DELETE /carts/items/{id}`.
- **order-service:** middleware `EnsureOrderOwner` memeriksa pemilik pesanan pada `GET /orders/{id}` dan `PATCH /orders/{id}/pay`.
- **ecommerce-ui:** halaman login, penjaga halaman yang butuh login, penyimpanan token, dan pengeluaran otomatis saat sesi berakhir.

Admin dikecualikan dari pemeriksaan pemilik di kedua middleware.

## Perbaikan pada Service dari Kelas

Kontrak API ketiga service tidak diubah. Hanya bug dan kekurangan konfigurasi yang diperbaiki:

- **cart-service:** `GET /carts/{userId}` gagal 500 karena memanggil relasi `product` yang tidak ada pada model `CartItem`. Pemanggilan itu dihapus.
- **cart-service:** `PRODUCT_SERVICE_URL` ditambahkan di compose supaya cart-service menemukan product-service di dalam Docker, dan file `dockerfile` diganti namanya menjadi `Dockerfile`.
- **product-service:** ditambahkan kolom `stock` (angka) pada tabel `products`, karena dibutuhkan untuk memeriksa stok. Kolom `stack` yang lama tetap ada. Data awal disesuaikan dengan data contoh di soal.
- **compose:** healthcheck database memakai `127.0.0.1` supaya status sehat berarti database benar-benar menerima koneksi jaringan.
- **order-service:** `CartClient` menerima data keranjang berupa daftar item langsung (bentuk yang dikirim cart-service dari kelas).

## Keputusan Desain dan Keterbatasan

### Dua lapis pemeriksaan akses

Gateway memeriksa siapa penggunanya, perannya, dan kepemilikan untuk rute yang memuat user id (di path atau di body). Item keranjang dan pesanan dialamatkan dengan id mereka sendiri, jadi gateway tidak tahu siapa pemiliknya. Untuk rute itu, service ikut memeriksa pemilik lewat header `X-User-Id` yang diisi gateway.

Header itu bisa dipercaya karena dua hal: gateway membuang header serupa dari client, dan port service tidak dibuka ke luar. Kalau salah satu port service dibuka, siapa pun bisa memalsukan header itu dan melewati pemeriksaan.

### Snapshot harga

Saat pesanan dibuat, nama produk, harga satuan, dan subtotal disalin ke tabel `order_items`. Pesanan yang sudah ada dibaca hanya dari database order-service, tanpa memanggil product-service lagi. Akibatnya harga di pesanan lama tidak berubah walaupun harga produk diubah kemudian (terbukti dengan mengubah harga Mouse Wireless setelah pesanan dibuat). Trade-off: data produk tersimpan ganda, dan perubahan nama atau harga produk tidak tercermin di pesanan lama. Itu memang yang diinginkan untuk catatan transaksi.

### Kegagalan mengosongkan keranjang

Pengosongan keranjang adalah panggilan HTTP ke service lain, jadi tidak bisa dibatalkan oleh transaksi database. Pemanggilannya ditaruh sesudah transaksi pesanan selesai. Kalau gagal, pesanan tetap tersimpan dan hanya dicatat peringatan di log (berisi `order_id` dan `user_id`). Pilihan ini menghindari kehilangan pesanan yang sudah sah. Risikonya, keranjang masih berisi item sehingga user bisa membuat pesanan ganda, dan tidak ada retry otomatis.

### Pemisahan lapisan

Controller hanya menerima request, memanggil `OrderService`, lalu menerjemahkan exception menjadi status HTTP. Aturan bisnis (keranjang kosong, pemeriksaan stok, transaksi, snapshot) ada di `OrderService`. `ProductClient` dan `CartClient` hanya melempar exception khusus dan tidak membalas HTTP, sehingga lapisan service tidak bergantung pada bentuk respons dan penerjemahan kode status terpusat di satu tempat.

### Keterbatasan yang disadari

- Stok di product-service tidak dikurangi setelah pesanan dibuat, karena product-service dari kelas tidak menyediakan endpoint untuk mengubah stok.
- Pemeriksaan stok dan penyimpanan pesanan tidak atomik antar-service, sehingga dua pesanan bersamaan bisa sama-sama lolos pemeriksaan stok.
- Autentikasi sederhana: daftar user ditulis di `gateway/users.js` (tanpa pendaftaran atau ganti password), memakai satu secret, token tidak bisa dicabut sebelum kedaluwarsa, dan tidak ada refresh token.
- Batas login disimpan di memori gateway per alamat IP, jadi hitungannya hilang saat gateway dimulai ulang dan tidak dibagi antar-instance.
- Service percaya pada header `X-User-Id`, sehingga keamanannya bergantung pada port service yang tetap tertutup.
- Lalu lintas memakai HTTP biasa tanpa HTTPS, jadi token terkirim tanpa enkripsi di luar komputer lokal.
- Total harga dihitung dengan `float` pada kode (walaupun disimpan sebagai `decimal` di database), yang bisa menimbulkan galat pembulatan untuk harga berdesimal.
- Pesanan `PENDING` tidak kedaluwarsa, dan tidak ada retry saat service lain gagal.
- Product-service dipanggil satu per satu untuk tiap item keranjang, jadi jumlah panggilan bertambah seiring jumlah item.
