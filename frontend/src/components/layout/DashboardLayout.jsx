import { useState } from 'react';
import { Link, NavLink, Outlet, useLocation, useNavigate } from 'react-router-dom';

import { useAuth } from '../../hooks/useAuth';
import { EmailVerificationBanner } from '../auth/EmailVerificationBanner';

const DASHBOARD_NAV_ITEMS = [
  { to: '/dashboard', label: 'Overview', icon: '⌂', end: true },
  { to: '/dashboard/profile', label: 'My Profile', icon: '◉' },
  { to: '/dashboard/medical-records', label: 'Medical Records', icon: '▤' },
  { to: '/dashboard/find-doctors', label: 'Find Doctors', icon: '⊕' },
  { to: '/dashboard/consents', label: 'My Consents', icon: '✓' },
  { to: '/dashboard/upload-reports', label: 'Upload Reports', icon: '↑' },
  { to: '/dashboard/doctor-information', label: 'Doctor Information', icon: '+' },
];

const ROUTE_TITLES = new Map(
  DASHBOARD_NAV_ITEMS.map((item) => [item.to, item.label]),
);

export function DashboardLayout() {
  const { currentUser, profileDetails, logout } = useAuth();
  const [dashboardNotice, setDashboardNotice] = useState('');
  const location = useLocation();
  const navigate = useNavigate();

  const handleLogout = async () => {
    const result = await logout();
    if (result.cleared) {
      setDashboardNotice('');
      navigate('/login', { replace: true, state: null });
    } else if (result.error) {
      setDashboardNotice(result.error);
    }
  };

  const userName =
    profileDetails.fullName ||
    currentUser?.displayName ||
    currentUser?.email ||
    'LifeCare member';
  const normalizedPathname = location.pathname.replace(/\/+$/, '') || '/';
  const activeLabel = ROUTE_TITLES.get(normalizedPathname) || 'Overview';

  return (
    <main className="dashboard-page">
      <aside className="dashboard-sidebar">
        <Link className="dashboard-brand" to="/dashboard">
          LifeCare<span>+</span>
        </Link>
        <p className="sidebar-caption">YOUR HEALTH SPACE</p>

        <nav className="dashboard-nav" aria-label="Dashboard navigation">
          {DASHBOARD_NAV_ITEMS.map((item) => (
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
            {userName.charAt(0).toUpperCase()}
          </span>
          <span className="sidebar-user-copy">
            <strong>{userName}</strong>
            <small>LifeCare member</small>
          </span>
        </div>
      </aside>

      <section className="dashboard-main">
        <header className="dashboard-topbar">
          <div>
            <span className="topbar-eyebrow">PERSONAL HEALTH PORTAL</span>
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

        {dashboardNotice && (
          <p className="dashboard-alert" role="alert">
            {dashboardNotice}
          </p>
        )}

        <div className="dashboard-content">
          <EmailVerificationBanner />
          <Outlet context={{ userName }} />
        </div>
        <footer className="dashboard-footer">
          LifeCare · Your health journey, thoughtfully organized
        </footer>
      </section>
    </main>
  );
}

export default DashboardLayout;
