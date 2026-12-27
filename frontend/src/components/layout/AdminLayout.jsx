import { useState } from 'react';
import { Link, NavLink, Outlet, useLocation, useNavigate } from 'react-router-dom';

import { useAuth } from '../../hooks/useAuth';
import { EmailVerificationBanner } from '../auth/EmailVerificationBanner';

const ADMIN_NAV_ITEMS = [
  { to: '/admin', label: 'Admin Overview', icon: '⌂', end: true },
  { to: '/admin/verifications', label: 'Doctor Verifications', icon: '✓' },
  { to: '/admin/audit-logs', label: 'Audit Logs', icon: '▤' },
];

const ROUTE_TITLES = new Map(
  ADMIN_NAV_ITEMS.map((item) => [item.to, item.label]),
);

export function AdminLayout() {
  const { currentUser, logout } = useAuth();
  const [notice, setNotice] = useState('');
  const location = useLocation();
  const navigate = useNavigate();

  const handleLogout = async () => {
    const result = await logout();
    if (result.cleared) {
      setNotice('');
      navigate('/login', { replace: true, state: null });
    } else if (result.error) {
      setNotice(result.error);
    }
  };

  const displayName = currentUser?.displayName || currentUser?.email || 'Admin';
  const normalizedPathname = location.pathname.replace(/\/+$/, '') || '/';
  const activeLabel = ROUTE_TITLES.get(normalizedPathname) || 'Admin Overview';

  return (
    <main className="dashboard-page">
      <aside className="dashboard-sidebar">
        <Link className="dashboard-brand" to="/admin">
          LifeCare<span>+</span>
        </Link>
        <p className="sidebar-caption">ADMINISTRATION</p>

        <nav className="dashboard-nav" aria-label="Admin navigation">
          {ADMIN_NAV_ITEMS.map((item) => (
            <NavLink
              className={({ isActive }) =>
                `nav-item ${isActive ? 'active' : ''}`
              }
              key={item.to}
              to={item.to}
              end={item.end}
            >
              <span className="nav-icon" aria-hidden="true">
                {item.icon}
              </span>
              {item.label}
            </NavLink>
          ))}
        </nav>

        <div className="sidebar-user">
          <span className="user-avatar" aria-hidden="true">
            {displayName.charAt(0).toUpperCase()}
          </span>
          <span className="sidebar-user-copy">
            <strong>{displayName}</strong>
            <small>Administrator</small>
          </span>
        </div>
      </aside>

      <section className="dashboard-main">
        <header className="dashboard-topbar">
          <div>
            <span className="topbar-eyebrow">VERIFICATION & AUDIT CONSOLE</span>
            <h1>{activeLabel}</h1>
          </div>
          <button
            className="logout-button"
            type="button"
            onClick={handleLogout}
          >
            <span aria-hidden="true">↪</span> Log out
          </button>
        </header>

        {notice && (
          <p className="dashboard-alert" role="alert">
            {notice}
          </p>
        )}

        <div className="dashboard-content">
          <EmailVerificationBanner />
          <Outlet />
        </div>
        <footer className="dashboard-footer">
          LifeCare · Privileged administration console
        </footer>
      </section>
    </main>
  );
}

export default AdminLayout;
