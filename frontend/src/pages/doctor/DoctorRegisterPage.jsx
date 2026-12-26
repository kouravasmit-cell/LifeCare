import { useState } from 'react';
import { Link, useLocation } from 'react-router-dom';

import { useAuth } from '../../hooks/useAuth';

export function DoctorRegisterPage() {
  const { registerDoctor } = useAuth();
  const location = useLocation();

  const [form, setForm] = useState({
    fullName: '',
    email: '',
    phoneNumber: '',
    registrationNumber: '',
    issuingCouncil: '',
    specialization: '',
    clinicName: '',
    password: '',
    confirmPassword: '',
  });
  const [message, setMessage] = useState('');
  const [loading, setLoading] = useState(false);

  function handleChange(event) {
    const { name, value } = event.target;
    setForm((current) => ({ ...current, [name]: value }));
  }

  async function handleSubmit(event) {
    event.preventDefault();
    setMessage('');

    if (form.password !== form.confirmPassword) {
      setMessage('Passwords do not match. Please check both fields.');
      return;
    }
    if (form.password.length < 8) {
      setMessage('Your password must contain at least 8 characters.');
      return;
    }

    try {
      setLoading(true);
      const result = await registerDoctor(form);
      if (!result.success && !result.stale) {
        setMessage(result.message);
      }
    } finally {
      setLoading(false);
    }
  }

  return (
    <main className="register-page">
      <section className="register-card" aria-labelledby="doctor-register-title">
        <h1>
          LifeCare<span>+</span>
        </h1>
        <h2 id="doctor-register-title">Doctor Registration</h2>
        <p className="subtitle">
          New doctor accounts start in pending verification and cannot access patient records until approved by an administrator.
        </p>

        <form onSubmit={handleSubmit}>
          <label htmlFor="doc-full-name">Full Name</label>
          <input
            id="doc-full-name"
            name="fullName"
            type="text"
            value={form.fullName}
            onChange={handleChange}
            maxLength={100}
            required
          />

          <label htmlFor="doc-email">Work Email</label>
          <input
            id="doc-email"
            name="email"
            type="email"
            value={form.email}
            onChange={handleChange}
            autoComplete="email"
            required
          />

          <label htmlFor="doc-phone">Phone Number</label>
          <input
            id="doc-phone"
            name="phoneNumber"
            type="tel"
            value={form.phoneNumber}
            onChange={handleChange}
            maxLength={20}
            required
          />

          <label htmlFor="doc-reg-no">Medical Registration Number</label>
          <input
            id="doc-reg-no"
            name="registrationNumber"
            type="text"
            value={form.registrationNumber}
            onChange={handleChange}
            maxLength={50}
            required
          />

          <label htmlFor="doc-council">Issuing Medical Council</label>
          <input
            id="doc-council"
            name="issuingCouncil"
            type="text"
            value={form.issuingCouncil}
            onChange={handleChange}
            maxLength={120}
            required
          />

          <label htmlFor="doc-specialization">Specialization</label>
          <input
            id="doc-specialization"
            name="specialization"
            type="text"
            value={form.specialization}
            onChange={handleChange}
            maxLength={100}
            required
          />

          <label htmlFor="doc-clinic">Clinic or Hospital Name</label>
          <input
            id="doc-clinic"
            name="clinicName"
            type="text"
            value={form.clinicName}
            onChange={handleChange}
            maxLength={150}
            required
          />

          <label htmlFor="doc-password">Password</label>
          <input
            id="doc-password"
            name="password"
            type="password"
            value={form.password}
            onChange={handleChange}
            minLength={8}
            autoComplete="new-password"
            required
          />

          <label htmlFor="doc-confirm-password">Confirm Password</label>
          <input
            id="doc-confirm-password"
            name="confirmPassword"
            type="password"
            value={form.confirmPassword}
            onChange={handleChange}
            autoComplete="new-password"
            required
          />

          <p className="subtitle">
            Supporting document file uploads are deferred until private Cloud Storage (Blaze) is enabled. Structured registration metadata is submitted for admin review.
          </p>

          {message && (
            <p className="message error" role="alert">
              {message}
            </p>
          )}

          <button type="submit" disabled={loading}>
            {loading ? 'Submitting Registration...' : 'Submit Doctor Registration'}
          </button>
        </form>

        <p className="login-text">
          Already registered?{' '}
          <Link className="mode-switch" to="/doctor/login" state={location.state}>
            Doctor sign in
          </Link>
        </p>
      </section>
    </main>
  );
}

export default DoctorRegisterPage;
