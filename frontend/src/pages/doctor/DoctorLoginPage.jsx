import { useState } from 'react';
import { Link, useLocation } from 'react-router-dom';

import { useAuth } from '../../hooks/useAuth';

export function DoctorLoginPage() {
  const { login } = useAuth();
  const location = useLocation();

  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [message, setMessage] = useState('');
  const [loading, setLoading] = useState(false);

  const handleSubmit = async (event) => {
    event.preventDefault();
    setMessage('');

    const cleanEmail = email.trim();
    if (!cleanEmail || !password) {
      setMessage('Please enter your email address and password.');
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
      <section className="register-card" aria-labelledby="doctor-login-title">
        <h1>
          LifeCare<span>+</span>
        </h1>
        <h2 id="doctor-login-title">Doctor Portal Sign In</h2>
        <p className="subtitle">
          Access patient records only with active patient consent and verified credentials.
        </p>

        <form onSubmit={handleSubmit}>
          <label htmlFor="doctor-email">Work Email</label>
          <input
            id="doctor-email"
            type="email"
            value={email}
            onChange={(event) => setEmail(event.target.value)}
            autoComplete="email"
            required
          />

          <label htmlFor="doctor-password">Password</label>
          <input
            id="doctor-password"
            type="password"
            value={password}
            onChange={(event) => setPassword(event.target.value)}
            autoComplete="current-password"
            required
          />

          {message && (
            <p className="message error" role="alert">
              {message}
            </p>
          )}

          <button type="submit" disabled={loading}>
            {loading ? 'Signing In...' : 'Sign In as Doctor'}
          </button>
        </form>

        <p className="login-text">
          New doctor?{' '}
          <Link className="mode-switch" to="/doctor/register" state={location.state}>
            Register for verification
          </Link>
        </p>
        <p className="login-text">
          Are you a patient?{' '}
          <Link className="mode-switch" to="/login">
            Patient sign in
          </Link>
        </p>
      </section>
    </main>
  );
}

export default DoctorLoginPage;
