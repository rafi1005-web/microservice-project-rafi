// users.js (OPSIONAL) - hanya dipakai kalau kamu belum punya auth.js dan users.js
// dari panduan JWT. Kalau sudah punya, JANGAN timpa berkasmu.
import { scryptSync, timingSafeEqual } from 'node:crypto'

const hash = (password) => scryptSync(password, 'garam-latihan', 32)

const users = [
  { id: 1, username: 'admin', role: 'admin', passwordHash: hash('rahasia123') },
  { id: 2, username: 'budi', role: 'user', passwordHash: hash('rahasia123') },
]

export const findUser = (username) => users.find((user) => user.username === username)

export function verifyPassword(user, password) {
  if (typeof password !== 'string') return false
  return timingSafeEqual(hash(password), user.passwordHash)
}
