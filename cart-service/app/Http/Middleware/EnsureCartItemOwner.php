<?php

// Memastikan item keranjang yang diubah atau dihapus milik user yang login.
// Identitas dibaca dari header X-User-Id dan X-User-Role yang diisi API Gateway.

namespace App\Http\Middleware;

use App\Models\CartItem;
use Closure;
use Illuminate\Http\Request;
use Symfony\Component\HttpFoundation\Response;

class EnsureCartItemOwner
{
    public function handle(Request $request, Closure $next): Response
    {
        $userId = $request->header('X-User-Id');
        $role = $request->header('X-User-Role');

        // Tanpa identitas berarti request tidak datang lewat gateway.
        if ($userId === null || ! ctype_digit($userId)) {
            return response()->json(['message' => 'Identitas pengguna tidak ditemukan'], 401);
        }

        // Admin boleh mengakses item milik siapa pun.
        if ($role === 'admin') {
            return $next($request);
        }

        $item = CartItem::find($request->route('id'));

        // Item tidak ada: biarkan controller menjawab 404 seperti biasa.
        if ($item === null) {
            return $next($request);
        }

        if ((int) $item->user_id !== (int) $userId) {
            return response()->json(['message' => 'Kamu tidak boleh mengakses data milik user lain'], 403);
        }

        return $next($request);
    }
}
