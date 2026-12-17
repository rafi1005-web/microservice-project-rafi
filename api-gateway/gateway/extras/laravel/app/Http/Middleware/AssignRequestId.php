<?php

namespace App\Http\Middleware;

use Closure;
use Illuminate\Http\Request;
use Illuminate\Support\Facades\Log;
use Illuminate\Support\Str;
use Symfony\Component\HttpFoundation\Response;

// Menentukan ID request, memasangnya di semua log selama request berjalan,
// mengembalikannya di response, dan mencatat satu baris log per request.
class AssignRequestId
{
    public function handle(Request $request, Closure $next): Response
    {
        // ID dari luar hanya dipercaya kalau bentuknya wajar. \z, bukan $, karena $
        // di PHP masih menerima baris baru di ujung teks.
        $incoming = (string) $request->header('X-Request-Id', '');
        $requestId = preg_match('/^[A-Za-z0-9._-]{8,64}\z/', $incoming) === 1
            ? $incoming
            : (string) Str::uuid();

        // Dibaca ProductClient untuk meneruskan ID ke service lain.
        $request->attributes->set('request_id', $requestId);

        // Setiap Log::info(), Log::warning(), dan seterusnya sesudah ini otomatis memuat requestId.
        Log::withContext(['requestId' => $requestId]);

        $started = microtime(true);
        $response = $next($request);
        $response->headers->set('X-Request-Id', $requestId);

        // /health dipanggil terus-menerus oleh pemantau: catat di level debug saja.
        Log::log($request->is('health') ? 'debug' : 'info', 'request selesai', [
            'method' => $request->method(),
            'path' => '/'.ltrim($request->path(), '/'),
            'status' => $response->getStatusCode(),
            'ms' => (int) round((microtime(true) - $started) * 1000),
        ]);

        return $response;
    }
}
