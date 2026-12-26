import { Fragment } from 'react';
import { Navigate, useLocation } from 'react-router-dom';

import { useAuth } from '../../hooks/useAuth';
import { AuthLoadingScreen } from './ProtectedRoute';

function getRoleHome(role) {
  if (role === 'doctor') return '/doctor';
  if (role === 'admin') return '/admin';
  return '/dashboard';
}

export function RoleRoute({ allowedRoles, loginPath = '/login', children }) {
  const { currentUser, authLoading, authSessionVersion, userRole } = useAuth();
  const location = useLocation();

  if (authLoading) {
    return <AuthLoadingScreen />;
  }

  if (!currentUser) {
    return <Navigate to={loginPath} replace state={{ from: location }} />;
  }

  const effectiveRole = userRole || 'patient';
  if (!allowedRoles.includes(effectiveRole)) {
    return <Navigate to={getRoleHome(effectiveRole)} replace />;
  }

  return (
    <Fragment key={`${currentUser.uid}:${authSessionVersion}`}>
      {children}
    </Fragment>
  );
}

export default RoleRoute;
