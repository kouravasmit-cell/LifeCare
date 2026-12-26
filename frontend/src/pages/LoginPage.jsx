import { useState } from 'react';
import { Link, useLocation } from 'react-router-dom';

import { useAuth } from '../hooks/useAuth';

export function LoginPage() {
  const { login } = useAuth();
  const location = useLocation();

  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [message, setMessage] = useState('');
  const [messageType, setMessageType] = useState('error');
  const [loading, setLoading] = useState(false);

  const handleSubmit = async (event) => {
    event.preventDefault();
    setMessage('');
    setMessageType('error');

    const cleanEmail = email.trim();
    if (!cleanEmail) {
      setMessage('Please enter your email address.');
      return;
    }

    if (!password) {
      setMessage('Please enter your password.');
      return;
    }

    try {
      setLoading(true);
      const result = await login(cleanEmail, password);
      if (result.success) {
        setPassword('');
      } else if (!result.stale) {
        setMessage(result.message);
      }
    } finally {
      setLoading(false);
    }
  };

  return (
    <main className="register-page">
      <section className="register-card" aria-labelledby="form-title">
        <h1>
          LifeCare<span>+</span>
        </h1>
        <h2 id="form-title">Welcome Back</h2>
        <p className="subtitle">
          Log in to continue your healthcare journey.
        </p>

        <form onSubmit={handleSubmit}>
          <label htmlFor="email">Email Address</label>
          <input
            id="email"
            type="email"
            placeholder="Enter your email"
            value={email}
            onChange={(event) => setEmail(event.target.value)}
            autoComplete="email"
            required
          />

          <label htmlFor="password">Password</label>
          <input
            id="password"
            type="password"
            placeholder="Enter your password"
            value={password}
            onChange={(event) => setPassword(event.target.value)}
            autoComplete="current-password"
            required
          />

          {message && (
            <p
              className={`message ${messageType}`}
              role={messageType === 'error' ? 'alert' : 'status'}
            >
              {message}
            </p>
          )}

          <button type="submit" disabled={loading}>
            {loading ? 'Logging In...' : 'Log In'}
          </button>
        </form>

        <p className="login-text">
          New to LifeCare?{' '}
          <Link className="mode-switch" to="/register" state={location.state}>
            Create an account
          </Link>
        </p>
        <p className="login-text">
          Are you a doctor?{' '}
          <Link className="mode-switch" to="/doctor/login">
            Doctor portal sign in
          </Link>
        </p>
        <p className="privacy-text">Your health journey deserves secure care.</p>
      </section>
    </main>
  );
}

export default LoginPage;
