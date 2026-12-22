
import { useCallback, useEffect, useRef, useState } from 'react';
import {
  ArrowRight,
  Eye,
  EyeOff,
  LockKeyhole,
  Mail,
} from 'lucide-react';

import {
  Link,
  useLocation,
  useNavigate,
} from 'react-router-dom';

import { getIdTokenResult } from 'firebase/auth';

import AuthLayout from '../../components/auth/AuthLayout';

import {
  loginUser,
  loginWithGoogle,
  completeGoogleRedirect,
  logoutUser,
  resetPassword,
} from '../../services/authService';

import { getUserProfileIfExists } from '../../services/userService';

function Login() {
  const navigate = useNavigate();
  const location = useLocation();

  const [values, setValues] = useState({
    email: '',
    password: '',
    remember: true,
  });

  const [errors, setErrors] = useState({});
  const [notice, setNotice] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [loading, setLoading] = useState(false);
  const redirectProcessed = useRef(false);

  // Common login process for email and Google authentication
  const handleAuthenticatedUser = useCallback(async (
    user,
    { allowGoogleRegistration = false } = {}
  ) => {
    // Step 1: Check email verification
    if (!user.emailVerified) {
      await logoutUser();

      setNotice(
        'Please verify your email address before logging in. Check your inbox for the verification email.'
      );

      return;
    }

    // Step 2: Refresh Firebase token and check admin claim
    const tokenResult = await getIdTokenResult(user, true);

    const isAdmin = tokenResult.claims.admin === true;

    // Step 3: Admin dashboard redirection
    if (isAdmin) {
      const requestedPath = location.state?.from?.pathname;

      const destination =
        requestedPath && requestedPath.startsWith('/admin')
          ? requestedPath
          : '/admin';

      navigate(destination, { replace: true });
      return;
    }

    // Step 4: Retrieve normal user Firestore profile
    const profile = await getUserProfileIfExists(user.uid);

    if (!profile && allowGoogleRegistration) {
      navigate('/register?googleProfile=required', { replace: true });
      return;
    }

    if (!profile) {
      throw new Error('Your account profile was not found. Please contact support.');
    }

    // Step 5: Check account status
    if (profile.status !== 'active') {
      await logoutUser();

      setNotice(
        'Your account is not active. Please contact support.'
      );

      return;
    }

    // Step 6: Determine user workspace
    const role = profile.defaultWorkspace;

    if (role !== 'provider' && role !== 'seeker') {
      await logoutUser();

      setNotice(
        'Your account workspace is invalid. Please contact support.'
      );

      return;
    }

    // Step 7: Determine dashboard destination
    const defaultDestination =
      role === 'seeker'
        ? '/seeker/dashboard'
        : '/provider/dashboard';

    const requestedPath = location.state?.from?.pathname;

    const destination =
      requestedPath &&
      (role === 'provider'
        ? requestedPath.startsWith('/provider')
        : requestedPath.startsWith('/seeker'))
        ? requestedPath
        : defaultDestination;

    navigate(destination, { replace: true });
  }, [location.state, navigate]);

  useEffect(() => {
    let active = true;

    const processRedirectResult = async () => {
      try {
        const result = await completeGoogleRedirect();

        if (!active || !result || redirectProcessed.current) return;
        redirectProcessed.current = true;
        setLoading(true);
        await handleAuthenticatedUser(result.user, {
          allowGoogleRegistration: true,
        });
      } catch (error) {
        if (!active) return;
        console.error('Google redirect sign-in failed:', {
          code: error.code || 'unknown',
          message: error.message || 'No error message provided',
        });
        setNotice(googleAuthErrorMessage(error.code));
      } finally {
        if (active) setLoading(false);
      }
    };

    processRedirectResult();
    return () => {
      active = false;
    };
  }, [handleAuthenticatedUser]);

  // Update input values
  const updateValue = (event) => {
    const { name, value, checked, type } = event.target;

    setValues((current) => ({
      ...current,
      [name]: type === 'checkbox' ? checked : value,
    }));

    setErrors((current) => ({
      ...current,
      [name]: '',
    }));

    setNotice('');
  };

  // Email and password login
  const handleSubmit = async (event) => {
    event.preventDefault();

    const nextErrors = {};

    if (!values.email.trim()) {
      nextErrors.email = 'Enter your business email.';
    } else if (
      !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(values.email.trim())
    ) {
      nextErrors.email = 'Enter a valid email address.';
    }

    if (!values.password) {
      nextErrors.password = 'Enter your password.';
    } else if (values.password.length < 8) {
      nextErrors.password = 'Password must be at least 8 characters.';
    }

    setErrors(nextErrors);

    if (Object.keys(nextErrors).length) return;

    setLoading(true);
    setNotice('');

    try {
      const user = await loginUser(
        values.email.trim(),
        values.password,
        values.remember
      );

      await handleAuthenticatedUser(user);
    } catch (error) {
      console.error('Login error:', error.code || 'unknown');

      const errorMessages = {
        'auth/invalid-credential': 'Invalid email or password.',
        'auth/user-not-found': 'No account found with this email.',
        'auth/wrong-password': 'Incorrect password.',
        'auth/too-many-requests':
          'Too many attempts. Please try again later.',
        'auth/network-request-failed':
          'Network error. Check your internet connection.',
        'auth/user-disabled':
          'This account has been disabled.',
      };

      setNotice(
        errorMessages[error.code] ||
        'Login failed. Please try again.'
      );
    } finally {
      setLoading(false);
    }
  };

  // Continue with Google
  const handleGoogleLogin = async () => {
    setLoading(true);
    setNotice('');
    setErrors({});

    try {
      await loginWithGoogle(values.remember);
    } catch (error) {
      console.error('Google sign-in redirect failed:', {
        code: error.code || 'unknown',
        message: error.message || 'No error message provided',
      });
      setNotice(googleAuthErrorMessage(error.code));
    } finally {
      setLoading(false);
    }
  };

  // Forgot password
  const handleForgotPassword = async () => {
    const email = values.email.trim();

    if (!email) {
      setErrors({
        email: 'Enter your email address first.',
      });
      return;
    }

    try {
      setLoading(true);
      setNotice('');

      await resetPassword(email);

      setNotice(
        'Password reset email sent. Please check your inbox.'
      );
    } catch (error) {
      console.error('Password reset error:', error);

      setNotice(
        error.code === 'auth/user-not-found'
          ? 'No account found with this email.'
          : 'Unable to send password reset email. Please try again.'
      );
    } finally {
      setLoading(false);
    }
  };

  return (
    <AuthLayout>
      <div className="auth-form-heading">
        <span className="kicker">Provider & seeker access</span>

        <h2>Welcome Back!</h2>

        <p>
          Sign in to continue to your CapacitySwap workspace.
        </p>
      </div>

      {/* Google Login */}
      <button
        type="button"
        className="btn btn-ghost auth-submit google-login-button"
        onClick={handleGoogleLogin}
        disabled={loading}
      >
        <svg className="google-icon" viewBox="0 0 24 24" aria-hidden="true">
          <path fill="#4285F4" d="M22.56 12.25c0-.78-.07-1.53-.2-2.25H12v4.26h5.92c-.26 1.37-1.04 2.53-2.21 3.31v2.77h3.57c2.08-1.92 3.28-4.75 3.28-8.09z" />
          <path fill="#34A853" d="M12 23c2.97 0 5.46-.98 7.28-2.66l-3.57-2.77c-.98.66-2.23 1.06-3.71 1.06-2.86 0-5.29-1.93-6.16-4.53H2.15v2.84A11 11 0 0012 23z" />
          <path fill="#FBBC05" d="M5.84 14.1A6.6 6.6 0 015.5 12c0-.73.12-1.43.34-2.1V7.06H2.15A11 11 0 001 12c0 1.78.43 3.47 1.15 4.94l3.69-2.84z" />
          <path fill="#EA4335" d="M12 5.36c1.62 0 3.06.56 4.21 1.64l3.15-3.15C17.45 2.09 14.97 1 12 1 7.73 1 4.03 3.45 2.15 7.06l3.69 2.84c.87-2.6 3.3-4.54 6.16-4.54z" />
        </svg>

        {loading ? 'Please wait...' : 'Continue with Google'}
      </button>

      <div className="auth-divider">
        <span>OR CONTINUE WITH EMAIL</span>
      </div>

      {/* Email Login */}
      <form
        className="auth-form"
        onSubmit={handleSubmit}
        noValidate
      >
        <div className="field-group">
          <label htmlFor="login-email">
            Email address
          </label>

          <div
            className={`input-with-icon ${
              errors.email ? 'has-error' : ''
            }`}
          >
            <Mail size={17} aria-hidden="true" />

            <input
              id="login-email"
              name="email"
              type="email"
              autoComplete="username"
              placeholder="name@company.com"
              value={values.email}
              onChange={updateValue}
              aria-invalid={Boolean(errors.email)}
            />
          </div>

          {errors.email && (
            <span className="field-error">
              {errors.email}
            </span>
          )}
        </div>

        <div className="field-group">
          <div className="field-label-row">
            <label htmlFor="login-password">
              Password
            </label>

            <button
              type="button"
              className="text-link forgot-link"
              onClick={handleForgotPassword}
              disabled={loading}
            >
              Forgot password?
            </button>
          </div>

          <div
            className={`input-with-icon ${
              errors.password ? 'has-error' : ''
            }`}
          >
            <LockKeyhole size={17} aria-hidden="true" />

            <input
              id="login-password"
              name="password"
              type={showPassword ? 'text' : 'password'}
              autoComplete="current-password"
              placeholder="Enter your password"
              value={values.password}
              onChange={updateValue}
              aria-invalid={Boolean(errors.password)}
            />

            <button
              type="button"
              className="input-icon-button"
              onClick={() =>
                setShowPassword((value) => !value)
              }
              aria-label={
                showPassword ? 'Hide password' : 'Show password'
              }
            >
              {showPassword ? (
                <EyeOff size={17} />
              ) : (
                <Eye size={17} />
              )}
            </button>
          </div>

          {errors.password && (
            <span className="field-error">
              {errors.password}
            </span>
          )}
        </div>

        <div className="auth-options">
          <label className="checkbox-label">
            <input
              type="checkbox"
              name="remember"
              checked={values.remember}
              onChange={updateValue}
            />

            <span>Remember me</span>
          </label>
        </div>

        {notice && (
          <p className="auth-inline-notice" role="alert">
            {notice}
          </p>
        )}

        <button
          type="submit"
          className="btn btn-primary auth-submit"
          disabled={loading}
        >
          {loading ? 'Please wait...' : 'Login'}

          {!loading && <ArrowRight size={17} />}
        </button>
      </form>

      <p className="auth-switch">
        New to CapacitySwap?{' '}
        <Link to="/register">Create an account</Link>
      </p>
    </AuthLayout>
  );
}

