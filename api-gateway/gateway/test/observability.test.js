// test/observability.test.js
// Uji untuk Bab 3 sampai 7: logger, request ID, metrics, hook resilience, monitor,
// dan gateway sungguhan yang dijalankan sebagai proses terpisah.
// (Ditulis ulang untuk paket ini; bukan berkas 44 uji dari paket kode referensi penulis modul.)
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import http from 'node:http'
import { describe, it, before, after } from 'node:test'
import { setTimeout as sleep } from 'node:timers/promises'

process.env.JWT_SECRET ??= 'rahasia-khusus-untuk-pengujian-saja-1234567890'

const { createLogger, sanitize } = await import('../logger.js')
const { getContext, propagationHeaders, requestContext } = await import('../context.js')
const { createRegistry, quantile, routeLabel } = await import('../metrics.js')
const { retry, createBreaker } = await import('../resilience.js')
const { windowOf, evaluate, limits } = await import('../tools/monitor.js')

// ---------------------------------------------------------------- logger
describe('logger', () => {
  const capture = (level = 'debug') => {
    const lines = []
    return { lines, log: createLogger({ service: 'uji' }, { level, write: (line) => lines.push(line) }) }
  }

  it('menulis satu baris JSON dengan time, level, msg, dan field tetap', () => {
    const { lines, log } = capture()
    log.info('halo', { a: 1 })
    assert.equal(lines.length, 1)
    assert.ok(!lines[0].includes('\n'))
    const entry = JSON.parse(lines[0])
    assert.equal(entry.level, 'info')
    assert.equal(entry.msg, 'halo')
    assert.equal(entry.service, 'uji')
    assert.equal(entry.a, 1)
    assert.ok(!Number.isNaN(Date.parse(entry.time)))
  })

  it('level di bawah batas tidak ditulis', () => {
    const { lines, log } = capture('warn')
    log.debug('a')
    log.info('b')
    log.warn('c')
    log.error('d')
    assert.deepEqual(lines.map((line) => JSON.parse(line).msg), ['c', 'd'])
  })

  it('field rahasia disembunyikan', () => {
    const out = sanitize({ password: 'x', Authorization: 'Bearer y', jwtSecret: 'z', apiKey: 'k', userId: 1 })
    assert.equal(out.password, '[disembunyikan]')
    assert.equal(out.Authorization, '[disembunyikan]')
    assert.equal(out.jwtSecret, '[disembunyikan]')
    assert.equal(out.apiKey, '[disembunyikan]')
    assert.equal(out.userId, 1)
  })

  it('Error terbaca sebagai {name, message, code}', () => {
    const { lines, log } = capture()
    const error = Object.assign(new Error('gagal'), { code: 'ECONNRESET' })
    log.error('rusak', { error })
    assert.deepEqual(JSON.parse(lines[0]).error, { name: 'Error', message: 'gagal', code: 'ECONNRESET' })
  })

  it('child membawa field tambahan, dan field pemanggil mengalahkan field tetap', () => {
    const { lines, log } = capture()
    log.child({ modul: 'x' }).info('a', { service: 'lain' })
    const entry = JSON.parse(lines[0])
    assert.equal(entry.modul, 'x')
    assert.equal(entry.service, 'lain')
  })

  it('requestId dari konteks ikut tertulis', async () => {
    const { lines, log } = capture()
    await new Promise((resolve) =>
      requestContext({ get: () => 'konteks-uji-0001' }, { set() {} }, () => {
        log.info('di dalam')
        resolve()
      }),
    )
    assert.equal(JSON.parse(lines[0]).requestId, 'konteks-uji-0001')
  })
})

