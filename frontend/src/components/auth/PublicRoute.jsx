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

function getSafeRedirectPath(state) {
  const from = state?.from;
  if (!from) {
    return '/dashboard';
  }

  let rawTarget;
  if (typeof from === 'string') {
    rawTarget = from;
  } else if (typeof from === 'object' && typeof from.pathname === 'string') {
    const search = typeof from.search === 'string' ? from.search : '';
    const hash = typeof from.hash === 'string' ? from.hash : '';
    rawTarget = `${from.pathname}${search}${hash}`;
  } else {
    return '/dashboard';
  }

  const trimmed = rawTarget.trim();
  if (
    !trimmed ||
    hasControlCharacters(trimmed) ||
    !trimmed.startsWith('/') ||
    trimmed.startsWith('//') ||
    trimmed.includes('\\')
  ) {
    return '/dashboard';
  }

  const currentOrigin = window.location.origin;
  let resolved;
  try {
    resolved = new URL(trimmed, currentOrigin);
  } catch {
    return '/dashboard';
  }

  if (
    resolved.origin !== currentOrigin ||
    (resolved.protocol !== 'http:' && resolved.protocol !== 'https:') ||
    !resolved.pathname.startsWith('/') ||
    resolved.pathname.startsWith('//')
  ) {
    return '/dashboard';
  }

  const normalizedPathname = resolved.pathname.replace(/\/+$/, '') || '/';
  if (normalizedPathname === '/login' || normalizedPathname === '/register') {
    return '/dashboard';
  }

  return `${resolved.pathname}${resolved.search}${resolved.hash}`;
}

export function RootRedirect() {
  const { currentUser, authLoading } = useAuth();

  if (authLoading) {
    return <AuthLoadingScreen />;
  }

  return <Navigate to={currentUser ? '/dashboard' : '/login'} replace />;
}

export function PublicRoute({ children }) {
  const { currentUser, authLoading } = useAuth();
  const location = useLocation();

  if (authLoading) {
    return <AuthLoadingScreen />;
  }

  if (currentUser) {
    return <Navigate to={getSafeRedirectPath(location.state)} replace />;
  }

  return children;
}

export default PublicRoute;
