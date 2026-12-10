import React, { useEffect, useState } from 'react';
import { useAuth } from '../context/AuthContext';
import { useLanguage } from '../context/LanguageContext';
import { Tractor, Lock, User, AlertCircle, RefreshCw, Eye, EyeOff } from 'lucide-react';

export default function LoginPage({ onNavigate }) {
  const { login, apiFetch } = useAuth();
  const { t } = useLanguage();

  const [identifier, setIdentifier] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [errorMsg, setErrorMsg] = useState('');
  const [loading, setLoading] = useState(false);
  const [demoAccounts, setDemoAccounts] = useState(null);
  const [demoLoggingIn, setDemoLoggingIn] = useState('');

  useEffect(() => {
    // Vite strips this branch from production builds; the server separately
    // verifies that it is using the explicitly selected isolated demo DB.
    if (!import.meta.env.DEV || import.meta.env.VITE_ENABLE_PUNE_DEMO !== 'true') return;
    let cancelled = false;
    apiFetch('/api/auth/demo-access/')
      .then(data => { if (!cancelled && Array.isArray(data.accounts)) setDemoAccounts(data.accounts); })
      .catch(() => { if (!cancelled) setDemoAccounts(null); });
    return () => { cancelled = true; };
  }, []);

  const handleDemoLogin = async (account) => {
    if (!account.available || loading) return;
    setErrorMsg('');
    setLoading(true);
    setDemoLoggingIn(account.role);
    try {
      await login(account.email, account.password);
      // AppContent routes the authenticated user's role to its dashboard.
    } catch (e) {
      setErrorMsg(e.message || 'Demo login failed. Please retry or use the login form.');
    } finally {
      setLoading(false);
      setDemoLoggingIn('');
    }
  };

  const handleSubmit = async (e) => {
    e.preventDefault();
    const cleanIdentifier = identifier.trim();
    if (!cleanIdentifier || !password) {
      setErrorMsg("Please enter both username or email address and password.");
      return;
    }
    setLoading(true);
    setErrorMsg('');
    try {
      await login(cleanIdentifier, password);
    } catch (e) {
      setErrorMsg(e.message || "Invalid username/email or password.");
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="min-h-screen flex items-center justify-center p-6 relative">
      <div className="absolute top-[-10%] left-[-10%] w-[50%] h-[50%] rounded-full bg-emerald-500/10 blur-[100px] -z-10"></div>
      <div className="absolute bottom-[-10%] right-[-10%] w-[50%] h-[50%] rounded-full bg-amber-500/10 blur-[100px] -z-10"></div>
      
      <div className="w-full max-w-md glass p-8 rounded-3xl border border-slate-200/50 dark:border-slate-800/50 shadow-2xl animate-scale-up">
        
        {/* Brand */}
        <div className="text-center space-y-2 mb-8">
          <div className="w-12 h-12 rounded-2xl bg-emerald-600 dark:bg-emerald-500 text-white flex items-center justify-center mx-auto shadow-md">
            <Tractor className="w-6 h-6 animate-pulse" />
          </div>
          <h2 className="text-2xl font-black text-slate-800 dark:text-white">{t('appName')}</h2>
          <p className="text-xs text-slate-500 dark:text-slate-400">{t('tagline')}</p>
        </div>

        {errorMsg && (
          <div className="px-4 py-3 bg-red-50 dark:bg-red-950/20 border border-red-200 dark:border-red-800/40 rounded-xl text-red-600 dark:text-red-400 text-xs flex items-center gap-2 mb-6">
            <AlertCircle className="w-4 h-4 flex-shrink-0" />
            <span>{errorMsg}</span>
          </div>
        )}

        {/* Simple Login Form */}
        <form onSubmit={handleSubmit} className="space-y-5" noValidate>
          <div>
            <label className="block text-xs font-bold text-slate-400 dark:text-slate-500 uppercase tracking-wider mb-2">
              Username or Email Address
            </label>
            <div className="relative">
              <span className="absolute inset-y-0 left-0 pl-3 flex items-center text-slate-400">
                <User className="w-4 h-4" />
              </span>
              <input
                type="text"
                required
                value={identifier}
                onChange={(e) => setIdentifier(e.target.value)}
                placeholder="Enter username or email address"
                className="w-full pl-10 pr-4 py-3 text-sm rounded-xl bg-slate-100 dark:bg-slate-800 focus:outline-none focus:ring-1 focus:ring-emerald-500 text-slate-800 dark:text-slate-100"
              />
            </div>
          </div>

          <div>
            <label className="block text-xs font-bold text-slate-400 dark:text-slate-500 uppercase tracking-wider mb-2">
              Password
            </label>
            <div className="relative">
              <span className="absolute inset-y-0 left-0 pl-3 flex items-center text-slate-400">
                <Lock className="w-4 h-4" />
              </span>
              <input
                type={showPassword ? "text" : "password"}
                required
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder="Enter your password"
                className="w-full pl-10 pr-10 py-3 text-sm rounded-xl bg-slate-100 dark:bg-slate-800 focus:outline-none focus:ring-1 focus:ring-emerald-500 text-slate-800 dark:text-slate-100"
              />
              <button
                type="button"
                onClick={() => setShowPassword(!showPassword)}
                className="absolute inset-y-0 right-0 pr-3 flex items-center text-slate-400 hover:text-slate-600 dark:hover:text-slate-200"
              >
                {showPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
              </button>
            </div>
          </div>

          <button
            type="submit"
            disabled={loading}
            className="w-full py-3.5 bg-emerald-600 dark:bg-emerald-500 hover:bg-emerald-700 text-white rounded-xl font-bold shadow-md transition-all flex items-center justify-center gap-2 disabled:opacity-50"
          >
            {loading && <RefreshCw className="w-4 h-4 animate-spin" />}
            {t('login')}
          </button>

          <div className="text-center pt-2">
            <span className="text-xs text-slate-500 dark:text-slate-400">Don't have an account? </span>
            <button
              type="button"
              onClick={() => onNavigate('signup')}
              className="text-xs text-emerald-600 dark:text-emerald-400 font-bold hover:underline"
            >
              {t('signup')}
            </button>
          </div>

          {import.meta.env.DEV && import.meta.env.VITE_ENABLE_PUNE_DEMO === 'true' && demoAccounts && (
            <section aria-labelledby="quick-demo-heading" className="pt-4 border-t border-slate-200/60 dark:border-slate-800/60">
              <div className="flex items-center justify-between gap-2 mb-3">
                <h3 id="quick-demo-heading" className="text-xs font-bold text-slate-500 uppercase tracking-wider">Quick Demo Accounts</h3>
                <span className="text-[10px] font-semibold text-emerald-600 dark:text-emerald-400">Pune · local demo</span>
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                {demoAccounts.map(account => (
                  <div key={account.role} className="p-3 rounded-xl bg-emerald-50/70 dark:bg-emerald-950/30 border border-emerald-200/70 dark:border-emerald-800/50 text-xs">
                    <p className="font-bold text-emerald-800 dark:text-emerald-300 mb-2">{account.role === 'Owner' ? 'Equipment Owner' : account.role}</p>
                    {account.available ? <>
                      <p className="text-slate-500 dark:text-slate-400 break-all"><span className="font-semibold">Email:</span> {account.email}</p>
                      <p className="text-slate-500 dark:text-slate-400 mt-1"><span className="font-semibold">Password:</span> {account.password}</p>
                    </> : <p className="text-slate-500 dark:text-slate-400">Account unavailable in this demo database.</p>}
                    <button type="button" disabled={loading || !account.available} onClick={() => handleDemoLogin(account)}
                      className="mt-3 w-full px-2 py-2 font-semibold bg-emerald-600 hover:bg-emerald-700 text-white rounded-lg disabled:opacity-50 disabled:cursor-not-allowed">
                      {demoLoggingIn === account.role ? 'Signing in…' : `Sign in as ${account.role === 'Owner' ? 'Equipment Owner' : account.role}`}
                    </button>
                  </div>
                ))}
              </div>
              <p className="text-[10px] text-slate-500 mt-2">Fictional accounts for the isolated local demo only. Existing administrators are never changed.</p>
            </section>
          )}
        </form>

      </div>
    </div>
  );
}
