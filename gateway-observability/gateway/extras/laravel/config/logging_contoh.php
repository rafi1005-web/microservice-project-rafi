<?php

// Cara paling singkat: pakai channel stderr bawaan Laravel dan atur lewat .env
//
//   LOG_CHANNEL=stderr
//   LOG_STDERR_FORMATTER="\Monolog\Formatter\JsonFormatter"
//   LOG_LEVEL=info
//
// Kalau mau menuliskannya sendiri di config/logging.php, bentuknya seperti ini:

use Monolog\Formatter\JsonFormatter;
use Monolog\Handler\StreamHandler;

return [
    'default' => env('LOG_CHANNEL', 'stderr'),

    'channels' => [
        'stderr' => [
            'driver' => 'monolog',
            'level' => env('LOG_LEVEL', 'info'),
            'handler' => StreamHandler::class,
            'formatter' => JsonFormatter::class,
            'with' => [
                'stream' => 'php://stderr',
            ],
        ],
    ],
];
