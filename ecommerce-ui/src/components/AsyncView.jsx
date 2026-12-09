// src/components/AsyncView.jsx
// Menampilkan status memuat atau error, dan isi halaman hanya kalau data sudah siap.

export default function AsyncView({ loading, error, onRetry, children }) {
  if (loading) return <p className="muted loading">Memuat...</p>

  if (error) {
    return (
      <div className="alert alert-error" role="alert">
        <p>{error.message}</p>
        <button type="button" className="btn-ghost" onClick={onRetry}>
          Coba lagi
        </button>
      </div>
    )
  }

  return children
}
