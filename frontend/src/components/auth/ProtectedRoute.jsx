import { Fragment } from 'react';
import { Navigate, useLocation } from 'react-router-dom';

import { useAuth } from '../../hooks/useAuth';

export function AuthLoadingScreen() {
  return (
    <main className="auth-loading" aria-live="polite">
      <span className="brand-mark">+</span>
      <p>Loading your LifeCare account...</p>
    </main>
  );
}

export function ProtectedRoute({ children }) {
  const { currentUser, authLoading, authSessionVersion, userRole } = useAuth();
  const location = useLocation();

  if (authLoading) {
    return <AuthLoadingScreen />;
  }

  if (!currentUser) {
    return <Navigate to="/login" replace state={{ from: location }} />;
  }

  // Keep patient routes strictly separated from doctor/admin accounts (UI routing guard only).
  if (userRole === 'doctor') {
    return <Navigate to="/doctor" replace />;
  }
  if (userRole === 'admin') {
    return <Navigate to="/admin" replace />;
  }

  return (
    <Fragment key={`${currentUser.uid}:${authSessionVersion}`}>
      {children}
    </Fragment>
  );
}

export default ProtectedRoute;
