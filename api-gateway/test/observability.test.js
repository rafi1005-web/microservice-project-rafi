// test/observability.test.js
import { describe, it, before, after, beforeEach } from 'node:test'
import assert from 'node:assert/strict'
import http from 'node:http'
import { spawn } from 'node:child_process'
import { createLogger, sanitize } from '../logger.js'
import { getContext, propagationHeaders, requestContext } from '../context.js'
import { createRegistry, quantile, routeLabel } from '../metrics.js'
import { createBreaker, retry } from '../resilience.js'
import { collect, evaluate, format, limits, windowOf } from '../tools/monitor.js'

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

// ---------------------------------------------------------------------------
// 1. logger (6 uji)
// ---------------------------------------------------------------------------
describe('logger', () => {
  it('menulis satu baris JSON yang valid dengan time, level, msg, dan field tetap', () => {
    const lines = []
    const log = createLogger({ service: 'gateway' }, { level: 'info', write: (l) => lines.push(l) })
    log.info('request selesai', { status: 200, ms: 12 })

    assert.equal(lines.length, 1)
    assert.ok(!lines[0].includes('\n'))
    const entry = JSON.parse(lines[0])
    assert.ok(!Number.isNaN(Date.parse(entry.time)))
    assert.equal(entry.level, 'info')
    assert.equal(entry.msg, 'request selesai')
    assert.equal(entry.service, 'gateway')
    assert.equal(entry.status, 200)
    assert.equal(entry.ms, 12)
  })

  it('tidak menulis log di bawah batas level', () => {
    const lines = []
    const log = createLogger({ service: 'gateway' }, { level: 'warn', write: (l) => lines.push(l) })
    log.debug('tidak tampil')
    log.info('juga tidak tampil')
    log.warn('tampil')
    log.error('juga tampil')

    assert.equal(lines.length, 2)
    assert.equal(JSON.parse(lines[0]).level, 'warn')
    assert.equal(JSON.parse(lines[1]).level, 'error')
  })

  it('menyembunyikan field rahasia pada tingkat pertama', () => {
    const clean = sanitize({
      userId: 1,
      password: 'rahasia',
      authorization: 'Bearer abc',
      token: 'jwt-123',
      secret: 's',
      cookie: 'c',
      api_key: 'k',
      'api-key': 'k2',
    })
    assert.equal(clean.userId, 1)
    for (const key of ['password', 'authorization', 'token', 'secret', 'cookie', 'api_key', 'api-key']) {
      assert.equal(clean[key], '[disembunyikan]')
    }
  })

  it('mengubah objek Error menjadi { name, message, code }', () => {
    const lines = []
    const log = createLogger({ service: 'gateway' }, { level: 'info', write: (l) => lines.push(l) })
    const err = new Error('koneksi putus')
    err.code = 'ECONNRESET'
    log.error('gagal', { error: err })

    const entry = JSON.parse(lines[0])
    assert.deepEqual(entry.error, { name: 'Error', message: 'koneksi putus', code: 'ECONNRESET' })
  })

  it('child logger mewarisi field tetap dan memperbolehkan override oleh pemanggil', () => {
    const lines = []
    const root = createLogger({ service: 'gateway' }, { level: 'info', write: (l) => lines.push(l) })
    const child = root.child({ module: 'catalog' })
    child.info('uji', { module: 'override' })

    const entry = JSON.parse(lines[0])
    assert.equal(entry.service, 'gateway')
    assert.equal(entry.module, 'override')
  })

  it('otomatis menyertakan requestId dari AsyncLocalStorage jika berada dalam requestContext', () => {
    const lines = []
    const log = createLogger({ service: 'gateway' }, { level: 'info', write: (l) => lines.push(l) })
    const req = { get: () => 'req-logger-123' }
    const res = { set: () => {} }

    requestContext(req, res, () => {
      log.warn('kejadian dalam konteks')
    })

    const entry = JSON.parse(lines[0])
    assert.equal(entry.requestId, 'req-logger-123')
  })
})

