// test/resilience.test.js
// Menguji backoffDelay, retry, dan createBreaker tanpa jaringan.
// Waktu dan keacakan diganti fungsi palsu, jadi uji tidak benar-benar menunggu.
import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { CircuitOpenError } from '../failures.js'
import { backoffDelay, createBreaker, retry } from '../resilience.js'

// Task yang gagal sebanyak n kali pertama, lalu berhasil.
function failing(n, makeError = () => new Error('gagal')) {
  let calls = 0
  return {
    task: async () => {
      calls++
      if (calls <= n) throw makeError()
      return 'ok'
    },
    calls: () => calls,
  }
}

const base = { retries: 2, baseMs: 100, capMs: 1000, random: () => 0.5, wait: async () => {} }

describe('backoffDelay', () => {
  it('batas atas naik dua kali lipat', () => {
    const opts = { baseMs: 100, capMs: 1000 }
    assert.equal(backoffDelay(0, opts, () => 0.5), 50)
    assert.equal(backoffDelay(1, opts, () => 0.5), 100)
    assert.equal(backoffDelay(2, opts, () => 0.5), 200)
    assert.equal(backoffDelay(3, opts, () => 0.5), 400)
  })

  it('dipotong oleh capMs', () => {
    assert.equal(backoffDelay(5, { baseMs: 100, capMs: 1000 }, () => 0.5), 500)
    assert.equal(backoffDelay(10, { baseMs: 100, capMs: 1000 }, () => 0.999), 999)
  })

  it('bisa bernilai nol dan tidak pernah mencapai batas atas', () => {
    const opts = { baseMs: 100, capMs: 1000 }
    assert.equal(backoffDelay(0, opts, () => 0), 0)
    assert.ok(backoffDelay(0, opts, () => 0.9999) < 100)
  })
})

describe('retry', () => {
  it('tidak mengulang kalau langsung berhasil', async () => {
    const { task, calls } = failing(0)
    assert.equal(await retry(task, base), 'ok')
    assert.equal(calls(), 1)
  })

  it('mengulang sampai berhasil', async () => {
    const { task, calls } = failing(2)
    assert.equal(await retry(task, base), 'ok')
    assert.equal(calls(), 3)
  })

  it('berhenti setelah jatah pengulangan habis dan melempar error terakhir', async () => {
    const { task, calls } = failing(10)
    await assert.rejects(retry(task, base), /gagal/)
    assert.equal(calls(), 3) // 1 percobaan + 2 pengulangan
  })

  it('tidak mengulang kalau shouldRetry menjawab false', async () => {
    const { task, calls } = failing(10)
    await assert.rejects(retry(task, { ...base, shouldRetry: () => false }))
    assert.equal(calls(), 1)
  })

  it('memakai jeda hasil backoff di antara percobaan', async () => {
    const waits = []
    const { task } = failing(2)
    await retry(task, { ...base, wait: async (ms) => waits.push(ms) })
    assert.deepEqual(waits, [50, 100])
  })

  it('menghormati retryAfterMs dari error', async () => {
    const waits = []
    const { task } = failing(1, () => Object.assign(new Error('429'), { retryAfterMs: 1000 }))
    await retry(task, { ...base, wait: async (ms) => waits.push(ms) })
    assert.deepEqual(waits, [1000])
  })

  it('mengirim attempt dan remainingMs ke task', async () => {
    let clock = 0
    const seen = []
    const task = async ({ attempt, remainingMs }) => {
      seen.push({ attempt, remainingMs })
      if (attempt < 1) throw new Error('gagal')
      return 'ok'
    }
    await retry(task, {
      ...base,
      budgetMs: 1000,
      now: () => clock,
      wait: async (ms) => {
        clock += ms
      },
    })
    assert.deepEqual(seen, [
      { attempt: 0, remainingMs: 1000 },
      { attempt: 1, remainingMs: 950 },
    ])
  })

  it('berhenti lebih awal kalau sisa anggaran tidak cukup untuk menunggu', async () => {
    let clock = 0
    const waits = []
    const { task, calls } = failing(10)
    await assert.rejects(
      retry(task, {
        ...base,
        budgetMs: 40,
        now: () => clock,
        wait: async (ms) => {
          waits.push(ms)
          clock += ms
        },
      }),
    )
    assert.equal(calls(), 1) // jeda 50 ms sudah melebihi sisa anggaran 40 ms
    assert.deepEqual(waits, [])
  })
})

