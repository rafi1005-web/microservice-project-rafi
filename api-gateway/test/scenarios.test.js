// test/scenarios.test.js
// Menjalankan gateway sungguhan sebagai proses anak, lengkap dengan stubs dan chaos.
// Setiap uji mendapat gateway baru, supaya keadaan breaker dan cadangan tidak terbawa.
// Angka waktu sengaja diperkecil lewat environment variable supaya uji cepat selesai.
//
// Port yang dipakai: gateway 18080, stubs 4000 dan 4002, chaos 4100 dan 4102.
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { after, before, beforeEach, describe, it } from 'node:test'
import { fileURLToPath } from 'node:url'
import { createChaos } from '../tools/chaos.js'
import { startStubs } from '../tools/stubs.js'

const GATEWAY_PORT = 18080
const BASE = `http://localhost:${GATEWAY_PORT}`
const root = fileURLToPath(new URL('..', import.meta.url))

const productChaos = createChaos({ target: 'http://localhost:4000', port: 4100 })
const reviewChaos = createChaos({ target: 'http://localhost:4002', port: 4102 })
let stubs

before(async () => {
  stubs = startStubs({ productPort: 4000, reviewPort: 4002 })
  await productChaos.start()
  await reviewChaos.start()
})

after(async () => {
  await productChaos.stop()
  await reviewChaos.stop()
  await stubs.stop()
})

beforeEach(() => {
  productChaos.set({ mode: 'ok' })
  reviewChaos.set({ mode: 'ok' })
})

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

async function request(path, { headers, method = 'GET', body } = {}) {
  const started = Date.now()
  const res = await fetch(BASE + path, {
    method,
    headers: { ...(body ? { 'Content-Type': 'application/json' } : {}), ...headers },
    body: body ? JSON.stringify(body) : undefined,
  })
  const text = await res.text()
  let json = null
  try {
    json = JSON.parse(text)
  } catch {
    // bukan JSON
  }
  return { status: res.status, headers: res.headers, body: json, ms: Date.now() - started }
}

// Menjalankan gateway baru, memberi fungsi uji, lalu mematikannya.
async function withGateway(fn, env = {}) {
  const child = spawn(process.execPath, ['index.js'], {
    cwd: root,
    stdio: 'ignore',
    env: {
      ...process.env,
      PORT: String(GATEWAY_PORT),
      JWT_SECRET: 'rahasia-uji',
      PRODUCT_URL: 'http://localhost:4100',
      REVIEW_URL: 'http://localhost:4102',
      CART_URL: 'http://localhost:4001',
      ORDER_URL: 'http://localhost:4003',
      PROXY_TIMEOUT_MS: '500',
      UPSTREAM_TIMEOUT_MS: '200',
      UPSTREAM_RETRIES: '2',
      RETRY_BASE_MS: '10',
      RETRY_CAP_MS: '50',
      REQUEST_BUDGET_MS: '1500',
      BREAKER_THRESHOLD: '3',
      BREAKER_RESET_MS: '700',
      ...env,
    },
  })
  const exited = new Promise((resolve) => child.once('exit', resolve))

  try {
    let ready = false
    for (let i = 0; i < 300 && !ready; i++) {
      try {
        await fetch(`${BASE}/tidak-ada`)
        ready = true
      } catch {
        await sleep(50)
      }
    }
    assert.ok(ready, 'gateway tidak mau menyala')
    return await fn({ get: (path, options) => request(path, options), request })
  } finally {
    child.kill()
    await exited
  }
}

describe('keadaan normal', () => {
  it('meneruskan request ke product-service', () =>
    withGateway(async (api) => {
      const res = await api.get('/products/1')
      assert.equal(res.status, 200)
      assert.equal(res.body.data.name, 'Kopi Arabika 250g')
    }))

  it('/catalog menggabungkan produk dan rating', () =>
    withGateway(async (api) => {
      const res = await api.get('/catalog')
      assert.equal(res.status, 200)
      assert.equal(res.body.data.length, 3)
      assert.equal(res.body.data[0].rating.total_reviews, 2)
      assert.deepEqual(res.body.meta, { stale: false, degraded: [] })
    }))
})

