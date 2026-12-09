// src/pages/ProductListPage.jsx
// Halaman daftar produk: data produk dari product-service, rating dari review-service.

import { useState } from 'react'
import { getProductsWithRating } from '../api/aggregate'
import AsyncView from '../components/AsyncView'
import ProductCard from '../components/ProductCard'
import { useAsync } from '../hooks/useAsync'

export default function ProductListPage() {
  const { loading, data, error, reload } = useAsync(getProductsWithRating)
  const [searchTerm, setSearchTerm] = useState('')
  const [sortBy, setSortBy] = useState('default')

  // Filter berdasarkan nama, lalu urutkan berdasarkan pilihan sortBy
  const processedProducts = data
    ? data
        .filter((product) =>
          product.name.toLowerCase().includes(searchTerm.toLowerCase())
        )
        .sort((a, b) => {
          if (sortBy === 'price-asc') return Number(a.price) - Number(b.price)
          if (sortBy === 'price-desc') return Number(b.price) - Number(a.price)
          if (sortBy === 'rating-desc') {
            const ratingA = Number(a.averageRating || a.rating || 0)
            const ratingB = Number(b.averageRating || b.rating || 0)
            return ratingB - ratingA
          }
          return 0
        })
    : []

  return (
    <section>
      <header className="page-head">
        <h1>Perlengkapan meja kerja</h1>
        <p className="lead">
          Keyboard, mouse, dan monitor untuk belajar dan bekerja. Buka produk untuk membaca review pembeli.
        </p>
      </header>

      {/* Bar Pencarian & Pengurutan Produk */}
      <div
        style={{
          display: 'flex',
          flexWrap: 'wrap',
          gap: '12px',
          marginBottom: '20px',
          alignItems: 'center',
        }}
      >
        <input
          type="text"
          placeholder="Cari perlengkapan meja kerja..."
          value={searchTerm}
          onChange={(e) => setSearchTerm(e.target.value)}
          style={{
            padding: '10px 14px',
            flex: '1 1 250px',
            maxWidth: '350px',
            borderRadius: '6px',
            border: '1px solid #ccc',
            fontSize: '14px',
          }}
        />

        <select
          value={sortBy}
          onChange={(e) => setSortBy(e.target.value)}
          aria-label="Urutkan produk"
          style={{
            padding: '10px 14px',
            borderRadius: '6px',
            border: '1px solid #ccc',
            fontSize: '14px',
            backgroundColor: '#fff',
            cursor: 'pointer',
          }}
        >
          <option value="default">Urutkan: Default</option>
          <option value="price-asc">Harga: Termurah</option>
          <option value="price-desc">Harga: Termahal</option>
          <option value="rating-desc">Rating: Tertinggi</option>
        </select>
      </div>

      <AsyncView loading={loading} error={error} onRetry={reload}>
        {data && (
          <div className="grid">
            {processedProducts.length > 0 ? (
              processedProducts.map((product) => (
                <ProductCard key={product.id} product={product} />
              ))
            ) : (
              <p style={{ gridColumn: '1 / -1', color: '#666' }}>
                Produk tidak ditemukan.
              </p>
            )}
          </div>
        )}
      </AsyncView>
    </section>
  )
}
