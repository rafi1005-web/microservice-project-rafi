// src/components/ProductArt.jsx
// Ilustrasi garis untuk tiap jenis produk. Data dari product-service tidak membawa
// gambar yang bisa dipakai, jadi jenis produk dikenali dari nama dan kolom stack.

function detectKind(product) {
  const text = `${product?.stack ?? ''} ${product?.name ?? ''}`.toLowerCase()
  if (text.includes('keyboard')) return 'keyboard'
  if (text.includes('mousepad') || text.includes('pad')) return 'mousepad'
  if (text.includes('mouse')) return 'mouse'
  if (text.includes('monitor')) return 'monitor'
  if (text.includes('laptop')) return 'laptop'
  if (text.includes('ram') || text.includes('ssd') || text.includes('memory') || text.includes('storage')) return 'hardware'
  return 'box'
}

const stroke = { stroke: 'currentColor', strokeWidth: 2 }

function Keyboard() {
  const rows = [
    { y: 44, x: 24, count: 9 },
    { y: 57, x: 30, count: 8 },
  ]

  return (
    <>
      <rect x="14" y="34" width="132" height="58" rx="8" fill="#fff" {...stroke} />
      {rows.flatMap((row) =>
        Array.from({ length: row.count }, (_, i) => (
          <rect
            key={`${row.y}-${i}`}
            x={row.x + i * 13}
            y={row.y}
            width="10"
            height="10"
            rx="2"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.5"
          />
        )),
      )}
      <rect
        x="44"
        y="70"
        width="72"
        height="10"
        rx="2"
        stroke="currentColor"
        strokeWidth="1.5"
        style={{ fill: 'var(--accent)' }}
      />
    </>
  )
}

function Mouse() {
  return (
    <>
      <path
        d="M80 14 C58 14 46 30 46 52 V70 C46 92 60 106 80 106 C100 106 114 92 114 70 V52 C114 30 102 14 80 14 Z"
        fill="#fff"
        {...stroke}
      />
      <path d="M46 50 H114 M80 14 V50" fill="none" {...stroke} />
      <rect
        x="76"
        y="24"
        width="8"
        height="16"
        rx="4"
        stroke="currentColor"
        strokeWidth="1.5"
        style={{ fill: 'var(--accent)' }}
      />
    </>
  )
}

function Monitor() {
  return (
    <>
      <rect x="20" y="14" width="120" height="72" rx="6" fill="#fff" {...stroke} />
      <rect x="28" y="22" width="104" height="56" rx="2" style={{ fill: 'var(--ink)' }} />
      <rect x="36" y="32" width="40" height="5" rx="2.5" style={{ fill: 'var(--accent)' }} />
      <rect x="36" y="43" width="64" height="5" rx="2.5" fill="#fff" opacity="0.55" />
      <rect x="36" y="54" width="52" height="5" rx="2.5" fill="#fff" opacity="0.55" />
      <rect x="74" y="86" width="12" height="14" fill="#fff" {...stroke} />
      <rect x="52" y="100" width="56" height="6" rx="3" fill="#fff" {...stroke} />
    </>
  )
}

function Box() {
  return (
    <>
      <path d="M80 18 L124 40 V84 L80 106 L36 84 V40 Z" fill="#fff" {...stroke} />
      <path d="M36 40 L80 62 L124 40 M80 62 V106" fill="none" {...stroke} />
    </>
  )
}

function Laptop() {
  return (
    <>
      {/* Ilustrasi sederhana bentuk Laptop */}
      <rect x="25" y="25" width="110" height="70" rx="6" fill="#fff" {...stroke} />
      <rect x="15" y="95" width="130" height="6" rx="3" fill="#fff" {...stroke} />
    </>
  )
}

// Cukup satu objek ART yang mencakup semua jenis produk
const ART = {
  keyboard: Keyboard,
  mouse: Mouse,
  monitor: Monitor,
  laptop: Laptop,
  box: Box
}

export default function ProductArt({ product }) {
  const Art = ART[detectKind(product)] || Box

  return (
    <svg viewBox="0 0 160 120" fill="none" aria-hidden="true">
      <Art />
    </svg>
  )
}