// ---------------------------------------------------------------------------
// 2. context dan request ID (5 uji)
// ---------------------------------------------------------------------------
describe('context dan request ID', () => {
  it('menerima X-Request-Id yang bentuknya wajar dan mengembalikannya di header response', () => {
    const headers = {}
    const req = { get: (name) => (name.toLowerCase() === 'x-request-id' ? 'pesanan-gagal-0042' : undefined) }
    const res = { set: (k, v) => (headers[k] = v) }

    let inside
    requestContext(req, res, () => {
      inside = getContext()
    })

    assert.equal(req.id, 'pesanan-gagal-0042')
    assert.equal(headers['X-Request-Id'], 'pesanan-gagal-0042')
    assert.deepEqual(inside, { requestId: 'pesanan-gagal-0042' })
  })

  it('membuat UUID baru jika header tidak ada atau mengandung karakter tidak wajar', () => {
    const badInputs = [undefined, '', 'pendek', 'baris\nbaru-injeksi', 'x'.repeat(65), 'spasi tidak boleh']
    for (const bad of badInputs) {
      const headers = {}
      const req = { get: () => bad }
      const res = { set: (k, v) => (headers[k] = v) }
      requestContext(req, res, () => {})
      assert.match(req.id, /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i)
      assert.equal(headers['X-Request-Id'], req.id)
    }
  })

  it('mempertahankan konteks setelah operasi await', async () => {
    const req = { get: () => 'async-id-0001' }
    const res = { set: () => {} }
    let afterAwait
    await new Promise((resolve) => {
      requestContext(req, res, async () => {
        await sleep(15)
        afterAwait = getContext().requestId
        resolve()
      })
    })
    assert.equal(afterAwait, 'async-id-0001')
  })

  it('dua request yang berjalan bersamaan tidak saling menukar ID', async () => {
    const runReq = (id, delay) =>
      new Promise((resolve) => {
        const req = { get: () => id }
        const res = { set: () => {} }
        requestContext(req, res, async () => {
          await sleep(delay)
          resolve(getContext().requestId)
        })
      })

    const [a, b] = await Promise.all([runReq('request-satu-1111', 30), runReq('request-dua-2222', 10)])
    assert.equal(a, 'request-satu-1111')
    assert.equal(b, 'request-dua-2222')
  })

  it('propagationHeaders mengembalikan header saat di dalam request dan objek kosong di luar request', () => {
    assert.deepEqual(propagationHeaders(), {})
    let inside
    requestContext({ get: () => 'prop-id-9999' }, { set: () => {} }, () => {
      inside = propagationHeaders()
    })
    assert.deepEqual(inside, { 'X-Request-Id': 'prop-id-9999' })
  })
})

// ---------------------------------------------------------------------------
// 3. metrics (7 uji)
// ---------------------------------------------------------------------------
describe('metrics', () => {
  it('counter menghitung per kombinasi label tanpa terpengaruh urutan kunci label', () => {
    const reg = createRegistry()
    const reqs = reg.counter('http_requests_total', 'Total request')
    reqs.inc({ method: 'GET', route: '/catalog' })
    reqs.inc({ route: '/catalog', method: 'GET' }, 2)
    reqs.inc({ method: 'POST', route: '/auth/login' })

    const entries = reqs.entries()
    assert.equal(entries.length, 2)
    assert.equal(entries[0].value, 3)
    assert.equal(entries[1].value, 1)
  })

  it('gauge mendukung inc, dec, set, dan fungsi collect dinamis', () => {
    const reg = createRegistry()
    const g = reg.gauge('inflight', 'Sedang diproses')
    g.inc()
    g.inc(2)
    g.dec()
    assert.equal(g.entries()[0].value, 2)
    g.set(10)
    assert.equal(g.entries()[0].value, 10)

    let current = 5
    const dyn = reg.gauge('dynamic', 'Dinamis', () => [{ labels: { svc: 'a' }, value: current }])
    assert.equal(dyn.entries()[0].value, 5)
    current = 9
    assert.equal(dyn.entries()[0].value, 9)
  })

  it('histogram menghasilkan bucket kumulatif yang valid dan +Inf sama dengan _count', () => {
    const reg = createRegistry()
    const h = reg.histogram('durasi', 'Lama', [0.1, 0.5, 1])
    h.observe({ route: '/a' }, 0.05)
    h.observe({ route: '/a' }, 0.2)
    h.observe({ route: '/a' }, 2.0)

    const [entry] = h.entries()
    assert.deepEqual(
      entry.buckets.map((b) => [b.le, b.count]),
      [
        [0.1, 1],
        [0.5, 2],
        [1, 2],
        [Infinity, 3],
      ],
    )
    assert.equal(entry.count, 3)
    assert.equal(entry.buckets.at(-1).count, entry.count)
    const rendered = reg.render()
    assert.ok(rendered.includes('durasi_bucket{route="/a",le="+Inf"} 3'))
    assert.ok(rendered.includes('durasi_sum{route="/a"} 2.25'))
    assert.ok(rendered.includes('durasi_count{route="/a"} 3'))
  })

  it('render meng-escape tanda kutip, backslash, dan baris baru pada label', () => {
    const reg = createRegistry()
    const c = reg.counter('escaped_total', 'Uji\nescape\\help')
    c.inc({ note: 'a"b\\c\nd' })
    const out = reg.render()
    assert.ok(out.includes('# HELP escaped_total Uji\\nescape\\\\help'))
    assert.ok(out.includes('escaped_total{note="a\\"b\\\\c\\nd"} 1'))
  })

  it('routeLabel menormalkan angka menjadi :id dan menggabung path asing menjadi other', () => {
    assert.equal(routeLabel('/products/123'), '/products/:id')
    assert.equal(routeLabel('/orders/42/pay'), '/orders/:id/pay')
    assert.equal(routeLabel('/reviews/product/7'), '/reviews/product/:id')
    assert.equal(routeLabel('/acak-83fh2'), 'other')
    assert.equal(routeLabel('/products/abc'), 'other')
  })

  it('quantile cocok dengan perhitungan interpolasi linear manual', () => {
    const buckets = [
      { le: 0.1, count: 85 },
      { le: 0.25, count: 95 },
      { le: 0.5, count: 98 },
      { le: Infinity, count: 100 },
    ]
    assert.equal(quantile(0.95, buckets), 0.25)
    assert.ok(Math.abs(quantile(0.9, buckets) - 0.175) < 1e-9)
    assert.equal(quantile(0.95, [{ le: 0.1, count: 0 }, { le: Infinity, count: 0 }]), null)
  })

  it('quantile mengembalikan batas terbesar ketika persentil jatuh di bucket +Inf', () => {
    const buckets = [
      { le: 0.5, count: 5 },
      { le: 1, count: 8 },
      { le: Infinity, count: 10 },
    ]
    assert.equal(quantile(0.95, buckets), 1)
  })
})

