<?php

// Memastikan pesanan yang dibaca atau dibayar milik user yang login.
// Identitas dibaca dari header X-User-Id dan X-User-Role yang diisi API Gateway.

namespace App\Http\Middleware;

use App\Models\Order;
use Closure;
use Illuminate\Http\Request;
use Symfony\Component\HttpFoundation\Response;

class EnsureOrderOwner
{
    public function handle(Request $request, Closure $next): Response
    {
        $userId = $request->header('X-User-Id');
        $role = $request->header('X-User-Role');

        // Tanpa identitas berarti request tidak datang lewat gateway.
        if ($userId === null || ! ctype_digit($userId)) {
            return response()->json(['message' => 'Identitas pengguna tidak ditemukan'], 401);
        }

        // Admin boleh mengakses pesanan milik siapa pun.
        if ($role === 'admin') {
            return $next($request);
        }

        $order = Order::find($request->route('id'));

        // Pesanan tidak ada: biarkan controller menjawab 404 seperti biasa.
        if ($order === null) {
            return $next($request);
        }

        if ((int) $order->user_id !== (int) $userId) {
            return response()->json(['message' => 'Kamu tidak boleh mengakses data milik user lain'], 403);
        }

        return $next($request);
    }
}
