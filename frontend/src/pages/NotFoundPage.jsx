import { Link } from 'react-router-dom';

import { useAuth } from '../hooks/useAuth';

export function NotFoundPage() {
  const { currentUser, authLoading } = useAuth();
  const target = !authLoading && currentUser ? '/dashboard' : '/login';
  const label = !authLoading && currentUser ? 'Back to Dashboard' : 'Go to Log In';

  return (
    <main className="register-page">
      <section className="register-card not-found-card" aria-labelledby="not-found-title">
        <h1>
          LifeCare<span>+</span>
        </h1>
        <h2 id="not-found-title">Page Not Found</h2>
        <p className="subtitle">
          The page you requested does not exist or may have moved.
        </p>
        <Link className="not-found-link" to={target} replace>
          {label}
        </Link>
        <p className="privacy-text">Your health journey deserves secure care.</p>
      </section>
    </main>
  );
}

export default NotFoundPage;
