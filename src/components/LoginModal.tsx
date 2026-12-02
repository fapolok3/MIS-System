import React, { useState, useEffect, useRef } from 'react';
import {
  Server,
  Eye,
  EyeOff,
  Loader2,
  AlertCircle,
  Lock,
  Mail,
  ArrowRight,
  ShieldCheck,
  Smartphone,
  Copy,
  Check,
  ArrowLeft,
  KeyRound,
} from 'lucide-react';
import { verifySupabaseCredentials, saveUser2FASecret } from '../lib/supabase';
import { recordSystemAccessLog } from '../utils/systemLogger';
import {
  generateTotpSecret,
  buildOtpAuthUri,
  generateTotpQrDataUrl,
  verifyTotpCode,
  formatTotpSecretForDisplay,
} from '../utils/totp';

interface LoginModalProps {
  onLoginSuccess: (authInfo?: { email: string; role?: string; rememberMe?: boolean }) => void;
  appName?: string;
  appLogo?: string;
  tagline?: string;
}

type AuthStep = 'credentials' | 'verify_2fa' | 'setup_2fa';

interface PendingAuthState {
  email: string;
  role: string;
  secret: string;
  rememberMe: boolean;
}

export const LoginModal: React.FC<LoginModalProps> = ({
  onLoginSuccess,
  appName = 'BBL DM System',
  appLogo = '',
  tagline = 'Enterprise Device Management',
}) => {
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [rememberMe, setRememberMe] = useState(true);
  const [isLoading, setIsLoading] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [showForgotNotice, setShowForgotNotice] = useState(false);

  // Two-Factor (Google Authenticator) State
  const [authStep, setAuthStep] = useState<AuthStep>('credentials');
  const [pendingAuth, setPendingAuth] = useState<PendingAuthState | null>(null);
  const [otpCode, setOtpCode] = useState('');
  const [qrDataUrl, setQrDataUrl] = useState('');
  const [copiedSecret, setCopiedSecret] = useState(false);
  const [failedAttempts, setFailedAttempts] = useState(0);
  const [cooldownUntil, setCooldownUntil] = useState<number>(0);
  const [cooldownSecondsLeft, setCooldownSecondsLeft] = useState<number>(0);

  const otpInputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    if (authStep !== 'credentials') {
      const timer = setTimeout(() => {
        otpInputRef.current?.focus();
      }, 60);
      return () => clearTimeout(timer);
    }
  }, [authStep]);

  useEffect(() => {
    if (!cooldownUntil || cooldownUntil <= Date.now()) {
      setCooldownSecondsLeft(0);
      return;
    }

    const updateRemaining = () => {
      const left = Math.max(0, Math.ceil((cooldownUntil - Date.now()) / 1000));
      setCooldownSecondsLeft(left);
      if (left === 0) {
        setFailedAttempts(0);
      }
    };

    updateRemaining();
    const interval = setInterval(updateRemaining, 500);
    return () => clearInterval(interval);
  }, [cooldownUntil]);

  const handleCredentialsSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!email || !password) return;

    setIsLoading(true);
    setErrorMsg(null);

    const res = await verifySupabaseCredentials(email, password);

    if (!res.success) {
      setIsLoading(false);
      setErrorMsg(res.message || 'Invalid credentials. Please verify and try again.');
      return;
    }

    const resolvedEmail = res.email || email.trim();
    const resolvedRole = res.role || 'admin';

    if (res.totpEnabled && res.totpSecret) {
      setPendingAuth({
        email: resolvedEmail,
        role: resolvedRole,
        secret: res.totpSecret,
        rememberMe,
      });
      setOtpCode('');
      setQrDataUrl('');
      setAuthStep('verify_2fa');
      setIsLoading(false);
      return;
    }

    // First-time Google Authenticator setup for this user
    try {
      const newSecret = generateTotpSecret();
      const otpUri = buildOtpAuthUri({
        secret: newSecret,
        accountEmail: resolvedEmail,
        issuer: appName || 'BBL DM System',
      });
      const qr = await generateTotpQrDataUrl(otpUri);
      setPendingAuth({
        email: resolvedEmail,
        role: resolvedRole,
        secret: newSecret,
        rememberMe,
      });
      setQrDataUrl(qr);
      setOtpCode('');
      setAuthStep('setup_2fa');
    } catch {
      setErrorMsg('Failed to initialize Google Authenticator QR setup. Please try again.');
    } finally {
      setIsLoading(false);
    }
  };

  const handleVerifyOtp = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!pendingAuth) return;

    if (cooldownUntil > Date.now()) {
      setErrorMsg(`Too many incorrect codes. Please wait ${cooldownSecondsLeft}s and try again.`);
      return;
    }

    const cleanCode = otpCode.replace(/\D/g, '');
    if (cleanCode.length !== 6) {
      setErrorMsg('Please enter the 6-digit code from Google Authenticator.');
      return;
    }

    setIsLoading(true);
    setErrorMsg(null);

    const isValid = await verifyTotpCode(pendingAuth.secret, cleanCode, 1);

    if (!isValid) {
      setIsLoading(false);
      const nextAttempts = failedAttempts + 1;
      setFailedAttempts(nextAttempts);
      if (nextAttempts >= 5) {
        setCooldownUntil(Date.now() + 30_000);
        setErrorMsg('Too many incorrect codes. Verification paused for 30 seconds.');
      } else {
        setErrorMsg('Invalid Google Authenticator code. Please check the current 6-digit code and try again.');
      }
      return;
    }

    if (authStep === 'setup_2fa') {
      await saveUser2FASecret(pendingAuth.email, pendingAuth.secret);
      recordSystemAccessLog(
        pendingAuth.email,
        'User Login (Google Authenticator Setup & Verified)'
      ).catch((err) => console.warn(err));
    } else {
      recordSystemAccessLog(
        pendingAuth.email,
        'User Login (Google Authenticator Verified)'
      ).catch((err) => console.warn(err));
    }

    setIsLoading(false);
    onLoginSuccess({
      email: pendingAuth.email,
      role: pendingAuth.role,
      rememberMe: pendingAuth.rememberMe,
    });
  };

  const handleBackToCredentials = () => {
    setAuthStep('credentials');
    setPendingAuth(null);
    setOtpCode('');
    setQrDataUrl('');
    setErrorMsg(null);
    setCopiedSecret(false);
  };

  const handleCopySecret = async () => {
    if (!pendingAuth?.secret) return;
    try {
      await navigator.clipboard.writeText(pendingAuth.secret);
      setCopiedSecret(true);
      setTimeout(() => setCopiedSecret(false), 2000);
    } catch {
      // Fallback ignored if clipboard blocked
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4 sm:p-6 bg-slate-950 text-slate-100 overflow-y-auto font-sans">
      {/* Subtle Indigo & Slate Gradient Mesh */}
      <div className="absolute -top-32 -left-32 w-96 h-96 bg-indigo-600/25 rounded-full blur-3xl pointer-events-none" />
      <div className="absolute -bottom-32 -right-32 w-96 h-96 bg-indigo-900/30 rounded-full blur-3xl pointer-events-none" />
      <div className="absolute top-1/2 left-1/2 -translate-x-1/2 -translate-y-1/2 w-[600px] h-[600px] bg-indigo-950/40 rounded-full blur-[120px] pointer-events-none" />
      <div className="absolute inset-0 bg-[radial-gradient(#ffffff08_1px,transparent_1px)] [background-size:20px_20px] pointer-events-none" />

      {/* Main Single Centered Login Card */}
      <div className="relative w-full max-w-md my-auto rounded-2xl overflow-hidden shadow-2xl border border-indigo-500/20 bg-slate-900/95 backdrop-blur-xl z-10 transition-all">
        {/* Top Header with App Branding */}
        <div className="bg-gradient-to-b from-indigo-900/50 via-slate-900/80 to-transparent p-6 sm:p-8 pb-4 text-center border-b border-indigo-500/10">
          <div className="inline-flex items-center justify-center mb-3.5">
            {appLogo ? (
              <img
                src={appLogo}
                alt={appName}
                className="w-14 h-14 rounded-2xl object-contain bg-white/10 p-1.5 border border-white/20 shadow-lg backdrop-blur-md"
                referrerPolicy="no-referrer"
              />
            ) : (
              <div className="p-3 bg-indigo-600/30 border border-indigo-400/30 rounded-2xl text-indigo-300 shadow-lg shadow-indigo-600/20">
                {authStep === 'credentials' ? (
                  <Server className="w-7 h-7" />
                ) : (
                  <ShieldCheck className="w-7 h-7 text-emerald-300" />
                )}
              </div>
            )}
          </div>

          <h1 className="text-xl font-bold tracking-tight text-white">{appName}</h1>
          <p className="text-xs text-indigo-200/75 font-medium mt-1">{tagline}</p>

          <div className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-indigo-500/10 border border-indigo-500/20 text-indigo-300 text-xs font-semibold mt-4">
            {authStep === 'credentials' ? (
              <>
                <span>Welcome Back</span>
                <span>👋</span>
              </>
            ) : authStep === 'setup_2fa' ? (
              <>
                <Smartphone className="w-3.5 h-3.5 text-emerald-300" />
                <span>Setup Google Authenticator</span>
              </>
            ) : (
              <>
                <ShieldCheck className="w-3.5 h-3.5 text-emerald-300" />
                <span>Google Authenticator 2FA</span>
              </>
            )}
          </div>
        </div>

        {/* Body */}
        <div className="p-6 sm:p-8 pt-4">
          {authStep === 'credentials' ? (
            <>
              <div className="mb-4 text-center">
                <h2 className="text-sm font-semibold text-slate-200">Sign in to your account</h2>
                <p className="text-xs text-slate-400 mt-0.5">
                  Enter your credentials to continue to authenticator verification
                </p>
              </div>

              {errorMsg && (
                <div className="mb-4 bg-rose-950/60 border border-rose-800 text-rose-300 text-xs p-3 rounded-xl flex items-start gap-2 animate-in fade-in">
                  <AlertCircle className="w-4 h-4 text-rose-400 shrink-0 mt-0.5" />
                  <span className="leading-tight">{errorMsg}</span>
                </div>
              )}

              <form onSubmit={handleCredentialsSubmit} className="space-y-4">
                <div>
                  <label className="block text-[11px] font-bold text-slate-300 uppercase tracking-wider mb-1.5">
                    Email / Username
                  </label>
                  <div className="relative">
                    <div className="absolute inset-y-0 left-0 pl-3.5 flex items-center pointer-events-none text-slate-400">
                      <Mail className="w-4 h-4" />
                    </div>
                    <input
                      type="text"
                      value={email}
                      onChange={(e) => setEmail(e.target.value)}
                      placeholder="Enter email or username"
                      required
                      className="w-full bg-slate-800/80 border border-slate-700 rounded-xl pl-10 pr-3.5 py-2.5 text-sm text-white placeholder:text-slate-500 focus:outline-none focus:ring-2 focus:ring-indigo-500 focus:border-indigo-500 transition shadow-xs"
                    />
                  </div>
                </div>

                <div>
                  <label className="block text-[11px] font-bold text-slate-300 uppercase tracking-wider mb-1.5">
                    Password
                  </label>
                  <div className="relative">
                    <div className="absolute inset-y-0 left-0 pl-3.5 flex items-center pointer-events-none text-slate-400">
                      <Lock className="w-4 h-4" />
                    </div>
                    <input
                      type={showPassword ? 'text' : 'password'}
                      value={password}
                      onChange={(e) => setPassword(e.target.value)}
                      placeholder="Enter password"
                      required
                      className="w-full bg-slate-800/80 border border-slate-700 rounded-xl pl-10 pr-11 py-2.5 text-sm text-white placeholder:text-slate-500 focus:outline-none focus:ring-2 focus:ring-indigo-500 focus:border-indigo-500 transition shadow-xs"
                    />
                    <button
                      type="button"
                      onClick={() => setShowPassword(!showPassword)}
                      className="absolute inset-y-0 right-0 pr-3.5 flex items-center text-slate-400 hover:text-white transition cursor-pointer"
                      title={showPassword ? 'Hide password' : 'Show password'}
                    >
                      {showPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                    </button>
                  </div>
                </div>

                {/* Options Row */}
                <div className="flex items-center justify-between text-xs pt-0.5">
                  <label className="flex items-center gap-2 text-slate-300 cursor-pointer select-none">
                    <input
                      type="checkbox"
                      checked={rememberMe}
                      onChange={(e) => setRememberMe(e.target.checked)}
                      className="w-3.5 h-3.5 rounded border-slate-700 text-indigo-600 focus:ring-indigo-500 bg-slate-800 cursor-pointer"
                    />
                    <span className="font-medium text-slate-300">Remember me</span>
                  </label>

                  <button
                    type="button"
                    onClick={() => setShowForgotNotice(true)}
                    className="font-semibold text-indigo-400 hover:text-indigo-300 hover:underline transition cursor-pointer"
                  >
                    Forgot Password?
                  </button>
                </div>

                {/* Submit Button */}
                <button
                  type="submit"
                  disabled={isLoading}
                  className="w-full bg-indigo-600 hover:bg-indigo-500 active:scale-[0.99] disabled:opacity-75 disabled:pointer-events-none text-white font-bold py-3 px-4 rounded-xl shadow-lg shadow-indigo-600/30 flex items-center justify-center gap-2 transition cursor-pointer text-sm mt-2"
                >
                  {isLoading ? (
                    <>
                      <Loader2 className="w-4 h-4 animate-spin" />
                      <span>Verifying Credentials...</span>
                    </>
                  ) : (
                    <>
                      <span>Continue to Authenticator</span>
                      <ArrowRight className="w-4 h-4" />
                    </>
                  )}
                </button>
              </form>
            </>
          ) : (
            <>
              <div className="mb-4 text-center">
                <h2 className="text-sm font-semibold text-white">
                  {authStep === 'setup_2fa'
                    ? 'Link Google Authenticator App'
                    : 'Two-Step Verification'}
                </h2>
                <p className="text-xs text-slate-400 mt-1">
                  {authStep === 'setup_2fa'
                    ? 'Scan the QR code below with Google Authenticator on your phone, then enter the 6-digit code.'
                    : 'Open Google Authenticator on your phone and enter the current 6-digit code.'}
                </p>
                {pendingAuth?.email && (
                  <div className="mt-2 inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-md bg-slate-800 border border-slate-700 text-[11px] font-mono text-indigo-300">
                    <Mail className="w-3 h-3" />
                    <span>{pendingAuth.email}</span>
                  </div>
                )}
              </div>

              {errorMsg && (
                <div className="mb-4 bg-rose-950/60 border border-rose-800 text-rose-300 text-xs p-3 rounded-xl flex items-start gap-2 animate-in fade-in">
                  <AlertCircle className="w-4 h-4 text-rose-400 shrink-0 mt-0.5" />
                  <span className="leading-tight">{errorMsg}</span>
                </div>
              )}

              {/* First-time Setup QR Code & Manual Key */}
              {authStep === 'setup_2fa' && pendingAuth && (
                <div className="mb-4 p-3.5 rounded-xl bg-slate-800/70 border border-slate-700/80 space-y-3">
                  {qrDataUrl && (
                    <div className="flex flex-col items-center">
                      <div className="p-2.5 bg-white rounded-xl shadow-md">
                        <img
                          src={qrDataUrl}
                          alt="Google Authenticator QR Code"
                          className="w-40 h-40 block"
                        />
                      </div>
                      <span className="text-[10px] text-slate-400 mt-2">
                        Google Authenticator → <strong className="text-slate-200">+</strong> →{' '}
                        <strong className="text-slate-200">Scan a QR code</strong>
                      </span>
                    </div>
                  )}

                  <div className="pt-2 border-t border-slate-700/70">
                    <div className="flex items-center justify-between text-[10px] text-slate-400 uppercase font-bold mb-1">
                      <span className="flex items-center gap-1">
                        <KeyRound className="w-3 h-3 text-indigo-400" /> Manual Setup Key
                      </span>
                      <button
                        type="button"
                        onClick={handleCopySecret}
                        className="inline-flex items-center gap-1 text-indigo-300 hover:text-white transition cursor-pointer normal-case font-semibold"
                      >
                        {copiedSecret ? (
                          <>
                            <Check className="w-3 h-3 text-emerald-400" />
                            <span className="text-emerald-400">Copied</span>
                          </>
                        ) : (
                          <>
                            <Copy className="w-3 h-3" />
                            <span>Copy Key</span>
                          </>
                        )}
                      </button>
                    </div>
                    <div className="bg-slate-950/90 border border-slate-700 rounded-lg px-2.5 py-1.5 text-[11px] font-mono text-emerald-300 tracking-wider text-center select-all break-all">
                      {formatTotpSecretForDisplay(pendingAuth.secret)}
                    </div>
                    <p className="text-[10px] text-amber-300/90 mt-1.5 text-center">
                      Save this key safely — this QR setup appears once; all devices will ask for OTP only afterward.
                    </p>
                  </div>
                </div>
              )}

              <form onSubmit={handleVerifyOtp} className="space-y-4">
                <div>
                  <label className="block text-[11px] font-bold text-slate-300 uppercase tracking-wider mb-1.5 text-center">
                    Google Authenticator 6-Digit Code
                  </label>
                  <input
                    ref={otpInputRef}
                    type="text"
                    inputMode="numeric"
                    autoComplete="one-time-code"
                    maxLength={6}
                    value={otpCode}
                    onChange={(e) => {
                      const digits = e.target.value.replace(/\D/g, '').slice(0, 6);
                      setOtpCode(digits);
                      if (errorMsg) setErrorMsg(null);
                    }}
                    placeholder="000000"
                    required
                    className="w-full bg-slate-800/90 border border-slate-600 rounded-xl px-4 py-3 text-center text-2xl font-mono font-bold tracking-[0.45em] text-white placeholder:text-slate-600 focus:outline-none focus:ring-2 focus:ring-emerald-500 focus:border-emerald-500 transition shadow-xs"
                  />
                </div>

                <button
                  type="submit"
                  disabled={isLoading || otpCode.length !== 6 || cooldownSecondsLeft > 0}
                  className="w-full bg-emerald-600 hover:bg-emerald-500 active:scale-[0.99] disabled:opacity-60 disabled:pointer-events-none text-white font-bold py-3 px-4 rounded-xl shadow-lg shadow-emerald-600/30 flex items-center justify-center gap-2 transition cursor-pointer text-sm"
                >
                  {isLoading ? (
                    <>
                      <Loader2 className="w-4 h-4 animate-spin" />
                      <span>Verifying Code...</span>
                    </>
                  ) : cooldownSecondsLeft > 0 ? (
                    <span>Wait {cooldownSecondsLeft}s...</span>
                  ) : (
                    <>
                      <ShieldCheck className="w-4 h-4" />
                      <span>
                        {authStep === 'setup_2fa'
                          ? 'Activate 2FA & Sign In'
                          : 'Verify Code & Sign In'}
                      </span>
                    </>
                  )}
                </button>

                <button
                  type="button"
                  onClick={handleBackToCredentials}
                  className="w-full py-2 text-xs font-semibold text-slate-400 hover:text-white transition flex items-center justify-center gap-1.5 cursor-pointer"
                >
                  <ArrowLeft className="w-3.5 h-3.5" />
                  <span>Back to Email & Password</span>
                </button>
              </form>
            </>
          )}
        </div>
      </div>

      {/* Forgot Password Modal Dialog */}
      {showForgotNotice && (
        <div className="fixed inset-0 z-50 bg-slate-950/80 backdrop-blur-sm flex items-center justify-center p-4">
          <div className="bg-slate-900 border border-slate-800 rounded-xl max-w-sm w-full p-5 shadow-2xl animate-in zoom-in-95">
            <div className="w-9 h-9 rounded-full bg-indigo-950 text-indigo-400 flex items-center justify-center mb-2.5">
              <Lock className="w-4 h-4" />
            </div>
            <h3 className="text-sm font-bold text-white">Password Reset Notice</h3>
            <p className="text-xs text-slate-400 mt-1.5 leading-relaxed">
              For security compliance, please contact your <strong>System Administrator</strong> or
              IT Helpdesk to request a credential reset.
            </p>
            <div className="mt-4 flex justify-end">
              <button
                type="button"
                onClick={() => setShowForgotNotice(false)}
                className="px-3.5 py-1.5 bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-semibold rounded-lg transition cursor-pointer"
              >
                Understood
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
