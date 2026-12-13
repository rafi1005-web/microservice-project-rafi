# Laravel (cart-service)

1. Salin `ProductClient.php` ke `app/Services/` dan `ProductServiceUnavailable.php` ke `app/Exceptions/`.
2. Tambahkan di `config/services.php`:

```php
'product' => [
    'url' => env('PRODUCT_SERVICE_URL', 'http://localhost:3000'),
],
```

3. Pakai di controller:

```php
try {
    if (! $this->products->exists($request->integer('product_id'))) {
        return response()->json(['message' => 'Produk tidak ditemukan'], 404);
    }
} catch (ProductServiceUnavailable $exception) {
    Log::error($exception->getMessage());
    return response()->json(['message' => 'product-service sedang bermasalah'], 503);
}
```

Catatan: sama seperti di modul, kode Laravel ini belum diuji terhadap chaos. Jalankan dulu lalu cocokkan
perilakunya (gagal sekali harus pulih, gagal terus harus 503 setelah dua percobaan, service diam selesai sekitar 2 detik).
