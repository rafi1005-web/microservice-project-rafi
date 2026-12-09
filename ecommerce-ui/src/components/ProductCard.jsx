// src/components/ProductCard.jsx
// Satu kartu produk di halaman daftar.

import { Link } from 'react-router-dom'
import { formatRupiah } from '../utils/format'
import ProductArt from './ProductArt'
import StarRating from './StarRating'

export default function ProductCard({ product }) {
  const { id, name, price, stock, rating } = product
  const lowStock = Number(stock) <= 10

  return (
    <article className="card">
      <Link to={`/products/${id}`} className="card-art" tabIndex={-1} aria-hidden="true">
        <ProductArt product={product} />
      </Link>
      <div className="card-body">
        <h3>
          <Link to={`/products/${id}`}>{name}</Link>
        </h3>
        <div className="card-meta">
          <span className="price">{formatRupiah(price)}</span>
          <span className={lowStock ? 'stock stock-low' : 'stock'}>
            {lowStock ? `Sisa ${stock}` : `Stok ${stock}`}
          </span>
        </div>
        <div className="card-rating">
          {rating ? (
            <StarRating average={rating.average_rating} total={rating.total_reviews} />
          ) : (
            <span className="muted">Rating tidak tersedia</span>
          )}
        </div>
      </div>
    </article>
  )
}
