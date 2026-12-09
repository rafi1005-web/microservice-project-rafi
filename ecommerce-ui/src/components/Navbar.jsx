// src/components/Navbar.jsx
// Menu navigasi, nama user yang sedang login, dan tombol keluar.

import { NavLink } from 'react-router-dom'
import { useAuth } from '../auth/AuthContext'

export default function Navbar() {
    const { user, logout } = useAuth()

    return (
        <header className="navbar">
            <nav>
                <strong>Toko Online</strong>
                <NavLink to="/" end>
                    Produk
                </NavLink>
                <NavLink to="/cart">Keranjang</NavLink>
            </nav>

            {user ? (
                <div className="user">
                    <span>
                        {user.name}
                        {user.role === 'admin' && ' (admin)'}
                    </span>
                    <button type="button" onClick={logout}>
                        Keluar
                    </button>
                </div>
            ) : (
                <NavLink to="/login">Masuk</NavLink>
            )}
        </header>
    )
}
