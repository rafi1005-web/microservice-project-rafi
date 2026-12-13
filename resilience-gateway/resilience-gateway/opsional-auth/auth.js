// auth.js (OPSIONAL) - versi minimal supaya gateway bisa jalan sendiri.
// Kalau kamu sudah punya auth.js dari panduan JWT, pakai punyamu.
// Yang dibutuhkan gateway: export login, authenticate, rejectUnauthenticated.
import jwt from 'jsonwebtoken'
import { findUser, verifyPassword } from './users.js'

const SECRET = process.env.JWT_SECRET
if (!SECRET) {
  console.error('JWT_SECRET belum diatur (isi di .env)')
  process.exit(1)
}

export function login(req, res) {
  const { username, password } = req.body ?? {}
  const user = findUser(username)
  if (!user || !verifyPassword(user, password)) {
    return res.status(401).json({ message: 'Username atau password salah' })
  }
  const token = jwt.sign({ sub: String(user.id), username: user.username, role: user.role }, SECRET, {
    expiresIn: '1h',
  })
  res.json({
    message: 'Login berhasil',
    data: { token, user: { id: user.id, username: user.username, role: user.role } },
  })
}

// Membaca token kalau ada. Tidak menolak apa pun; penolakan dilakukan policy.js.
export function authenticate(req, res, next) {
  const [scheme, token] = (req.headers.authorization ?? '').split(' ')
  if (scheme === 'Bearer' && token) {
    try {
      const payload = jwt.verify(token, SECRET)
      req.user = { id: Number(payload.sub), username: payload.username, role: payload.role }
    } catch (error) {
      req.tokenError = error.name === 'TokenExpiredError' ? 'expired' : 'invalid'
    }
  }
  next()
}

export function rejectUnauthenticated(req, res) {
  const message =
    req.tokenError === 'expired' ? 'Token sudah kedaluwarsa, silakan login lagi' : 'Login diperlukan'
  res.status(401).json({ message })
}
