import { useEffect, useState, type FormEvent } from 'react';
import { ArrowLeft, KeyRound, Lock, ShieldCheck, UserPlus } from 'lucide-react';
import { motion } from 'motion/react';
import { toast } from 'sonner';
import { apiFetch, setAuthToken } from '../../lib/api.ts';
import type { AuthUser, SchoolProfile } from '../../types/domain.ts';
import { EDITORIAL_EASE, PortalPanelTransition } from '../motion/MotionPrimitives.tsx';

interface PortalAuthGateProps {
  school: SchoolProfile;
  initialTab?: 'login' | 'apply';
  onAuthenticated: (user: AuthUser) => void;
  onBackToSite: () => void;
}

export function PortalAuthGate({ school, initialTab = 'login', onAuthenticated, onBackToSite }: PortalAuthGateProps) {
  const [tab, setTab] = useState<'login' | 'pin' | 'register' | 'recover'>(initialTab === 'apply' ? 'register' : 'login');
  const [initialized, setInitialized] = useState<boolean>(true);
  const [initPasscode, setInitPasscode] = useState('');
  const [loginForm, setLoginForm] = useState({ identifier: '', password: '' });
  const [pinForm, setPinForm] = useState({ admissionNumber: 'LHC/2025/0211', pin: '' });
  const [regForm, setRegForm] = useState({ fullName: '', email: '', phone: '', password: '' });
  const [recoverEmail, setRecoverEmail] = useState('');
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    apiFetch<{ initialized: boolean }>('/api/auth/setup-status')
      .then((res) => setInitialized(res.initialized))
      .catch(() => {});
  }, []);

  const handleInitialize = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    try {
      await toast.promise(
        apiFetch<{ token: string; user: AuthUser; message: string }>('/api/auth/initialize-system', {
          method: 'POST',
          body: JSON.stringify({ passcode: initPasscode }),
        }).then((res) => {
          setAuthToken(res.token);
          setInitialized(true);
          onAuthenticated(res.user);
          return res;
        }),
        {
          loading: 'Initializing institutional credentials...',
          success: (res) => res.message || 'Workspace initialized and signed in.',
          error: (err) => (err instanceof Error ? err.message : 'Unable to initialize portal.'),
        }
      );
    } finally {
      setBusy(false);
    }
  };

  const handleLogin = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    try {
      await toast.promise(
        apiFetch<{ token: string; user: AuthUser }>('/api/auth/login', {
          method: 'POST',
          body: JSON.stringify(loginForm),
        }).then((res) => {
          setAuthToken(res.token);
          onAuthenticated(res.user);
          return res;
        }),
        {
          loading: 'Verifying school credentials...',
          success: (res) => `Welcome back, ${res.user.fullName}.`,
          error: (err) => (err instanceof Error ? err.message : 'Sign-in failed.'),
        }
      );
    } finally {
      setBusy(false);
    }
  };

  const handlePinLogin = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    try {
      await toast.promise(
        apiFetch<{ token: string; user: AuthUser }>('/api/auth/student-pin-login', {
          method: 'POST',
          body: JSON.stringify(pinForm),
        }).then((res) => {
          setAuthToken(res.token);
          onAuthenticated(res.user);
          return res;
        }),
        {
          loading: 'Validating student admission number and PIN...',
          success: (res) => `Student session opened for ${res.user.fullName}.`,
          error: (err) => (err instanceof Error ? err.message : 'Student PIN sign-in failed.'),
        }
      );
    } finally {
      setBusy(false);
    }
  };

  const handleRegisterApplicant = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    try {
      await toast.promise(
        apiFetch<{ token: string; user: AuthUser }>('/api/auth/register-applicant', {
          method: 'POST',
          body: JSON.stringify(regForm),
        }).then((res) => {
          setAuthToken(res.token);
          onAuthenticated(res.user);
          return res;
        }),
        {
          loading: 'Creating prospective applicant account...',
          success: 'Applicant account created successfully.',
          error: (err) => (err instanceof Error ? err.message : 'Registration failed.'),
        }
      );
    } finally {
      setBusy(false);
    }
  };

  const handleRecover = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    try {
      await toast.promise(
        apiFetch<{ message: string }>('/api/auth/recover-request', {
          method: 'POST',
          body: JSON.stringify({ email: recoverEmail }),
        }),
        {
          loading: 'Logging password recovery request...',
          success: (res) => res.message,
          error: (err) => (err instanceof Error ? err.message : 'Recovery request failed.'),
        }
      );
      setRecoverEmail('');
    } finally {
      setBusy(false);
    }
  };

  const personas = [
    { label: 'Proprietor / System Owner', email: 'proprietor@lagosheritage.edu.ng' },
    { label: 'Principal (Academic & Operations)', email: 'principal@lagosheritage.edu.ng' },
    { label: 'Finance / Bursar (Ledger & Remita)', email: 'bursar@lagosheritage.edu.ng' },
    { label: 'Academic Admin / VP', email: 'academics@lagosheritage.edu.ng' },
    { label: 'Admissions Officer', email: 'admissions@lagosheritage.edu.ng' },
    { label: 'Teacher (Maths & Physics)', email: 'c.okafor@lagosheritage.edu.ng' },
    { label: 'Parent / Guardian (2 children)', email: 'folake.adeyemi@example.ng' },
    { label: 'Enrolled Student (SS1A)', email: 'tobi.adeyemi@student.lagosheritage.edu.ng' },
    { label: 'Prospective Applicant', email: 'chinedu.parent@example.ng' },
  ];

  const tabs: Array<{ id: 'login' | 'pin' | 'register' | 'recover'; label: string }> = [
    { id: 'login', label: 'Sign In' },
    { id: 'pin', label: 'Student PIN' },
    { id: 'register', label: 'New Applicant' },
    { id: 'recover', label: 'Recovery' },
  ];

  return (
    <div className="min-h-screen bg-[#F5F2EB] text-[#292A26] flex flex-col">
      <header className="bg-[#FCFBF8] border-b border-[#C8C4BA]">
        <div className="editorial-container h-16 flex flex-wrap items-center justify-between gap-2">
          <button
            type="button"
            onClick={onBackToSite}
            className="inline-flex items-center gap-2 text-xs sm:text-sm font-medium text-[#5F6058] hover:text-[#292A26] transition-colors"
          >
            <ArrowLeft className="w-4 h-4 shrink-0" />
            <span className="truncate">Back to {school.schoolName}</span>
          </button>
          <span className="editorial-kicker text-[#8E6E46]">Digital School Portal &amp; Admissions Gateway</span>
        </div>
      </header>

      <main className="flex-1 editorial-container py-10 sm:py-14 grid grid-cols-1 lg:grid-cols-12 gap-8 lg:gap-12 items-start">
        {/* Left: Institutional Access Architecture & Account Shortcuts */}
        <div className="lg:col-span-5 min-w-0 space-y-6">
          <div className="space-y-3">
            <p className="editorial-kicker text-[#8E6E46]">Verified School Access</p>
            <h1 className="font-serif text-3xl sm:text-4xl text-[#292A26]">{school.schoolName} Portal</h1>
            <p className="text-sm text-[#5F6058] leading-relaxed max-w-prose">
              Public registration opens a Prospective Applicant account. Enrolled Student and Guardian permissions
              originate exclusively from verified school registry records.
            </p>
          </div>

          {!initialized && (
            <form onSubmit={handleInitialize} className="bg-[#FCFBF8] border border-[#14532D] p-5 sm:p-6 space-y-3.5">
              <div className="flex items-center gap-2 text-[#14532D] font-semibold text-sm">
                <ShieldCheck className="w-4 h-4 shrink-0" />
                <span>First-Run Portal Passcode Activation</span>
              </div>
              <p className="text-xs text-[#5F6058] leading-relaxed">
                Choose a master passcode (min. 6 characters) to activate school administrator, staff, guardian, and student accounts in the college registry.
              </p>
              <input
                type="password"
                required
                minLength={6}
                placeholder="Set your chosen passcode..."
                value={initPasscode}
                onChange={(e) => setInitPasscode(e.target.value)}
                className="w-full px-3.5 py-2.5 bg-[#F5F2EB] border border-[#C8C4BA] text-sm focus:outline-none focus:border-[#14532D]"
              />
              <button
                type="submit"
                disabled={busy}
                className="w-full py-2.5 bg-[#14532D] text-[#FCFBF8] text-xs font-medium tracking-[0.06em] uppercase hover:bg-[#0F3F22] disabled:opacity-50 transition-colors"
              >
                {busy ? 'Activating...' : 'Initialize & Sign In as Principal'}
              </button>
            </form>
          )}

          <div className="bg-[#FCFBF8] border border-[#C8C4BA] p-5 sm:p-6 space-y-4">
            <p className="editorial-kicker text-[#5F6058]">Role Quick-Select Directory</p>
            <div className="divide-y divide-[#C8C4BA] border-y border-[#C8C4BA]">
              {personas.map((p) => (
                <button
                  key={p.email}
                  type="button"
                  onClick={() => {
                    setTab('login');
                    setLoginForm((prev) => ({ ...prev, identifier: p.email }));
                    toast.info(`Selected account ${p.email}`);
                  }}
                  className="w-full min-w-0 text-left py-2.5 px-1.5 hover:bg-[#F5F2EB] transition-colors flex flex-col sm:flex-row sm:items-center justify-between gap-1 text-xs"
                >
                  <span className="font-medium text-[#292A26] shrink-0">{p.label}</span>
                  <span className="font-mono text-[#5F6058] truncate min-w-0">{p.email}</span>
                </button>
              ))}
            </div>
            <p className="text-xs text-[#5F6058] leading-relaxed">
              Minor student without email? Switch to <strong>Student PIN</strong> with Admission No{' '}
              <span className="font-mono text-[#292A26]">LHC/2025/0211</span> and PIN{' '}
              <span className="font-mono text-[#292A26]">2026</span>.
            </p>
          </div>
        </div>

        {/* Right: Authentication Panel */}
        <div className="lg:col-span-7 min-w-0 bg-[#FCFBF8] border border-[#C8C4BA] p-6 sm:p-8 space-y-6">
          <div className="flex flex-wrap items-center gap-6 border-b border-[#C8C4BA] pb-2">
            {tabs.map((item) => {
              const isActive = tab === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => setTab(item.id)}
                  className={`relative pb-2.5 text-xs sm:text-sm font-medium whitespace-nowrap transition-colors ${
                    isActive ? 'text-[#14532D]' : 'text-[#5F6058] hover:text-[#292A26]'
                  }`}
                >
                  <span>{item.label}</span>
                  {isActive && (
                    <motion.span
                      layoutId="auth-tab-underline"
                      transition={{ duration: 0.24, ease: EDITORIAL_EASE }}
                      className="absolute left-0 right-0 -bottom-[9px] h-[2px] bg-[#14532D]"
                    />
                  )}
                </button>
              );
            })}
          </div>

          <PortalPanelTransition panelKey={tab}>
            {tab === 'login' && (
              <form onSubmit={handleLogin} className="space-y-4">
                <div className="flex items-center gap-2 text-[#292A26] font-serif text-xl">
                  <Lock className="w-4 h-4 text-[#14532D] shrink-0" />
                  <span>Sign In with School Account</span>
                </div>
                <div>
                  <label className="block text-xs font-medium text-[#5F6058] mb-1.5">Registered Email or Username</label>
                  <input
                    required
                    value={loginForm.identifier}
                    onChange={(e) => setLoginForm({ ...loginForm, identifier: e.target.value })}
                    placeholder="e.g. folake.adeyemi@example.ng"
                    className="w-full px-3.5 py-2.5 bg-[#F5F2EB] border border-[#C8C4BA] text-sm focus:outline-none focus:border-[#14532D]"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-[#5F6058] mb-1.5">Password</label>
                  <input
                    type="password"
                    required
                    value={loginForm.password}
                    onChange={(e) => setLoginForm({ ...loginForm, password: e.target.value })}
                    className="w-full px-3.5 py-2.5 bg-[#F5F2EB] border border-[#C8C4BA] text-sm focus:outline-none focus:border-[#14532D]"
                  />
                </div>
                <button
                  type="submit"
                  disabled={busy}
                  className="w-full py-3 bg-[#14532D] text-[#FCFBF8] text-xs font-medium tracking-[0.06em] uppercase hover:bg-[#0F3F22] disabled:opacity-50 transition-colors"
                >
                  {busy ? 'Verifying...' : 'Sign In'}
                </button>
              </form>
            )}

            {tab === 'pin' && (
              <form onSubmit={handlePinLogin} className="space-y-4">
                <div className="flex items-center gap-2 text-[#292A26] font-serif text-xl">
                  <KeyRound className="w-4 h-4 text-[#14532D] shrink-0" />
                  <span>Student Admission Number &amp; PIN Access</span>
                </div>
                <p className="text-xs text-[#5F6058] leading-relaxed">
                  Designed for secondary students without a personal email address. Verified against the school registry.
                </p>
                <div>
                  <label className="block text-xs font-medium text-[#5F6058] mb-1.5">School Admission Number</label>
                  <input
                    required
                    value={pinForm.admissionNumber}
                    onChange={(e) => setPinForm({ ...pinForm, admissionNumber: e.target.value })}
                    placeholder="LHC/2025/0211"
                    className="w-full px-3.5 py-2.5 bg-[#F5F2EB] border border-[#C8C4BA] text-sm font-mono focus:outline-none focus:border-[#14532D]"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-[#5F6058] mb-1.5">Parent-Mediated / School-Issued PIN</label>
                  <input
                    type="password"
                    required
                    value={pinForm.pin}
                    onChange={(e) => setPinForm({ ...pinForm, pin: e.target.value })}
                    placeholder="e.g. 2026"
                    className="w-full px-3.5 py-2.5 bg-[#F5F2EB] border border-[#C8C4BA] text-sm font-mono focus:outline-none focus:border-[#14532D]"
                  />
                </div>
                <button
                  type="submit"
                  disabled={busy}
                  className="w-full py-3 bg-[#14532D] text-[#FCFBF8] text-xs font-medium tracking-[0.06em] uppercase hover:bg-[#0F3F22] disabled:opacity-50 transition-colors"
                >
                  {busy ? 'Activating...' : 'Access Student Portal'}
                </button>
              </form>
            )}

            {tab === 'register' && (
              <form onSubmit={handleRegisterApplicant} className="space-y-4">
                <div className="flex items-center gap-2 text-[#292A26] font-serif text-xl">
                  <UserPlus className="w-4 h-4 text-[#14532D] shrink-0" />
                  <span>Create Prospective Applicant Account</span>
                </div>
                <p className="text-xs text-[#5F6058] leading-relaxed">
                  Registering creates an Admissions Applicant account. Student portal access becomes active after official admission and enrolment confirmation.
                </p>
                <div>
                  <label className="block text-xs font-medium text-[#5F6058] mb-1.5">Parent / Applicant Full Name</label>
                  <input
                    required
                    value={regForm.fullName}
                    onChange={(e) => setRegForm({ ...regForm, fullName: e.target.value })}
                    className="w-full px-3.5 py-2.5 bg-[#F5F2EB] border border-[#C8C4BA] text-sm focus:outline-none focus:border-[#14532D]"
                  />
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                  <div>
                    <label className="block text-xs font-medium text-[#5F6058] mb-1.5">Email Address</label>
                    <input
                      type="email"
                      required
                      value={regForm.email}
                      onChange={(e) => setRegForm({ ...regForm, email: e.target.value })}
                      className="w-full px-3.5 py-2.5 bg-[#F5F2EB] border border-[#C8C4BA] text-sm focus:outline-none focus:border-[#14532D]"
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-medium text-[#5F6058] mb-1.5">Telephone</label>
                    <input
                      required
                      value={regForm.phone}
                      onChange={(e) => setRegForm({ ...regForm, phone: e.target.value })}
                      placeholder="+234 ..."
                      className="w-full px-3.5 py-2.5 bg-[#F5F2EB] border border-[#C8C4BA] text-sm focus:outline-none focus:border-[#14532D]"
                    />
                  </div>
                </div>
                <div>
                  <label className="block text-xs font-medium text-[#5F6058] mb-1.5">Create Password (min. 8 characters)</label>
                  <input
                    type="password"
                    required
                    minLength={8}
                    value={regForm.password}
                    onChange={(e) => setRegForm({ ...regForm, password: e.target.value })}
                    className="w-full px-3.5 py-2.5 bg-[#F5F2EB] border border-[#C8C4BA] text-sm focus:outline-none focus:border-[#14532D]"
                  />
                </div>
                <button
                  type="submit"
                  disabled={busy}
                  className="w-full py-3 bg-[#14532D] text-[#FCFBF8] text-xs font-medium tracking-[0.06em] uppercase hover:bg-[#0F3F22] disabled:opacity-50 transition-colors"
                >
                  {busy ? 'Creating Account...' : 'Register & Begin Application'}
                </button>
              </form>
            )}

            {tab === 'recover' && (
              <form onSubmit={handleRecover} className="space-y-4">
                <h3 className="font-serif text-xl text-[#292A26]">Account &amp; Password Recovery</h3>
                <p className="text-xs text-[#5F6058] leading-relaxed">
                  Enter your verified account email to log a password recovery request. Enrolled students who lost email access must confirm identity via the Registry Office.
                </p>
                <input
                  type="email"
                  required
                  placeholder="Registered email address"
                  value={recoverEmail}
                  onChange={(e) => setRecoverEmail(e.target.value)}
                  className="w-full px-3.5 py-2.5 bg-[#F5F2EB] border border-[#C8C4BA] text-sm focus:outline-none focus:border-[#14532D]"
                />
                <button
                  type="submit"
                  disabled={busy}
                  className="w-full py-3 bg-[#242520] text-[#FCFBF8] text-xs font-medium tracking-[0.06em] uppercase hover:bg-[#14532D] disabled:opacity-50 transition-colors"
                >
                  Request Account Recovery
                </button>
              </form>
            )}
          </PortalPanelTransition>
        </div>
      </main>
    </div>
  );
}
