import { Navigate, useLocation } from 'react-router-dom';

import { useAuth } from '../../hooks/useAuth';
import { AuthLoadingScreen } from './ProtectedRoute';

function hasControlCharacters(value) {
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    if (code <= 0x1f || code === 0x7f) {
      return true;
    }
  }
  return false;
}

function getRoleHome(role) {
  if (role === 'doctor') return '/doctor';
  if (role === 'admin') return '/admin';
  return '/dashboard';
}

function getSafeRedirectPath(state, fallbackPath) {
  const from = state?.from;
  if (!from) {
    return fallbackPath;
  }

  let rawTarget;
  if (typeof from === 'string') {
    rawTarget = from;
  } else if (typeof from === 'object' && typeof from.pathname === 'string') {
    const search = typeof from.search === 'string' ? from.search : '';
    const hash = typeof from.hash === 'string' ? from.hash : '';
    rawTarget = `${from.pathname}${search}${hash}`;
  } else {
    return fallbackPath;
  }

  const trimmed = rawTarget.trim();
  if (
    !trimmed ||
    hasControlCharacters(trimmed) ||
    !trimmed.startsWith('/') ||
    trimmed.startsWith('//') ||
    trimmed.includes('\\')
  ) {
    return fallbackPath;
  }

  const currentOrigin = window.location.origin;
  let resolved;
  try {
    resolved = new URL(trimmed, currentOrigin);
  } catch {
    return fallbackPath;
  }

  if (
    resolved.origin !== currentOrigin ||
    (resolved.protocol !== 'http:' && resolved.protocol !== 'https:') ||
    !resolved.pathname.startsWith('/') ||
    resolved.pathname.startsWith('//')
  ) {
    return fallbackPath;
  }

  const normalizedPathname = resolved.pathname.replace(/\/+$/, '') || '/';
  if (
    normalizedPathname === '/login' ||
    normalizedPathname === '/register' ||
    normalizedPathname === '/doctor/login' ||
    normalizedPathname === '/doctor/register'
  ) {
    return fallbackPath;
  }

  return `${resolved.pathname}${resolved.search}${resolved.hash}`;
}

export function RootRedirect() {
  const { currentUser, authLoading, userRole } = useAuth();

  if (authLoading) {
    return <AuthLoadingScreen />;
  }

  return (
    <Navigate
      to={currentUser ? getRoleHome(userRole) : '/login'}
      replace
    />
  );
}

export function PublicRoute({ children, portalRole = 'patient' }) {
  const { currentUser, authLoading, userRole } = useAuth();
  const location = useLocation();

  if (authLoading) {
    return <AuthLoadingScreen />;
  }

  if (currentUser) {
    const effectiveRole = userRole || 'patient';
    const roleHome = getRoleHome(effectiveRole);
    const target =
      effectiveRole === portalRole
        ? getSafeRedirectPath(location.state, roleHome)
        : roleHome;
    return <Navigate to={target} replace />;
  }

  return children;
}

export default PublicRoute;
