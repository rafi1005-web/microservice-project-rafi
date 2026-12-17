<?php

// Untuk Laravel 10 atau lebih lama, yang belum punya parameter health di withRouting().
// Taruh di routes/web.php.

use Illuminate\Support\Facades\Route;

Route::get('/health', fn () => response()->json(['status' => 'ok', 'service' => 'cart-service']));