describe('timeout di proxy', () => {
  it('menjawab 504 mendekati batas timeout, bukan selama jeda service', () =>
    withGateway(async (api) => {
      productChaos.set({ mode: 'slow', delayMs: 3000 })
      const res = await api.get('/products/1')
      assert.equal(res.status, 504)
      assert.match(res.body.message, /terlalu lama menjawab/)
      assert.ok(res.ms >= 450 && res.ms < 1500, `waktu ${res.ms} ms`)
    }))

  it('koneksi diputus dijawab 502 dengan cepat', () =>
    withGateway(async (api) => {
      productChaos.set({ mode: 'drop' })
      const res = await api.get('/products/1')
      assert.equal(res.status, 502)
      assert.match(res.body.message, /sedang bermasalah/)
      assert.ok(res.ms < 400, `waktu ${res.ms} ms`)
    }))

  it('service yang tidak mendengarkan dijawab 502', () =>
    withGateway(async (api) => {
      // cart-service (port 4001) memang tidak dijalankan. Token admin dibuat lewat login.
      const login = await api.request('/auth/login', {
        method: 'POST',
        body: { username: 'admin', password: 'rahasia123' },
      })
      const res = await api.get('/carts/1', { headers: { Authorization: `Bearer ${login.body.data.token}` } })
      assert.equal(res.status, 502)
      assert.match(res.body.message, /cart-service/)
    }))
})

describe('retry di /catalog', () => {
  it('pulih dari kegagalan sementara tanpa terlihat pengguna', () =>
    withGateway(async (api) => {
      reviewChaos.set({ mode: 'failFirst', count: 2, status: 503 })
      const res = await api.get('/catalog')
      assert.equal(res.status, 200)
      assert.ok(res.body.data.every((p) => p.rating !== null))
      assert.equal(reviewChaos.hits(), 5) // 3 produk + 2 pengulangan
    }))

  it('tidak mengulang status 500', () =>
    withGateway(async (api) => {
      reviewChaos.set({ mode: 'fail', status: 500 })
      const res = await api.get('/catalog')
      assert.equal(res.status, 200)
      assert.deepEqual(res.body.meta.degraded, ['review-service'])
      assert.equal(reviewChaos.hits(), 3) // tiga produk, tanpa pengulangan
    }))

  it('menghormati Retry-After dari service', () =>
    withGateway(async (api) => {
      reviewChaos.set({ mode: 'failFirst', count: 1, status: 429, retryAfter: 1 })
      const res = await api.get('/catalog')
      assert.equal(res.status, 200)
      assert.ok(res.body.data.every((p) => p.rating !== null))
      assert.ok(res.ms >= 950, `waktu ${res.ms} ms`)
    }))
})