// ---------------------------------------------------------------- context
describe('context dan request ID', () => {
  const run = (incoming) =>
    new Promise((resolve) => {
      const req = { get: () => incoming }
      const headers = {}
      requestContext(req, { set: (k, v) => (headers[k] = v) }, () => resolve({ req, headers }))
    })

  it('ID yang wajar dipakai', async () => {
    const { req, headers } = await run('pesanan-gagal-0042')
    assert.equal(req.id, 'pesanan-gagal-0042')
    assert.equal(headers['X-Request-Id'], 'pesanan-gagal-0042')
  })

  it('ID yang tidak wajar diganti UUID (pendek, panjang, baris baru, spasi)', async () => {
    for (const bad of ['abc', 'a'.repeat(65), 'abcdefgh\nINJEKSI', 'abcd efgh', undefined]) {
      const { req } = await run(bad)
      assert.match(req.id, /^[0-9a-f]{8}-[0-9a-f]{4}-/)
    }
  })

  it('ID tetap terbaca setelah await', async () => {
    let seen
    await new Promise((resolve) =>
      requestContext({ get: () => 'setelah-await-01' }, { set() {} }, async () => {
        await sleep(10)
        seen = { ctx: getContext().requestId, headers: propagationHeaders() }
        resolve()
      }),
    )
    assert.equal(seen.ctx, 'setelah-await-01')
    assert.deepEqual(seen.headers, { 'X-Request-Id': 'setelah-await-01' })
  })

  it('dua request bersamaan tidak tertukar', async () => {
    const one = (id, ms) =>
      new Promise((resolve) =>
        requestContext({ get: () => id }, { set() {} }, async () => {
          await sleep(ms)
          resolve(getContext().requestId)
        }),
      )
    const [a, b] = await Promise.all([one('request-satu-1', 30), one('request-dua-22', 5)])
    assert.equal(a, 'request-satu-1')
    assert.equal(b, 'request-dua-22')
  })

  it('di luar request, propagationHeaders kosong', () => {
    assert.deepEqual(propagationHeaders(), {})
  })
})

