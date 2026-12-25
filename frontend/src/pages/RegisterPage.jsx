import { useState } from 'react';
import { Link, useLocation } from 'react-router-dom';

import { useAuth } from '../hooks/useAuth';

export function RegisterPage() {
  const { register } = useAuth();
  const location = useLocation();

  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [message, setMessage] = useState('');
  const [messageType, setMessageType] = useState('error');
  const [loading, setLoading] = useState(false);

  const handleSubmit = async (event) => {
    event.preventDefault();
    setMessage('');
    setMessageType('error');

    const cleanEmail = email.trim();
    const cleanName = name.trim();

    if (!cleanEmail) {
      setMessage('Please enter your email address.');
      return;
    }

    if (!password) {
      setMessage('Please enter your password.');
      return;
    }

    if (!cleanName) {
      setMessage('Please enter your full name.');
      return;
    }

    if (cleanName.length > 100) {
      setMessage('Your full name must be 100 characters or fewer.');
      return;
    }

    if (password !== confirmPassword) {
      setMessage('Passwords do not match. Please check both fields.');
      return;
    }

    if (password.length < 8) {
      setMessage('Your password must contain at least 8 characters.');
      return;
    }

    try {
      setLoading(true);
      const result = await register(cleanName, cleanEmail, password);
      if (result.success) {
        setName('');
        setEmail('');
        setPassword('');
        setConfirmPassword('');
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
        <h2 id="form-title">Create Your Account</h2>
        <p className="subtitle">
          Begin your lifelong healthcare journey with us.
        </p>

        <form onSubmit={handleSubmit}>
          <label htmlFor="full-name">Full Name</label>
          <input
            id="full-name"
            type="text"
            placeholder="Enter your full name"
            value={name}
            onChange={(event) => setName(event.target.value)}
            autoComplete="name"
            maxLength={100}
            required
          />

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
            placeholder="Minimum 8 characters"
            value={password}
            onChange={(event) => setPassword(event.target.value)}
            autoComplete="new-password"
            minLength={8}
            required
          />

          <label htmlFor="confirm-password">Confirm Password</label>
          <input
            id="confirm-password"
            type="password"
            placeholder="Confirm your password"
            value={confirmPassword}
            onChange={(event) => setConfirmPassword(event.target.value)}
            autoComplete="new-password"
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
            {loading ? 'Creating Account...' : 'Create Account'}
          </button>
        </form>

        <p className="login-text">
          Already have an account?{' '}
          <Link className="mode-switch" to="/login" state={location.state}>
            Log in
          </Link>
        </p>
        <p className="privacy-text">Your health journey deserves secure care.</p>
      </section>
    </main>
  );
}

export default RegisterPage;