// ---------------------------------------------------------------------------
// 4. hook resilience (5 uji)
// ---------------------------------------------------------------------------
describe('hook resilience', () => {
  it('onRetry dipanggil sebelum menunggu dengan attempt, delayMs, dan error', async () => {
    const events = []
    let calls = 0
    await retry(
      async () => {
        calls++
        if (calls < 3) throw new Error(`err-${calls}`)
        return 'ok'
      },
      {
        retries: 3,
        baseMs: 20,
        capMs: 100,
        random: () => 0.5,
        wait: async () => {},
        onRetry: (event) => events.push({ attempt: event.attempt, delayMs: event.delayMs, msg: event.error.message }),
      },
    )
    assert.deepEqual(events, [
      { attempt: 1, delayMs: 10, msg: 'err-1' },
      { attempt: 2, delayMs: 20, msg: 'err-2' },
    ])
  })

  it('onRetry tidak dipanggil jika shouldRetry false atau budget habis', async () => {
    const events = []
    let t = 0
    await assert.rejects(() =>
      retry(
        async () => {
          t += 90
          throw new Error('lambat')
        },
        {
          retries: 2,
          baseMs: 50,
          capMs: 50,
          budgetMs: 100,
          random: () => 0.5,
          now: () => t,
          wait: async () => {},
          onRetry: (e) => events.push(e),
        },
      ),
    )
    assert.equal(events.length, 0)
  })

  it('onStateChange melaporkan perpindahan closed -> open -> half-open -> closed', async () => {
    let t = 0
    const transitions = []
    const breaker = createBreaker({
      name: 'review-service',
      failureThreshold: 2,
      resetMs: 500,
      now: () => t,
      onStateChange: (e) => transitions.push(e),
    })

    for (let i = 0; i < 2; i++) {
      await assert.rejects(() => breaker.execute(async () => { throw new Error('down') }))
    }
    t = 500
    await breaker.execute(async () => 'pulih')

    assert.deepEqual(transitions, [
      { name: 'review-service', from: 'closed', to: 'open' },
      { name: 'review-service', from: 'open', to: 'half-open' },
      { name: 'review-service', from: 'half-open', to: 'closed' },
    ])
  })

  it('onStateChange tidak dipanggil pada perpindahan yang tidak mengubah keadaan', async () => {
    const transitions = []
    const breaker = createBreaker({
      name: 'product-service',
      onStateChange: (e) => transitions.push(e),
    })
    await breaker.execute(async () => 'ok')
    await breaker.execute(async () => 'ok')
    assert.equal(transitions.length, 0)
  })

  it('snapshot di dalam onStateChange sudah memuat state yang baru', async () => {
    let seenState
    const breaker = createBreaker({
      name: 'order-service',
      failureThreshold: 1,
      onStateChange: ({ to }) => {
        seenState = { to, snap: breaker.snapshot().state }
      },
    })
    await assert.rejects(() => breaker.execute(async () => { throw new Error('boom') }))
    assert.deepEqual(seenState, { to: 'open', snap: 'open' })
  })
})

