// failures.js
// Jenis kegagalan yang dikenal gateway dan cara menjawabnya ke client.
// (Berkas ini dari panduan resilience; versi di sini ditulis ulang karena tidak ada di PDF observability.)

// Service di belakang gateway bermasalah: tidak menjawab, timeout, atau menjawab 5xx.
export class UpstreamError extends Error {
  constructor(message, { service, status = 0, code = 'NETWORK', retryAfterMs } = {}) {
    super(message)
    this.name = 'UpstreamError'
    this.service = service
    this.status = status // 0 = tidak ada jawaban HTTP sama sekali
    this.code = code // TIMEOUT | NETWORK | HTTP
    this.retryAfterMs = retryAfterMs
  }
}

// Circuit breaker sedang terbuka: request ditolak tanpa menyentuh service.
export class CircuitOpenError extends Error {
  constructor(service, retryAfterMs = 0) {
    super(`${service} sedang tidak tersedia (circuit breaker terbuka)`)
    this.name = 'CircuitOpenError'
    this.service = service
    this.code = 'CIRCUIT_OPEN'
    this.retryAfterMs = retryAfterMs
  }
}

// Mengirim jawaban error yang rapi. Mengembalikan true kalau error-nya dikenal.
export function sendFailure(res, error) {
  if (res.headersSent) return true

  if (error instanceof CircuitOpenError) {
    if (error.retryAfterMs > 0) res.set('Retry-After', String(Math.ceil(error.retryAfterMs / 1000)))
    res.status(503).json({ message: `${error.service} sedang tidak tersedia, coba lagi sebentar lagi`, code: error.code })
    return true
  }

  if (error instanceof UpstreamError) {
    const status = error.code === 'TIMEOUT' ? 504 : 502
    const text = error.code === 'TIMEOUT' ? 'terlalu lama menjawab' : 'tidak dapat dihubungi'
    res.status(status).json({ message: `${error.service} ${text}`, code: error.code })
    return true
  }

  return false
}