describe('createBreaker', () => {
  function make(overrides = {}) {
    let clock = 0
    const breaker = createBreaker({
      name: 'test-service',
      failureThreshold: 3,
      resetMs: 1000,
      now: () => clock,
      ...overrides,
    })
    return { breaker, tick: (ms) => (clock += ms) }
  }
  const fail = async () => {
    throw new Error('gagal')
  }
  const succeed = async () => 'ok'

  it('awalnya closed dan meneruskan request', async () => {
    const { breaker } = make()
    assert.equal(await breaker.execute(succeed), 'ok')
    assert.equal(breaker.snapshot().state, 'closed')
  })

  it('terbuka setelah kegagalan berturut-turut mencapai batas', async () => {
    const { breaker } = make()
    for (let i = 0; i < 3; i++) await assert.rejects(breaker.execute(fail), /gagal/)
    assert.equal(breaker.snapshot().state, 'open')
  })

  it('satu keberhasilan menghapus hitungan gagal', async () => {
    const { breaker } = make()
    await assert.rejects(breaker.execute(fail))
    await assert.rejects(breaker.execute(fail))
    await breaker.execute(succeed)
    await assert.rejects(breaker.execute(fail))
    await assert.rejects(breaker.execute(fail))
    assert.equal(breaker.snapshot().state, 'closed')
    assert.equal(breaker.snapshot().failures, 2)
  })

  it('menolak seketika saat open tanpa menjalankan task', async () => {
    const { breaker } = make()
    for (let i = 0; i < 3; i++) await assert.rejects(breaker.execute(fail))
    let ran = false
    await assert.rejects(
      breaker.execute(async () => {
        ran = true
      }),
      (error) => error instanceof CircuitOpenError && error.retryAfterMs > 0,
    )
    assert.equal(ran, false)
  })

  it('pindah ke half-open setelah resetMs dan hanya mengizinkan satu percobaan', async () => {
    const { breaker, tick } = make()
    for (let i = 0; i < 3; i++) await assert.rejects(breaker.execute(fail))
    tick(1000)
    assert.equal(breaker.tryAcquire(), true) // percobaan pertama
    assert.equal(breaker.snapshot().state, 'half-open')
    assert.equal(breaker.tryAcquire(), false) // percobaan kedua ditolak
  })

  it('kembali closed kalau percobaan di half-open berhasil', async () => {
    const { breaker, tick } = make()
    for (let i = 0; i < 3; i++) await assert.rejects(breaker.execute(fail))
    tick(1000)
    assert.equal(await breaker.execute(succeed), 'ok')
    assert.equal(breaker.snapshot().state, 'closed')
    assert.equal(breaker.snapshot().failures, 0)
  })

  it('kembali open (jeda dihitung ulang) kalau percobaan di half-open gagal', async () => {
    const { breaker, tick } = make()
    for (let i = 0; i < 3; i++) await assert.rejects(breaker.execute(fail))
    tick(1000)
    await assert.rejects(breaker.execute(fail), /gagal/)
    const snap = breaker.snapshot()
    assert.equal(snap.state, 'open')
    assert.equal(snap.retryAfterMs, 1000)
  })

  it('tidak menghitung error yang bukan kegagalan service (isFailure false)', async () => {
    const { breaker } = make({ isFailure: (error) => error.status >= 500 })
    const notFound = async () => {
      throw Object.assign(new Error('404'), { status: 404 })
    }
    for (let i = 0; i < 10; i++) await assert.rejects(breaker.execute(notFound))
    assert.equal(breaker.snapshot().state, 'closed')
  })

  it('jawaban terlambat tidak menutup breaker yang sedang open', async () => {
    const { breaker } = make()
    for (let i = 0; i < 3; i++) await assert.rejects(breaker.execute(fail))
    breaker.recordSuccess()
    assert.equal(breaker.snapshot().state, 'open')
  })

  it('release mengembalikan jatah percobaan di half-open', async () => {
    const { breaker, tick } = make()
    for (let i = 0; i < 3; i++) await assert.rejects(breaker.execute(fail))
    tick(1000)
    assert.equal(breaker.tryAcquire(), true)
    assert.equal(breaker.tryAcquire(), false)
    breaker.release()
    assert.equal(breaker.tryAcquire(), true)
  })
})