// ---------------------------------------------------------------------------
// 5. monitor (7 uji)
// ---------------------------------------------------------------------------
describe('monitor', () => {
  const BUCKET_LIMITS = [0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5]
  const slow = (n, value) => new Array(n).fill(value)

  function statsOf(durations, serverErrors) {
    const counts = new Array(BUCKET_LIMITS.length + 1).fill(0)
    for (const d of durations) {
      const idx = BUCKET_LIMITS.findIndex((limit) => d <= limit)
      counts[idx === -1 ? BUCKET_LIMITS.length : idx]++
    }
    let running = 0
    const buckets = [...BUCKET_LIMITS, '+Inf'].map((le, i) => ({ le, count: (running += counts[i]) }))
    return {
      uptimeSeconds: 10,
      inflight: 0,
      requests: { total: durations.length, serverErrors },
      latency: { p50Ms: 0, p95Ms: 0, buckets },
    }
  }

  it('dengan pembacaan sebelumnya, hanya menghitung selisihnya', () => {
    const before = statsOf(slow(100, 0.03), 0)
    const after = statsOf([...slow(100, 0.03), ...slow(10, 0.8)], 4)
    const window = windowOf(before, after, 5)
    assert.equal(window.requests, 10)
    assert.equal(window.serverErrors, 4)
    assert.equal(window.perSecond, 2)
    assert.ok(window.p95Ms > 500, `p95 ${window.p95Ms}`)
  })

  it('mendeteksi restart gateway ketika total request mengecil dan mulai dari awal', () => {
    const before = statsOf(slow(50, 0.02), 5)
    const after = statsOf(slow(8, 0.02), 1)
    const window = windowOf(before, after, 3)
    assert.equal(window.requests, 8)
    assert.equal(window.serverErrors, 1)
    assert.equal(window.perSecond, null)
  })

  it('evaluate memberi peringatan jika gateway tidak bisa dihubungi', () => {
    const warnings = evaluate({
      gateway: { up: false, stats: null, circuits: [] },
      services: [],
      window: { requests: 0, serverErrors: 0, errorRate: 0, p95Ms: null },
    })
    assert.equal(warnings.length, 1)
    assert.match(warnings[0], /gateway/)
  })

  it('evaluate memberi peringatan untuk service yang tidak menjawab /health dan breaker yang tidak closed', () => {
    const warnings = evaluate({
      gateway: {
        up: true,
        stats: { inflight: 0, uptimeSeconds: 5 },
        circuits: [
          { name: 'product-service', state: 'closed', failures: 0, retryAfterMs: 0 },
          { name: 'review-service', state: 'open', failures: 5, retryAfterMs: 4000 },
        ],
      },
      services: [
        { name: 'product-service', up: true, ms: 2 },
        { name: 'review-service', up: false, ms: null },
      ],
      window: { requests: 2, serverErrors: 0, perSecond: 1, errorRate: 0, p95Ms: 10 },
    })
    assert.equal(warnings.length, 2)
    assert.match(warnings[0], /review-service tidak menjawab \/health/)
    assert.match(warnings[1], /circuit breaker review-service sedang open/)
  })

  it('evaluate mengabaikan errorRate jika jumlah request di bawah minRequests', () => {
    const warnings = evaluate({
      gateway: { up: true, stats: { inflight: 0, uptimeSeconds: 5 }, circuits: [] },
      services: [],
      window: { requests: limits.minRequests - 1, serverErrors: 5, errorRate: 0.5, p95Ms: 20 },
    })
    assert.deepEqual(warnings, [])
  })

  it('evaluate memberi peringatan ketika errorRate dan p95Ms melewati batas', () => {
    const warnings = evaluate({
      gateway: { up: true, stats: { inflight: 0, uptimeSeconds: 5 }, circuits: [] },
      services: [],
      window: { requests: 20, serverErrors: 4, errorRate: 0.2, p95Ms: limits.p95Ms + 500 },
    })
    assert.equal(warnings.length, 2)
    assert.match(warnings[0], /20\.0% request berakhir 5xx/)
    assert.match(warnings[1], /p95 1500 ms/)
  })

  it('collect tetap membaca service lain walaupun satu sumber gagal dan format mencetak ringkasan', async () => {
    const healthySvc = http.createServer((req, res) => {
      res.writeHead(200, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify({ status: 'ok' }))
    })
    await new Promise((r) => healthySvc.listen(0, '127.0.0.1', r))
    const healthyPort = healthySvc.address().port
    const deadPort = healthyPort + 10000

    try {
      const reading = await collect({
        gatewayUrl: 'http://127.0.0.1:1',
        services: [
          { name: 'product-service', url: `http://127.0.0.1:${healthyPort}` },
          { name: 'review-service', url: `http://127.0.0.1:${deadPort}` },
        ],
        getJson: async (path) => {
          if (path === '/health/stats') return { data: statsOf(slow(5, 0.02), 0) }
          return { data: [{ name: 'product-service', state: 'closed', failures: 0, retryAfterMs: 0 }] }
        },
        previous: null,
        seconds: 0,
      })
      assert.equal(reading.gateway.up, true)
      assert.equal(reading.services[0].up, true)
      assert.equal(reading.services[1].up, false)
      const text = format(reading)
      assert.ok(text.includes('product-service'))
      assert.ok(text.includes('review-service tidak menjawab /health'))
    } finally {
      await new Promise((r) => healthySvc.close(r))
    }
  })
})