function googleAuthErrorMessage(code) {
  const errorMessages = {
    'auth/popup-closed-by-user': 'Google sign-in was cancelled. Please try again.',
    'auth/cancelled-popup-request': 'A sign-in request is already running.',
    'auth/redirect-cancelled-by-user': 'Google sign-in was cancelled. Please try again.',
    'auth/redirect-operation-pending': 'A Google sign-in request is already running.',
    'auth/operation-not-supported-in-this-environment':
      'Google sign-in is not supported in this browser context.',
    'auth/web-storage-unsupported':
      'This browser cannot complete the Google sign-in redirect.',
    'auth/unauthorized-domain': 'This website domain is not authorized for Google sign-in.',
    'auth/operation-not-allowed': 'Google sign-in is not enabled for this Firebase project.',
    'auth/invalid-api-key':
      'Firebase Authentication is not configured correctly for this application.',
    'auth/invalid-oauth-client-id':
      'Google sign-in configuration is invalid. Check the Firebase provider settings.',
    'auth/network-request-failed': 'Network error. Check your internet connection and try again.',
    'auth/account-exists-with-different-credential':
      'An account already exists with this email. Sign in using your original method.',
    'auth/popup-blocked': 'Your browser blocked the sign-in window. Please try again.',
    'auth/unsupported-persistence-type': 'This browser cannot keep the selected sign-in session.',
    'profile/incomplete':
      'Your Google account has an incomplete saved company profile. Please contact support.',
  };

  return errorMessages[code] || 'Google sign-in failed. Please try again.';
}

export default Login;