describe('circuit breaker', () => {
  it('terbuka setelah gagal berturut-turut, lalu menolak tanpa menyentuh service', () =>
    withGateway(async (api) => {
      productChaos.set({ mode: 'drop' })
      for (let i = 0; i < 3; i++) assert.equal((await api.get('/products/1')).status, 502)
      assert.equal(productChaos.hits(), 3)

      const res = await api.get('/products/1')
      assert.equal(res.status, 503)
      assert.ok(Number(res.headers.get('retry-after')) >= 1)
      assert.match(res.body.message, /sedang tidak tersedia/)

      for (let i = 0; i < 5; i++) await api.get('/products/1')
      assert.equal(productChaos.hits(), 3) // service tidak disentuh lagi
    }))

  it('jawaban 404 tidak membuka breaker', () =>
    withGateway(async (api) => {
      for (let i = 0; i < 8; i++) assert.equal((await api.get('/products/999')).status, 404)
      assert.equal((await api.get('/products/1')).status, 200)
    }))

  it('kembali closed setelah service pulih dan jeda lewat', () =>
    withGateway(async (api) => {
      productChaos.set({ mode: 'drop' })
      for (let i = 0; i < 3; i++) await api.get('/products/1')
      assert.equal((await api.get('/products/1')).status, 503)

      productChaos.set({ mode: 'ok' })
      await sleep(800)
      assert.equal((await api.get('/products/1')).status, 200) // percobaan half-open
      assert.equal((await api.get('/products/1')).status, 200) // sudah closed
    }))

  it('/catalog: breaker membatasi panggilan ke review-service', () =>
    withGateway(async (api) => {
      reviewChaos.set({ mode: 'fail', status: 503 })
      const first = await api.get('/catalog')
      assert.equal(first.status, 200)
      assert.deepEqual(first.body.meta.degraded, ['review-service'])
      await sleep(300)
      // Tanpa breaker ada 9 panggilan (3 produk x 3 percobaan). Jumlah pastinya bergantung
      // pada urutan jawaban, tetapi breaker harus membuatnya jauh lebih sedikit.
      const afterFirst = reviewChaos.hits()
      assert.ok(afterFirst >= 3 && afterFirst < 9, `hits ${afterFirst}`)

      const second = await api.get('/catalog')
      assert.equal(second.status, 200)
      assert.equal(reviewChaos.hits(), afterFirst) // tidak bertambah selama breaker terbuka
    }, { BREAKER_RESET_MS: '5000' }))

  it('/health/circuits hanya untuk admin dan menampilkan keadaan breaker', () =>
    withGateway(async (api) => {
      assert.equal((await api.get('/health/circuits')).status, 401)

      productChaos.set({ mode: 'drop' })
      for (let i = 0; i < 3; i++) await api.get('/products/1')

      const login = await api.request('/auth/login', {
        method: 'POST',
        body: { username: 'admin', password: 'rahasia123' },
      })
      const res = await api.get('/health/circuits', {
        headers: { Authorization: `Bearer ${login.body.data.token}` },
      })
      assert.equal(res.status, 200)
      assert.equal(res.body.data.length, 4)
      const product = res.body.data.find((item) => item.name === 'product-service')
      assert.equal(product.state, 'open')
      const review = res.body.data.find((item) => item.name === 'review-service')
      assert.equal(review.state, 'closed')
    }))
})

describe('fallback', () => {
  it('produk tetap tampil tanpa rating kalau review-service lambat', () =>
    withGateway(async (api) => {
      reviewChaos.set({ mode: 'slow', delayMs: 2000 })
      const res = await api.get('/catalog')
      assert.equal(res.status, 200)
      assert.ok(res.body.data.every((p) => p.rating === null))
      assert.deepEqual(res.body.meta.degraded, ['review-service'])
    }))

  it('memakai cadangan (stale) kalau product-service mati', () =>
    withGateway(async (api) => {
      assert.equal((await api.get('/catalog')).status, 200) // mengisi cadangan
      productChaos.set({ mode: 'drop' })
      const res = await api.get('/catalog')
      assert.equal(res.status, 200)
      assert.equal(res.headers.get('x-cache'), 'stale')
      assert.equal(res.body.meta.stale, true)
      assert.equal(res.body.data.length, 3)
    }))

  it('tanpa cadangan, product-service mati tetap menghasilkan error', () =>
    withGateway(async (api) => {
      productChaos.set({ mode: 'drop' })
      const res = await api.get('/catalog')
      assert.equal(res.status, 502)
    }))

  it('cadangan yang terlalu tua tidak dipakai', () =>
    withGateway(
      async (api) => {
        assert.equal((await api.get('/catalog')).status, 200)
        await sleep(300)
        productChaos.set({ mode: 'drop' })
        assert.equal((await api.get('/catalog')).status, 502)
      },
      { STALE_MAX_MS: '200' },
    ))
})
