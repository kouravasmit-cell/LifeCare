import { useEffect, useRef, useState } from 'react';

import { useAuth } from '../../hooks/useAuth';

const RESEND_COOLDOWN_SECONDS = 45;

export function EmailVerificationBanner() {
  const {
    currentUser,
    emailVerified,
    resendVerificationEmail,
    refreshEmailVerification,
  } = useAuth();

  if (!currentUser || emailVerified !== false) {
    return null;
  }

  return (
    <EmailVerificationBannerInner
      key={currentUser.uid}
      resendVerificationEmail={resendVerificationEmail}
      refreshEmailVerification={refreshEmailVerification}
    />
  );
}

function EmailVerificationBannerInner({
  resendVerificationEmail,
  refreshEmailVerification,
}) {
  const [busyAction, setBusyAction] = useState('');
  const [cooldownSeconds, setCooldownSeconds] = useState(0);
  const [feedback, setFeedback] = useState('');
  const [feedbackType, setFeedbackType] = useState('notice');
  const isMountedRef = useRef(true);

  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
    };
  }, []);

  useEffect(() => {
    if (cooldownSeconds <= 0) {
      return undefined;
    }
    const timer = setInterval(() => {
      if (!isMountedRef.current) {
        return;
      }
      setCooldownSeconds((prev) => (prev > 1 ? prev - 1 : 0));
    }, 1000);
    return () => clearInterval(timer);
  }, [cooldownSeconds]);

  async function handleResend() {
    if (
      busyAction ||
      cooldownSeconds > 0 ||
      typeof resendVerificationEmail !== 'function'
    ) {
      return;
    }
    setBusyAction('resend');
    setFeedback('');
    const result = await resendVerificationEmail();
    if (!isMountedRef.current || result?.stale) {
      return;
    }
    if (result?.success) {
      setCooldownSeconds(RESEND_COOLDOWN_SECONDS);
    }
    setFeedbackType(result?.success ? 'notice' : 'error');
    setFeedback(result?.message || '');
    setBusyAction('');
  }

  async function handleRefresh() {
    if (busyAction || typeof refreshEmailVerification !== 'function') {
      return;
    }
    setBusyAction('refresh');
    setFeedback('');
    const result = await refreshEmailVerification();
    if (!isMountedRef.current || result?.stale) {
      return;
    }
    setFeedbackType(
      result?.success && result?.emailVerified ? 'notice' : 'error',
    );
    setFeedback(result?.message || '');
    setBusyAction('');
  }

  return (
    <div className="records-notice" role="status" aria-live="polite">
      <p>
        <strong>Email verification required:</strong> Verify your email address
        to unlock doctor profile updates, new consent grants, record access, and
        admin actions. Patients may still revoke existing consents immediately.
      </p>
      <div className="profile-actions">
        <button
          className="records-retry-button"
          type="button"
          disabled={Boolean(busyAction) || cooldownSeconds > 0}
          onClick={handleResend}
        >
          {busyAction === 'resend'
            ? 'Sending...'
            : cooldownSeconds > 0
              ? `Resend in ${cooldownSeconds}s`
              : 'Resend Verification Email'}
        </button>
        <button
          className="records-retry-button"
          type="button"
          disabled={Boolean(busyAction)}
          onClick={handleRefresh}
        >
          {busyAction === 'refresh'
            ? 'Refreshing...'
            : 'Refresh Verification Status'}
        </button>
      </div>
      {feedback && (
        <p
          className={feedbackType === 'error' ? 'records-error' : 'records-notice'}
          role={feedbackType === 'error' ? 'alert' : 'status'}
        >
          {feedback}
        </p>
      )}
    </div>
  );
}

export default EmailVerificationBanner;
