// auth.js
// Login (menerbitkan JWT) dan pembacaan token pada request berikutnya.
// (Berkas ini dari panduan JWT; versi di sini ditulis ulang karena tidak ada di PDF observability.
//  Satu-satunya tambahan dari panduan ini adalah dua baris log di login.)
import bcrypt from 'bcryptjs'
import jwt from 'jsonwebtoken'
import { log } from './logger.js'
import { DUMMY_HASH, findByUsername } from './users.js'

const secret = process.env.JWT_SECRET
if (!secret || secret.length < 16) {
  log.error('JWT_SECRET belum diisi atau kurang dari 16 karakter. Isi di .env')
  process.exit(1)
}

const EXPIRES_IN = process.env.JWT_EXPIRES_IN ?? '1h'

export async function login(req, res) {
  const { username, password } = req.body ?? {}
  if (typeof username !== 'string' || typeof password !== 'string' || !username || !password) {
    return res.status(400).json({ message: 'Username dan password wajib diisi' })
  }

  const user = findByUsername(username)
  const passwordOk = await bcrypt.compare(password, user?.passwordHash ?? DUMMY_HASH)

  if (!user || !passwordOk) {
    // Username yang diketik tidak dicatat: orang sering salah mengetik password di kolom itu.
    log.warn('login gagal', { requestId: req.id, ip: req.ip })
    return res.status(401).json({ message: 'Username atau password salah' })
  }

  log.info('login berhasil', { requestId: req.id, userId: user.id, ip: req.ip })

  const token = jwt.sign({ role: user.role }, secret, { subject: String(user.id), expiresIn: EXPIRES_IN, algorithm: 'HS256' })
  res.json({
    message: 'Login berhasil',
    data: { token, user: { id: user.id, username: user.username, role: user.role } },
  })
}

// Membaca token kalau ada. Token yang salah atau kedaluwarsa tidak langsung ditolak di sini:
// aturan akses (policy.js) yang menentukan apakah route itu butuh login.
export function authenticate(req, res, next) {
  const header = req.get('authorization') ?? ''
  const [scheme, token] = header.split(' ')
  if (scheme?.toLowerCase() === 'bearer' && token) {
    try {
      const payload = jwt.verify(token, secret, { algorithms: ['HS256'] })
      req.user = { id: Number(payload.sub), role: payload.role }
    } catch (error) {
      req.tokenError = error.name === 'TokenExpiredError' ? 'expired' : 'invalid'
    }
  }
  next()
}

export function rejectUnauthenticated(req, res) {
  const message =
    req.tokenError === 'expired' ? 'Token sudah kedaluwarsa, silakan login lagi' : 'Kamu harus login terlebih dahulu'
  res.status(401).json({ message })
}