// ---------------------------------------------------------------------------
// 6. gateway sungguhan (14 uji)
// ---------------------------------------------------------------------------
describe('gateway sungguhan', () => {
  let PORT
  let PORTS
  let gatewayProc
  let rawOutput = ''
  let logs = []
  const tokens = {}
  const services = {}

  async function freePort() {
    return new Promise((resolve, reject) => {
      const srv = http.createServer()
      srv.listen(0, '127.0.0.1', () => {
        const { port } = srv.address()
        srv.close(() => resolve(port))
      })
      srv.on('error', reject)
    })
  }

  function makeFakeService(name, defaultResponder) {
    const state = { seen: [], mode: 'ok', delayMs: 0, failFirst: 0, hits: 0 }
    const server = http.createServer(async (req, res) => {
      if (req.url === '/health') {
        if (state.mode === 'fail') {
          res.writeHead(503)
          return res.end()
        }
        res.writeHead(200, { 'Content-Type': 'application/json' })
        return res.end(JSON.stringify({ status: 'ok', service: name }))
      }

      state.seen.push({ url: req.url, requestId: req.headers['x-request-id'] })
      state.hits++

      if (state.mode === 'fail') {
        res.writeHead(503, { 'Content-Type': 'application/json' })
        return res.end(JSON.stringify({ message: 'gagal' }))
      }
      if (state.mode === 'failFirst' && state.hits <= state.failFirst) {
        res.writeHead(503, { 'Content-Type': 'application/json' })
        return res.end(JSON.stringify({ message: 'gagal sementara' }))
      }
      if (state.mode === 'slow') {
        await sleep(state.delayMs)
        if (res.destroyed) return
      }
      defaultResponder(req, res)
    })

    return {
      server,
      get seen() {
        return state.seen
      },
      reset() {
        state.seen = []
        state.mode = 'ok'
        state.delayMs = 0
        state.failFirst = 0
        state.hits = 0
      },
      setMode(next) {
        Object.assign(state, next)
        state.hits = 0
      },
    }
  }

  async function get(path, { id, as, headers = {} } = {}) {
    const reqHeaders = { ...headers }
    if (id) reqHeaders['X-Request-Id'] = id
    if (as) {
      tokens[as] ??= await login(as)
      reqHeaders.Authorization = `Bearer ${tokens[as]}`
    }
    const res = await fetch(`http://127.0.0.1:${PORT}${path}`, { headers: reqHeaders })
    const text = await res.text()
    let body = null
    try {
      body = JSON.parse(text)
    } catch {}
    return { status: res.status, headers: res.headers, text, body }
  }

  async function login(username, password = 'rahasia123') {
    const res = await fetch(`http://127.0.0.1:${PORT}/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username, password }),
    })
    if (!res.ok) return undefined
    return (await res.json()).data.token
  }

  async function logsOf(id) {
    await sleep(40)
    return logs.filter((entry) => entry.requestId === id)
  }

  function parseMetrics(text) {
    const samples = []
    for (const line of text.split('\n')) {
      if (!line || line.startsWith('#')) continue
      const match = /^([a-zA-Z_:][a-zA-Z0-9_:]*)(?:\{([^}]*)\})?\s+([^\s]+)$/.exec(line)
      if (!match) continue
      const [, name, labelStr = '', rawVal] = match
      const labels = {}
      if (labelStr) {
        const re = /([a-zA-Z_][a-zA-Z0-9_]*)="((?:\\.|[^"\\])*)"/g
        let m
        while ((m = re.exec(labelStr)) !== null) {
          labels[m[1]] = m[2].replace(/\\"/g, '"').replace(/\\n/g, '\n').replace(/\\\\/g, '\\')
        }
      }
      samples.push({ name, labels, value: Number(rawVal) })
    }
    return { samples }
  }

  before(async () => {
    PORT = await freePort()
    PORTS = {
      product: await freePort(),
      review: await freePort(),
      cart: await freePort(),
      order: await freePort(),
    }

    const products = [
      { id: 1, name: 'Kopi Arabika 250g', price: '45000.00' },
      { id: 2, name: 'Teh Hijau 100g', price: '25000.00' },
      { id: 3, name: 'Gula Aren 500g', price: '18000.00' },
    ]

    services.product = makeFakeService('product-service', (req, res) => {
      res.writeHead(200, { 'Content-Type': 'application/json' })
      if (req.url === '/products') return res.end(JSON.stringify({ message: 'Berhasil', data: products }))
      res.end(JSON.stringify({ message: 'Berhasil', data: products[0] }))
    })
    services.review = makeFakeService('review-service', (req, res) => {
      res.writeHead(200, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify({ message: 'Berhasil', data: { summary: { average_rating: 4.5, total_reviews: 2 }, reviews: [] } }))
    })
    services.cart = makeFakeService('cart-service', (req, res) => {
      res.writeHead(200, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify({ ok: true }))
    })
    services.order = makeFakeService('order-service', (req, res) => {
      res.writeHead(200, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify({ ok: true }))
    })

    await Promise.all([
      new Promise((r) => services.product.server.listen(PORTS.product, '127.0.0.1', r)),
      new Promise((r) => services.review.server.listen(PORTS.review, '127.0.0.1', r)),
      new Promise((r) => services.cart.server.listen(PORTS.cart, '127.0.0.1', r)),
      new Promise((r) => services.order.server.listen(PORTS.order, '127.0.0.1', r)),
    ])

    const env = {
      PORT: String(PORT),
      JWT_SECRET: 'rahasia-khusus-untuk-pengujian-saja-1234567890',
      PRODUCT_URL: `http://127.0.0.1:${PORTS.product}`,
      REVIEW_URL: `http://127.0.0.1:${PORTS.review}`,
      CART_URL: `http://127.0.0.1:${PORTS.cart}`,
      ORDER_URL: `http://127.0.0.1:${PORTS.order}`,
      PROXY_TIMEOUT_MS: '350',
      UPSTREAM_TIMEOUT_MS: '300',
      RETRY_BASE_MS: '20',
      RETRY_CAP_MS: '100',
      BREAKER_THRESHOLD: '3',
      BREAKER_RESET_MS: '600',
      LOGIN_LIMIT: '1000',
      LOG_LEVEL: 'debug',
    }

    gatewayProc = spawn('node', ['index.js'], {
      cwd: new URL('..', import.meta.url),
      env: { ...process.env, ...env },
      stdio: ['ignore', 'pipe', 'pipe'],
    })

    let buffer = ''
    gatewayProc.stdout.on('data', (chunk) => {
      const text = chunk.toString()
      rawOutput += text
      buffer += text
      const parts = buffer.split('\n')
      buffer = parts.pop()
      for (const line of parts) {
        if (!line.trim()) continue
        try {
          logs.push(JSON.parse(line))
        } catch {}
      }
    })

    for (let i = 0; i < 40; i++) {
      try {
        const res = await fetch(`http://127.0.0.1:${PORT}/products`)
        if (res.ok) break
      } catch {}
      await sleep(50)
    }
  })

  after(async () => {
    gatewayProc?.kill()
    await Promise.all(Object.values(services).map((s) => new Promise((r) => s.server.close(r))))
  })

  beforeEach(async () => {
    for (const s of Object.values(services)) s.reset()
    await sleep(650)
  })

  it('ID dari client dikembalikan, dicatat di log, dan sampai ke service lewat proxy', async () => {
    const res = await get('/products/1', { id: 'uji-proxy-0001' })
    assert.equal(res.status, 200)
    assert.equal(res.headers.get('x-request-id'), 'uji-proxy-0001')
    assert.deepEqual(services.product.seen, [{ url: '/products/1', requestId: 'uji-proxy-0001' }])

    const entries = await logsOf('uji-proxy-0001')
    const access = entries.find((entry) => entry.msg === 'request selesai')
    assert.equal(access.path, '/products/1')
    assert.equal(access.status, 200)
    assert.equal(access.service, 'gateway')
    assert.equal(typeof access.ms, 'number')
  })

  it('membuat UUID baru ketika client tidak mengirim ID atau mengirim ID tidak valid', async () => {
    const res = await get('/products/2', { id: 'tidak valid!' })
    assert.equal(res.status, 200)
    const generated = res.headers.get('x-request-id')
    assert.match(generated, /^[0-9a-f-]{36}$/i)
    assert.equal(services.product.seen[0].requestId, generated)
  })

  it('meneruskan ID yang sama ke product-service dan semua review-service saat /catalog dipanggil', async () => {
    const res = await get('/catalog', { id: 'uji-katalog-0001' })
    assert.equal(res.status, 200)
    assert.deepEqual(services.product.seen, [{ url: '/products', requestId: 'uji-katalog-0001' }])
    assert.equal(services.review.seen.length, 3)
    for (const call of services.review.seen) {
      assert.equal(call.requestId, 'uji-katalog-0001')
    }
  })

  it('mengekspos header X-Request-Id di CORS untuk browser', async () => {
    const res = await get('/products', { headers: { Origin: 'http://localhost:5173' } })
    assert.equal(res.status, 200)
    assert.ok((res.headers.get('access-control-expose-headers') ?? '').toLowerCase().includes('x-request-id'))
  })

  it('log tidak memuat password maupun token', async () => {
    const wrong = await login('budi', 'password-yang-salah-123')
    assert.equal(wrong, undefined)
    const token = await login('budi')
    await get('/auth/me', { as: 'budi' })
    await sleep(60)

    assert.ok(logs.some((entry) => entry.msg === 'login gagal'))
    assert.ok(logs.some((entry) => entry.msg === 'login berhasil' && entry.userId === 1))
    assert.ok(!rawOutput.includes('rahasia123'))
    assert.ok(!rawOutput.includes('password-yang-salah-123'))
    assert.ok(!rawOutput.includes(token))
  })

  it('mencatat retry, perpindahan breaker, dan fallback di log lengkap dengan requestId', async () => {
    services.product.setMode({ mode: 'failFirst', failFirst: 2 })
    const resRetry = await get('/catalog', { id: 'uji-retry-0001' })
    assert.equal(resRetry.status, 200)
    const retryLogs = await logsOf('uji-retry-0001')
    assert.equal(retryLogs.filter((e) => e.msg === 'mengulang panggilan ke service').length, 2)

    services.review.setMode({ mode: 'fail' })
    const resDeg = await get('/catalog', { id: 'uji-degraded-001' })
    assert.equal(resDeg.status, 200)
    const degLogs = await logsOf('uji-degraded-001')
    assert.ok(degLogs.some((e) => e.msg === 'circuit breaker berpindah keadaan' && e.to === 'open'))
    assert.ok(degLogs.some((e) => e.msg === 'katalog dikirim tanpa rating' && e.level === 'warn'))
  })

  it('/metrics dan /health/stats menolak tanpa token (401) dan user biasa (403)', async () => {
    assert.equal((await get('/metrics')).status, 401)
    assert.equal((await get('/metrics', { as: 'budi' })).status, 403)
    assert.equal((await get('/health/stats')).status, 401)
    assert.equal((await get('/health/stats', { as: 'budi' })).status, 403)
  })

  it('/metrics mengembalikan format teks Prometheus yang lengkap untuk admin', async () => {
    await get('/products/1')
    const res = await get('/metrics', { as: 'admin' })
    assert.equal(res.status, 200)
    assert.ok((res.headers.get('content-type') ?? '').includes('text/plain'))
    const parsed = parseMetrics(res.text)
    const names = new Set(parsed.samples.map((s) => s.name))
    assert.ok(names.has('gateway_http_requests_total'))
    assert.ok(names.has('gateway_http_request_duration_seconds_bucket'))
    assert.ok(names.has('gateway_http_request_duration_seconds_count'))
    assert.ok(names.has('gateway_upstream_requests_total'))
    assert.ok(names.has('gateway_breaker_state'))
  })

  it('path karangan tidak menambah deret baru di metrics', async () => {
    for (let i = 0; i < 25; i++) await get(`/acak-${i}-${Math.random()}`)
    await sleep(60)
    const parsed = parseMetrics((await get('/metrics', { as: 'admin' })).text)
    const routes = new Set(parsed.samples.filter((s) => s.labels.route).map((s) => s.labels.route))
    assert.ok(routes.has('other'))
    assert.ok([...routes].every((route) => !route.includes('acak')))
    const other = parsed.samples.find(
      (s) => s.name === 'gateway_http_requests_total' && s.labels.route === 'other' && s.labels.status === '404',
    )
    assert.ok(other.value >= 25)
  })

  it('/health/stats mengembalikan ringkasan JSON dengan p50, p95, routes, dan upstreams', async () => {
    await get('/catalog')
    const res = await get('/health/stats', { as: 'admin' })
    assert.equal(res.status, 200)
    const data = res.body.data
    assert.equal(typeof data.uptimeSeconds, 'number')
    assert.ok(data.requests.total >= 1)
    assert.ok(Array.isArray(data.latency.buckets))
    assert.ok(data.routes.some((r) => r.route === '/catalog'))
    assert.ok(data.upstreams.some((u) => u.name === 'product-service'))
  })

  it('endpoint pemantauan dicatat pada level debug dan tidak dihitung dalam jumlah request', async () => {
    const before = (await get('/health/stats', { as: 'admin' })).body.data.requests.total
    await get('/metrics', { as: 'admin' })
    await get('/health/circuits', { as: 'admin' })
    const after = (await get('/health/stats', { as: 'admin' })).body.data.requests.total
    assert.equal(after, before)

    await sleep(40)
    const metricLogs = logs.filter((e) => e.msg === 'request selesai' && e.path === '/metrics')
    assert.ok(metricLogs.length > 0)
    assert.ok(metricLogs.every((e) => e.level === 'debug'))
  })

  it('penolakan circuit breaker di proxy tercatat di log dan dihitung sebagai outcome rejected', async () => {
    services.product.setMode({ mode: 'fail' })
    for (let i = 0; i < 3; i++) await get('/products/1')
    const rejected = await get('/products/1', { id: 'uji-tolak-proxy-1' })
    assert.equal(rejected.status, 503)

    const entries = await logsOf('uji-tolak-proxy-1')
    assert.ok(entries.some((e) => e.msg === 'request ditolak circuit breaker' && e.upstream === 'product-service'))
    const parsed = parseMetrics((await get('/metrics', { as: 'admin' })).text)
    const rejMetric = parsed.samples.find(
      (s) =>
        s.name === 'gateway_upstream_requests_total' &&
        s.labels.upstream === 'product-service' &&
        s.labels.outcome === 'rejected',
    )
    assert.ok(rejMetric && rejMetric.value >= 1)
  })

  it('tools/monitor.js --once keluar dengan kode 0 saat semua sehat (menggunakan spawn async)', async () => {
    await get('/catalog')
    const code = await new Promise((resolve) => {
      const child = spawn('node', ['tools/monitor.js', '--once', '--interval', '150'], {
        cwd: new URL('..', import.meta.url),
        env: {
          ...process.env,
          GATEWAY_URL: `http://127.0.0.1:${PORT}`,
          PRODUCT_URL: `http://127.0.0.1:${PORTS.product}`,
          REVIEW_URL: `http://127.0.0.1:${PORTS.review}`,
          CART_URL: `http://127.0.0.1:${PORTS.cart}`,
          ORDER_URL: `http://127.0.0.1:${PORTS.order}`,
          MONITOR_USER: 'admin',
          MONITOR_PASSWORD: 'rahasia123',
        },
        stdio: 'ignore',
      })
      child.on('exit', resolve)
    })
    assert.equal(code, 0)
  })

  it('tools/monitor.js --once keluar dengan kode 1 saat ada service yang gagal /health', async () => {
    services.review.setMode({ mode: 'fail' })
    const code = await new Promise((resolve) => {
      const child = spawn('node', ['tools/monitor.js', '--once', '--interval', '150'], {
        cwd: new URL('..', import.meta.url),
        env: {
          ...process.env,
          GATEWAY_URL: `http://127.0.0.1:${PORT}`,
          PRODUCT_URL: `http://127.0.0.1:${PORTS.product}`,
          REVIEW_URL: `http://127.0.0.1:${PORTS.review}`,
          CART_URL: `http://127.0.0.1:${PORTS.cart}`,
          ORDER_URL: `http://127.0.0.1:${PORTS.order}`,
          MONITOR_USER: 'admin',
          MONITOR_PASSWORD: 'rahasia123',
        },
        stdio: 'ignore',
      })
      child.on('exit', resolve)
    })
    assert.equal(code, 1)
  })
})
