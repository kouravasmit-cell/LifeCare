import { useState } from 'react';
import { Link, NavLink, Outlet, useLocation, useNavigate } from 'react-router-dom';

import { useAuth } from '../../hooks/useAuth';
import { EmailVerificationBanner } from '../auth/EmailVerificationBanner';

const DOCTOR_NAV_ITEMS = [
  { to: '/doctor', label: 'Doctor Overview', icon: '⌂', end: true },
  { to: '/doctor/profile', label: 'My Profile', icon: '◉' },
  { to: '/doctor/verification', label: 'Verification', icon: '✓' },
  { to: '/doctor/patients', label: 'Consented Patients', icon: '▤' },
  { to: '/doctor/access-history', label: 'Access History', icon: '↺' },
];

const ROUTE_TITLES = new Map(
  DOCTOR_NAV_ITEMS.map((item) => [item.to, item.label]),
);

export function DoctorLayout() {
  const { currentUser, doctorStatus, logout } = useAuth();
  const [notice, setNotice] = useState('');
  const location = useLocation();
  const navigate = useNavigate();

  const handleLogout = async () => {
    const result = await logout();
    if (result.cleared) {
      setNotice('');
      navigate('/doctor/login', { replace: true, state: null });
    } else if (result.error) {
      setNotice(result.error);
    }
  };

  const displayName =
    currentUser?.displayName || currentUser?.email || 'LifeCare doctor';
  const normalizedPathname = location.pathname.replace(/\/+$/, '') || '/';
  const activeLabel = normalizedPathname.includes('/records')
    ? 'Authorized Patient Records'
    : ROUTE_TITLES.get(normalizedPathname) || 'Doctor Overview';

  return (
    <main className="dashboard-page">
      <aside className="dashboard-sidebar">
        <Link className="dashboard-brand" to="/doctor">
          LifeCare<span>+</span>
        </Link>
        <p className="sidebar-caption">DOCTOR PORTAL</p>

        <nav className="dashboard-nav" aria-label="Doctor navigation">
          {DOCTOR_NAV_ITEMS.map((item) => (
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
            <small>Status: {doctorStatus || 'pending'}</small>
          </span>
        </div>
      </aside>

      <section className="dashboard-main">
        <header className="dashboard-topbar">
          <div>
            <span className="topbar-eyebrow">CLINICAL ACCESS PORTAL</span>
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
          LifeCare · Consent-driven clinical access
        </footer>
      </section>
    </main>
  );
}

export default DoctorLayout;
