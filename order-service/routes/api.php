<?php

use App\Http\Controllers\OrderController;
use App\Http\Middleware\EnsureOrderOwner;
use Illuminate\Support\Facades\Route;

Route::get('/health', [OrderController::class, 'health']);
Route::post('/orders', [OrderController::class, 'store']);
Route::get('/orders/user/{userId}', [OrderController::class, 'byUser'])->whereNumber('userId');
Route::get('/orders/{id}', [OrderController::class, 'show'])->whereNumber('id')->middleware(EnsureOrderOwner::class);
Route::patch('/orders/{id}/pay', [OrderController::class, 'pay'])->whereNumber('id')->middleware(EnsureOrderOwner::class);
