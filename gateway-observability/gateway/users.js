// users.js
// Daftar pengguna untuk latihan, disimpan di memori. Di sistem sungguhan ini ada di database.
// Password rahasia123 hanya untuk latihan.
import bcrypt from 'bcryptjs'

const hash = (password) => bcrypt.hashSync(password, 10)

export const users = [
  { id: 1, username: 'budi', role: 'user', passwordHash: hash('rahasia123') },
  { id: 2, username: 'sari', role: 'user', passwordHash: hash('rahasia123') },
  { id: 3, username: 'admin', role: 'admin', passwordHash: hash('rahasia123') },
]

export const findByUsername = (username) => users.find((user) => user.username === username)

// Dipakai saat username tidak ditemukan, supaya waktu menjawab tidak membocorkan
// apakah username itu ada.
export const DUMMY_HASH = hash('bukan-password-siapa-siapa')
