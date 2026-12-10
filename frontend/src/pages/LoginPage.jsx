import { useState } from 'react';
import { useAuth } from '../context/AuthContext';
import { useLanguage } from '../context/LanguageContext';
import { Tractor, Lock, User, AlertCircle, RefreshCw, Eye, EyeOff } from 'lucide-react';

export default function LoginPage({ onNavigate }) {
  const { login } = useAuth();
  const { t } = useLanguage();

  const [identifier, setIdentifier] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [errorMsg, setErrorMsg] = useState('');
  const [loading, setLoading] = useState(false);
  // Public fictional credentials created by the isolated Pune seed. Availability
  // depends on the configured database and the accounts' current passwords.
  const demoEnabled = import.meta.env.DEV && import.meta.env.VITE_ENABLE_PUNE_DEMO === 'true';
  const demoAccounts = demoEnabled ? ['Farmer', 'Owner', 'Operator'].flatMap(role =>
    Array.from({ length: 5 }, (_, index) => ({
      role,
      username: `demo_${role.toLowerCase()}_${String(index + 1).padStart(2, '0')}`,
      password: 'PuneDemo!2026'
    }))
  ) : [];
  const selectDemoAccount = account => {
    setIdentifier(account.username);
    setPassword(account.password);
    setErrorMsg('');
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

          {demoEnabled && (
            <section aria-labelledby="quick-demo-heading" className="pt-4 border-t border-slate-200/60 dark:border-slate-800/60">
              <div className="flex items-center justify-between gap-2 mb-3">
                <h3 id="quick-demo-heading" className="text-xs font-bold text-slate-500 uppercase tracking-wider">Quick Demo Accounts</h3>
                <span className="text-[10px] font-semibold text-emerald-600 dark:text-emerald-400">Pune · local demo</span>
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                {demoAccounts.filter(account => account.username.endsWith('_01')).map(account => (
                  <div key={account.username} className="p-3 rounded-xl bg-emerald-50/70 dark:bg-emerald-950/30 border border-emerald-200/70 dark:border-emerald-800/50 text-xs">
                    <p className="font-bold text-emerald-800 dark:text-emerald-300 mb-2">{account.role === 'Owner' ? 'Equipment Owner' : account.role}</p>
                    <p className="text-slate-500 dark:text-slate-400 break-all">{account.username}</p>
                    <button type="button" onClick={() => selectDemoAccount(account)}
                      className="mt-3 w-full px-2 py-2 font-semibold bg-emerald-600 hover:bg-emerald-700 text-white rounded-lg">
                      Use {account.role} account
                    </button>
                  </div>
                ))}
              </div>
              <details className="mt-3 text-xs text-slate-600 dark:text-slate-300">
                <summary className="cursor-pointer font-semibold text-emerald-700 dark:text-emerald-400">View all 15 demo accounts (Pune)</summary>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 mt-3">
                  {demoAccounts.map(account => <button key={account.username} type="button" onClick={() => selectDemoAccount(account)}
                    className="text-left rounded-lg border border-emerald-200 dark:border-emerald-800 px-3 py-2 hover:bg-emerald-50 dark:hover:bg-emerald-950/30">
                    {account.role}: {account.username}
                  </button>)}
                </div>
              </details>
              <p className="text-[10px] text-slate-500 mt-2">Fictional credentials are filled for manual login. They work only if these accounts exist with the demo password in the configured database. See the Pune demo guide for isolated setup.</p>
            </section>
          )}
        </form>

      </div>
    </div>
  );
}