// ---------------------------------------------------------------- metrics
describe('metrics', () => {
  it('counter menghitung per kombinasi label, urutan label tidak berpengaruh', () => {
    const r = createRegistry()
    const c = r.counter('x_total', 'uji')
    c.inc({ a: 1, b: 2 })
    c.inc({ b: 2, a: 1 })
    c.inc({ a: 1, b: 3 })
    assert.equal(c.entries().length, 2)
    assert.equal(c.entries().find((e) => e.labels.b === 2).value, 2)
  })

  it('histogram: bucket kumulatif dan +Inf sama dengan count', () => {
    const r = createRegistry()
    const h = r.histogram('d_seconds', 'uji', [0.1, 1])
    for (const v of [0.05, 0.05, 0.5, 5]) h.observe({}, v)
    const [entry] = h.entries()
    assert.deepEqual(entry.buckets.map((b) => b.count), [2, 3, 4])
    assert.equal(entry.buckets.at(-1).count, entry.count)
    assert.ok(Math.abs(entry.sum - 5.6) < 1e-9)
  })

  it('format teks: HELP, TYPE, dan baris +Inf', () => {
    const r = createRegistry()
    r.histogram('d_seconds', 'uji', [0.1]).observe({ route: '/x' }, 0.05)
    const text = r.render()
    assert.match(text, /# HELP d_seconds uji\n# TYPE d_seconds histogram\n/)
    assert.match(text, /d_seconds_bucket\{route="\/x",le="0.1"\} 1/)
    assert.match(text, /d_seconds_bucket\{route="\/x",le="\+Inf"\} 1/)
    assert.match(text, /d_seconds_count\{route="\/x"\} 1/)
  })

  it('nilai label di-escape', () => {
    const r = createRegistry()
    r.counter('e_total', 'uji').inc({ v: 'a"b\\c\nd' })
    assert.match(r.render(), /e_total\{v="a\\"b\\\\c\\nd"\} 1/)
  })

  it('gauge dengan collect dihitung saat dibaca', () => {
    const r = createRegistry()
    let n = 1
    r.gauge('g', 'uji', () => [{ labels: { k: 'v' }, value: n }])
    n = 7
    assert.match(r.render(), /g\{k="v"\} 7/)
  })

  it('quantile cocok dengan hitungan tangan', () => {
    // 10 pengamatan: 5 di <=0.1, 5 lagi di <=0.2. p50 -> rank 5 -> tepat di batas 0.1
    const buckets = [{ le: 0.1, count: 5 }, { le: 0.2, count: 10 }, { le: Infinity, count: 10 }]
    assert.equal(quantile(0.5, buckets), 0.1)
    // p75 -> rank 7.5, di dalam bucket kedua: 0.1 + 0.1 * (7.5-5)/5 = 0.15
    assert.ok(Math.abs(quantile(0.75, buckets) - 0.15) < 1e-9)
    assert.equal(quantile(0.95, [{ le: 0.1, count: 0 }, { le: Infinity, count: 0 }]), null)
  })

  it('routeLabel: ID diganti :id dan path karangan menjadi other', () => {
    assert.equal(routeLabel('/products/12'), '/products/:id')
    assert.equal(routeLabel('/orders/7/pay'), '/orders/:id/pay')
    assert.equal(routeLabel('/acak-83fh2'), 'other')
    assert.equal(routeLabel('/products/abc'), 'other')
  })
})

// ---------------------------------------------------------------- hook resilience
describe('hook resilience', () => {
  const opts = { retries: 2, baseMs: 10, capMs: 100, wait: async () => {}, random: () => 0.5 }

  it('onRetry dipanggil sebelum menunggu, dengan nomor percobaan dan jeda', async () => {
    const events = []
    let calls = 0
    const result = await retry(
      async () => {
        if (++calls < 3) throw new Error('x')
        return 'ok'
      },
      { ...opts, onRetry: (e) => events.push(e) },
    )
    assert.equal(result, 'ok')
    assert.deepEqual(events.map((e) => [e.attempt, e.delayMs]), [[1, 5], [2, 10]])
  })

  it('onRetry tidak dipanggil kalau langsung berhasil atau tidak pantas diulang', async () => {
    const events = []
    await retry(async () => 'ok', { ...opts, onRetry: (e) => events.push(e) })
    await assert.rejects(
      retry(
        async () => {
          throw new Error('x')
        },
        { ...opts, shouldRetry: () => false, onRetry: (e) => events.push(e) },
      ),
    )
    assert.equal(events.length, 0)
  })

  it('onStateChange: closed -> open -> half-open -> closed, tanpa laporan closed -> closed', () => {
    let t = 0
    const changes = []
    const breaker = createBreaker({
      name: 'svc',
      failureThreshold: 2,
      resetMs: 100,
      now: () => t,
      onStateChange: (c) => changes.push(`${c.from}>${c.to}`),
    })
    breaker.recordSuccess() // closed ke closed: tidak dilaporkan
    breaker.recordFailure()
    breaker.recordFailure()
    t = 150
    assert.equal(breaker.tryAcquire(), true)
    breaker.recordSuccess()
    assert.deepEqual(changes, ['closed>open', 'open>half-open', 'half-open>closed'])
  })

  it('hook dipanggil setelah state berubah, snapshot() di dalam hook sudah baru', () => {
    let seen
    const breaker = createBreaker({
      name: 'svc',
      failureThreshold: 1,
      onStateChange: () => (seen = breaker.snapshot().state),
    })
    breaker.recordFailure()
    assert.equal(seen, 'open')
  })

  it('jawaban terlambat tidak menutup breaker yang terbuka', () => {
    const changes = []
    const breaker = createBreaker({ name: 'svc', failureThreshold: 1, onStateChange: (c) => changes.push(c.to) })
    breaker.recordFailure()
    breaker.recordSuccess()
    assert.deepEqual(changes, ['open'])
    assert.equal(breaker.snapshot().state, 'open')
  })
})

// ---------------------------------------------------------------- monitor
describe('monitor', () => {
  const statsOf = (durations, serverErrors) => {
    const r = createRegistry()
    const h = r.histogram('h', 'uji', [0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5])
    for (const d of durations) h.observe({}, d)
    const [entry] = h.entries()
    return {
      requests: { total: durations.length, serverErrors },
      latency: { buckets: entry.buckets.map(({ le, count }) => ({ le: le === Infinity ? '+Inf' : le, count })) },
    }
  }
  const slow = (n, s) => Array(n).fill(s)

  it('tanpa pembacaan sebelumnya memakai angka sejak awal', () => {
    const w = windowOf(null, statsOf(slow(20, 0.03), 1), 0)
    assert.equal(w.requests, 20)
    assert.equal(w.serverErrors, 1)
    assert.equal(w.perSecond, null)
  })

  it('dengan pembacaan sebelumnya hanya menghitung selisihnya', () => {
    const before = statsOf(slow(100, 0.03), 0)
    const after = statsOf([...slow(100, 0.03), ...slow(10, 0.8)], 4)
    const w = windowOf(before, after, 5)
    assert.equal(w.requests, 10)
    assert.equal(w.serverErrors, 4)
    assert.equal(w.perSecond, 2)
    assert.ok(w.p95Ms > 500, `p95 ${w.p95Ms}`) // 100 request cepat tidak menutupi 10 yang lambat
  })

  it('jumlah mengecil dianggap restart', () => {
    const w = windowOf(statsOf(slow(100, 0.03), 0), statsOf(slow(5, 0.03), 0), 3)
    assert.equal(w.requests, 5)
    assert.equal(w.perSecond, null)
  })

  const reading = (over = {}) => ({
    gateway: { up: true, circuits: [{ name: 'product-service', state: 'closed' }] },
    services: [{ name: 'product-service', up: true }],
    window: { requests: 100, serverErrors: 0, errorRate: 0, p95Ms: 20 },
    ...over,
  })

  it('sehat: tidak ada peringatan', () => assert.deepEqual(evaluate(reading()), []))

  it('gateway mati, service mati, breaker tidak closed', () => {
    assert.equal(evaluate(reading({ gateway: { up: false, circuits: [] } })).length, 1)
    assert.match(evaluate(reading({ services: [{ name: 'a-service', up: false }] }))[0], /a-service tidak menjawab/)
    const g = { up: true, circuits: [{ name: 'p', state: 'open' }] }
    assert.match(evaluate(reading({ gateway: g }))[0], /circuit breaker p sedang open/)
  })

  it('persentase 5xx dan p95 diperingatkan di atas batas, dan butuh minimal request', () => {
    const bad = { requests: limits.minRequests, errorRate: 0.5, p95Ms: 5000 }
    assert.equal(evaluate(reading({ window: bad })).length, 2)
    assert.deepEqual(evaluate(reading({ window: { requests: 2, errorRate: 0.5, p95Ms: 20 } })), [])
  })
})

// ---------------------------------------------------------------- gateway sungguhan
describe('gateway sungguhan', () => {
  const PORT = 18480
  const P = { product: 18400, review: 18402, cart: 18401, order: 18403 }
  const base = `http://127.0.0.1:${PORT}`
  const services = {}
  const logs = []
  const tokens = {}
  let raw = ''
  let child

  function fakeService(port, handler) {
    const seen = []
    let mode = 'ok'
    const server = http.createServer((req, res) => {
      seen.push({ url: req.url, requestId: req.headers['x-request-id'] })
      if (req.url === '/health') return res.end('{"status":"ok"}')
      if (mode === 'fail') {
        res.writeHead(503)
        return res.end('{}')
      }
      res.writeHead(200, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify(handler(req)))
    })
    return new Promise((resolve) =>
      server.listen(port, '127.0.0.1', () => resolve({ server, seen, set: (m) => (mode = m) })),
    )
  }

  async function login(username, password = 'rahasia123') {
    const res = await fetch(`${base}/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username, password }),
    })
    return res.ok ? (await res.json()).data.token : undefined
  }
  async function get(path, { id, as } = {}) {
    const headers = {}
    if (id) headers['X-Request-Id'] = id
    if (as) headers.Authorization = `Bearer ${(tokens[as] ??= await login(as))}`
    const res = await fetch(base + path, { headers })
    return { status: res.status, headers: res.headers, text: await res.text() }
  }
  const logsOf = async (id) => {
    await sleep(60)
    return logs.filter((e) => e.requestId === id)
  }

  before(async () => {
    services.product = await fakeService(P.product, (req) =>
      req.url === '/products' ? { data: [{ id: 1 }, { id: 2 }] } : { data: { id: 1 } },
    )
    services.review = await fakeService(P.review, () => ({ data: { summary: { average_rating: 5, total_reviews: 1 } } }))
    child = spawn(process.execPath, ['index.js'], {
      env: {
        ...process.env,
        PORT: String(PORT),
        JWT_SECRET: 'rahasia-khusus-untuk-pengujian-saja-1234567890',
        PRODUCT_URL: `http://127.0.0.1:${P.product}`,
        REVIEW_URL: `http://127.0.0.1:${P.review}`,
        CART_URL: `http://127.0.0.1:${P.cart}`,
        ORDER_URL: `http://127.0.0.1:${P.order}`,
        UPSTREAM_TIMEOUT_MS: '300',
        RETRY_BASE_MS: '20',
        RETRY_CAP_MS: '100',
        BREAKER_THRESHOLD: '3',
        BREAKER_RESET_MS: '600',
        LOG_LEVEL: 'debug',
        LOGIN_LIMIT: '1000', // batas login 10/menit akan terlewati oleh uji yang sering login
      },
    })
    let buffer = ''
    child.stdout.on('data', (chunk) => {
      raw += chunk
      buffer += chunk
      const lines = buffer.split('\n')
      buffer = lines.pop()
      for (const line of lines) {
        try {
          logs.push(JSON.parse(line))
        } catch {
          /* bukan JSON */
        }
      }
    })
    for (let i = 0; i < 100 && !logs.some((e) => e.msg?.startsWith('Gateway di')); i++) await sleep(50)
    assert.ok(logs.some((e) => e.msg?.startsWith('Gateway di')), 'gateway tidak menyala')
  })

  after(async () => {
    child?.kill()
    await Promise.all(
      Object.values(services).map((s) => new Promise((r) => (s.server.closeAllConnections(), s.server.close(r)))),
    )
  })

  it('ID dari client dikembalikan, dicatat di log, dan sampai ke service lewat proxy', async () => {
    const res = await get('/products/1', { id: 'uji-proxy-0001' })
    assert.equal(res.status, 200)
    assert.equal(res.headers.get('x-request-id'), 'uji-proxy-0001')
    assert.deepEqual(services.product.seen.filter((s) => s.requestId === 'uji-proxy-0001'), [
      { url: '/products/1', requestId: 'uji-proxy-0001' },
    ])
    const access = (await logsOf('uji-proxy-0001')).find((e) => e.msg === 'request selesai')
    assert.equal(access.path, '/products/1')
    assert.equal(access.status, 200)
    assert.equal(access.service, 'gateway')
    assert.equal(typeof access.ms, 'number')
  })

  it('ID dari client ikut ke service pada /catalog (panggilan gateway sendiri)', async () => {
    const res = await get('/catalog', { id: 'uji-katalog-0001' })
    assert.equal(res.status, 200)
    const ids = [...services.product.seen, ...services.review.seen].filter((s) => s.requestId === 'uji-katalog-0001')
    assert.equal(ids.length, 3) // 1 product + 2 review
  })

  it('tanpa ID, gateway membuat UUID dan mengembalikannya; ID tidak wajar diganti', async () => {
    assert.match((await get('/products/1')).headers.get('x-request-id'), /^[0-9a-f-]{36}$/)
    assert.match((await get('/products/1', { id: 'pendek' })).headers.get('x-request-id'), /^[0-9a-f-]{36}$/)
  })

  it('log tidak memuat password maupun token', async () => {
    assert.equal(await login('budi', 'password-yang-salah-123'), undefined)
    const token = await login('budi')
    await get('/auth/me', { as: 'budi' })
    await sleep(60)
    assert.ok(logs.some((e) => e.msg === 'login gagal'))
    assert.ok(logs.some((e) => e.msg === 'login berhasil' && e.userId === 1))
    assert.ok(!raw.includes('rahasia123'))
    assert.ok(!raw.includes('password-yang-salah-123'))
    assert.ok(!raw.includes(token))
  })

  it('/metrics: 401 tanpa token, 403 untuk user biasa, 200 untuk admin', async () => {
    assert.equal((await get('/metrics')).status, 401)
    assert.equal((await get('/metrics', { as: 'budi' })).status, 403)
    const res = await get('/metrics', { as: 'admin' })
    assert.equal(res.status, 200)
    assert.match(res.headers.get('content-type'), /text\/plain/)
    assert.match(res.text, /# TYPE gateway_http_requests_total counter/)
  })

  it('path karangan tidak menambah deret baru di metrics', async () => {
    for (let i = 0; i < 25; i++) await get(`/acak-${i}-${Math.random()}`)
    await sleep(60)
    const text = (await get('/metrics', { as: 'admin' })).text
    const routes = new Set([...text.matchAll(/route="([^"]*)"/g)].map((m) => m[1]))
    assert.ok(routes.has('other'))
    assert.ok([...routes].every((r) => !r.includes('acak')))
    const other = text.match(/gateway_http_requests_total\{method="GET",route="other",status="404"\} (\d+)/)
    assert.ok(Number(other[1]) >= 25)
  })

  it('request ke /metrics dan /health/ tidak dihitung sebagai lalu lintas pengguna, dicatat di debug', async () => {
    const before = JSON.parse((await get('/health/stats', { as: 'admin' })).text).data.requests.total
    for (let i = 0; i < 3; i++) await get('/health/circuits', { as: 'admin' })
    const after = JSON.parse((await get('/health/stats', { as: 'admin' })).text).data.requests.total
    assert.equal(after, before)
    assert.ok(logs.some((e) => e.path === '/health/stats' && e.level === 'debug'))
  })

  it('/health/stats memuat ringkasan, bucket, dan rincian service', async () => {
    const d = JSON.parse((await get('/health/stats', { as: 'admin' })).text).data
    assert.ok(d.requests.total > 0)
    assert.equal(d.latency.buckets.at(-1).le, '+Inf')
    assert.equal(d.latency.buckets.at(-1).count, d.requests.total)
    assert.ok(d.upstreams.some((u) => u.name === 'product-service' && u.ok > 0))
    assert.equal((await get('/health/stats', { as: 'budi' })).status, 403)
  })

  it('kegagalan service: retry tercatat sebagai warn dengan requestId, dan dihitung di metrics', async () => {
    services.review.set('fail')
    const res = await get('/catalog', { id: 'uji-retry-0001' })
    assert.equal(res.status, 200) // fallback: tetap 200 tanpa rating
    const entries = await logsOf('uji-retry-0001')
    assert.ok(
      entries.some(
        (e) => e.msg === 'mengulang panggilan ke service' && e.level === 'warn' && e.upstream === 'review-service',
      ),
    )
    assert.ok(entries.some((e) => e.msg === 'katalog dikirim tanpa rating' && e.degraded[0] === 'review-service'))
    const text = (await get('/metrics', { as: 'admin' })).text
    assert.match(text, /gateway_upstream_retries_total\{upstream="review-service"\} [1-9]/)
    services.review.set('ok')
  })

  it('breaker terbuka: perpindahan dicatat, request proxy ditolak 503, lalu pulih', async () => {
    services.product.set('fail')
    for (let i = 0; i < 4; i++) await get('/products/1')
    await sleep(60)
    assert.ok(
      logs.some(
        (e) =>
          e.msg === 'circuit breaker berpindah keadaan' &&
          e.upstream === 'product-service' &&
          e.to === 'open' &&
          e.level === 'warn',
      ),
    )
    const rejected = await get('/products/1', { id: 'uji-tolak-0001' })
    assert.equal(rejected.status, 503)
    assert.ok((await logsOf('uji-tolak-0001')).some((e) => e.msg === 'request ditolak circuit breaker'))
    const text = (await get('/metrics', { as: 'admin' })).text
    assert.match(text, /gateway_breaker_state\{upstream="product-service"\} 2/)
    assert.match(text, /gateway_upstream_requests_total\{upstream="product-service",outcome="rejected"\} [1-9]/)

    services.product.set('ok')
    await sleep(700)
    assert.equal((await get('/products/1')).status, 200) // half-open, percobaan berhasil
    await sleep(60)
    assert.ok(
      logs.some(
        (e) =>
          e.msg === 'circuit breaker berpindah keadaan' &&
          e.upstream === 'product-service' &&
          e.to === 'closed' &&
          e.level === 'info',
      ),
    )
  })

  it('monitor --once berjalan, dan kode keluarnya 1 karena ada peringatan', async () => {
    // spawn async (bukan spawnSync): gateway dan service palsu hidup di proses yang sama dengan uji ini.
    const { code, out } = await new Promise((resolve) => {
      const p = spawn(process.execPath, ['tools/monitor.js', '--once', '--interval', '200'], {
        env: {
          ...process.env,
          GATEWAY_URL: base,
          PRODUCT_URL: `http://127.0.0.1:${P.product}`,
          REVIEW_URL: `http://127.0.0.1:${P.review}`,
          CART_URL: `http://127.0.0.1:${P.cart}`,
          ORDER_URL: `http://127.0.0.1:${P.order}`,
        },
      })
      let text = ''
      p.stdout.on('data', (c) => (text += c))
      p.on('close', (exitCode) => resolve({ code: exitCode, out: text }))
    })
    assert.match(out, /gateway: up/)
    assert.match(out, /cart-service +tidak menjawab/) // cart dan order sengaja tidak dijalankan di uji ini
    assert.equal(code, 1)
  })
})
