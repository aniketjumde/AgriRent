import { useEffect, useRef, useState } from 'react';
import { useAuth } from '../context/AuthContext';
import { useLanguage } from '../context/LanguageContext';
import { Tractor, Lock, User, AlertCircle, RefreshCw, Eye, EyeOff, Search, ChevronDown } from 'lucide-react';

let demoAccountsRequest;

export default function LoginPage({ onNavigate }) {
  const { login, apiFetch } = useAuth();
  const apiFetchRef = useRef(apiFetch);
  const { t } = useLanguage();

  const [identifier, setIdentifier] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [errorMsg, setErrorMsg] = useState('');
  const [loading, setLoading] = useState(false);
  const [demoAccounts, setDemoAccounts] = useState(null);
  const [demoAccountsError, setDemoAccountsError] = useState('');
  const [demoSearch, setDemoSearch] = useState('');
  const [demoRole, setDemoRole] = useState('All');
  const [showAllDemoAccounts, setShowAllDemoAccounts] = useState(false);
  const [selectedDemoUsername, setSelectedDemoUsername] = useState('');
  const demoEnabled = import.meta.env.DEV && import.meta.env.VITE_ENABLE_PUNE_DEMO === 'true';

  useEffect(() => { apiFetchRef.current = apiFetch; }, [apiFetch]);

  useEffect(() => {
    // Vite strips this feature from production builds; the API independently
    // verifies it is using the explicitly selected isolated Pune demo DB.
    if (!demoEnabled) return;
    let cancelled = false;
    if (!demoAccountsRequest) {
      demoAccountsRequest = apiFetchRef.current('/api/auth/demo-access/').catch(error => {
        demoAccountsRequest = null;
        throw error;
      });
    }
    demoAccountsRequest
      .then(data => {
        if (cancelled) return;
        if (!Array.isArray(data.accounts)) throw new Error('The demo account response is invalid.');
        setDemoAccounts(data.accounts);
        setDemoAccountsError('');
      })
      .catch(error => {
        if (!cancelled) setDemoAccountsError(error.message || 'Pune demo accounts are unavailable.');
      });
    return () => { cancelled = true; };
  }, [demoEnabled]);

  const visibleDemoAccounts = (demoAccounts || []).filter(account => {
    const matchesRole = demoRole === 'All' || account.role === demoRole;
    const query = demoSearch.trim().toLowerCase();
    const matchesSearch = !query || [account.username, account.email, account.location, account.role]
      .some(value => String(value || '').toLowerCase().includes(query));
    return matchesRole && matchesSearch;
  });
  const demoGroups = ['Farmer', 'Owner', 'Operator'].map(role => ({
    role,
    accounts: visibleDemoAccounts.filter(account => account.role === role),
  })).filter(group => group.accounts.length > 0);
  const featuredDemoAccounts = ['Farmer', 'Operator', 'Owner'].map(role => demoAccounts?.find(account => account.role === role && account.available)).filter(Boolean);

  const selectDemoAccount = account => {
    if (!account?.available) return;
    setIdentifier(account.username);
    setPassword(account.password);
    setSelectedDemoUsername(account.username);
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
          <div className="space-y-5">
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
                onChange={(e) => { setIdentifier(e.target.value); setSelectedDemoUsername(''); }}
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
                onChange={(e) => { setPassword(e.target.value); setSelectedDemoUsername(''); }}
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
          </div>

          {demoEnabled && (
            <section aria-labelledby="quick-demo-heading" className="pt-5 border-t border-slate-200/60 dark:border-slate-800/60">
              <div className="flex flex-wrap items-center justify-between gap-2 mb-3">
                <div>
                  <h3 id="quick-demo-heading" className="text-sm font-bold text-slate-700 dark:text-slate-200">Quick Demo Accounts</h3>
                  <p className="text-[11px] text-slate-500">Choose any seeded Pune demo identity to sign in.</p>
                </div>
                <span className="text-[10px] font-semibold text-emerald-600 dark:text-emerald-400">Pune · isolated local demo</span>
              </div>

              {demoAccountsError && <div role="status" className="mb-3 rounded-lg border border-amber-200 bg-amber-50 p-3 text-xs text-amber-800">Pune demo account list is unavailable. Start the isolated Pune demo backend and confirm demo access is enabled. <span className="block mt-1">{demoAccountsError}</span></div>}
              {!demoAccounts && !demoAccountsError && <p role="status" className="mb-3 text-xs text-slate-500">Loading Pune demo accounts…</p>}
              {demoAccounts && <>
                <div className="grid grid-cols-3 gap-2">
                  {featuredDemoAccounts.map(account => (
                    <button key={account.role} type="button" disabled={!account.available} aria-pressed={selectedDemoUsername === account.username} onClick={() => selectDemoAccount(account)} className={`min-w-0 rounded-xl border px-2 py-2.5 text-center transition-colors disabled:opacity-40 ${selectedDemoUsername === account.username ? 'border-emerald-600 bg-emerald-100 ring-1 ring-emerald-500' : 'border-emerald-200 bg-emerald-50/70 hover:border-emerald-500 hover:bg-emerald-100 dark:border-emerald-900 dark:bg-emerald-950/30 dark:hover:bg-emerald-950/60'}`}>
                      <span className="block truncate text-[10px] font-bold text-emerald-800 dark:text-emerald-300">{account.display_name || account.username}</span>
                      <span className="mt-0.5 block text-[10px] text-slate-500">{account.role === 'Owner' ? 'Equipment Owner' : account.role}</span>
                    </button>
                  ))}
                </div>
                <button type="button" aria-expanded={showAllDemoAccounts} onClick={() => setShowAllDemoAccounts(open => !open)} className="mt-2 inline-flex items-center gap-1 text-[10px] font-semibold text-slate-600 hover:text-emerald-700 dark:text-slate-300">
                  <ChevronDown className={`h-3 w-3 transition-transform ${showAllDemoAccounts ? 'rotate-180' : ''}`} />
                  {showAllDemoAccounts ? 'Hide' : 'View all'} {demoAccounts.length} demo accounts (Pune)
                </button>
                {showAllDemoAccounts && <div className="mt-2 space-y-2">
                  <div className="grid gap-2 sm:grid-cols-[minmax(0,1fr)_auto]">
                    <label className="relative block">
                      <Search className="absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
                      <input value={demoSearch} onChange={event => setDemoSearch(event.target.value)} placeholder="Search username, email, role, or area" aria-label="Search demo accounts" className="w-full rounded-xl border border-slate-200 bg-white py-2 pl-9 pr-3 text-xs dark:border-slate-700 dark:bg-slate-900" />
                    </label>
                    <div className="flex flex-wrap gap-1" role="group" aria-label="Filter demo accounts by role">
                      {['All', 'Farmer', 'Owner', 'Operator'].map(role => <button type="button" key={role} aria-pressed={demoRole === role} onClick={() => setDemoRole(role)} className={`rounded-lg px-2 py-1.5 text-[10px] font-semibold ${demoRole === role ? 'bg-emerald-600 text-white' : 'bg-slate-100 text-slate-600 dark:bg-slate-800 dark:text-slate-300'}`}>{role}</button>)}
                    </div>
                  </div>
                  <p className="text-[10px] text-slate-500">Showing {visibleDemoAccounts.length} of {demoAccounts.length} seeded accounts.</p>
                  <div className="max-h-64 space-y-3 overflow-y-auto rounded-xl border border-slate-200 p-2 dark:border-slate-800" aria-live="polite">
                    {demoGroups.length ? demoGroups.map(group => (
                      <section key={group.role} aria-label={`${group.role} demo accounts`}>
                        <h4 className="mb-1 px-1 text-[10px] font-bold uppercase tracking-wide text-slate-500">{group.role === 'Owner' ? 'Equipment Owners' : `${group.role}s`} ({group.accounts.length})</h4>
                        <div className="space-y-1">
                          {group.accounts.map(account => (
                            <button key={account.username} type="button" disabled={!account.available} aria-pressed={selectedDemoUsername === account.username} onClick={() => selectDemoAccount(account)} className={`flex w-full items-center justify-between gap-2 rounded-lg px-2.5 py-2 text-left disabled:cursor-not-allowed disabled:opacity-40 ${selectedDemoUsername === account.username ? 'bg-emerald-100 ring-1 ring-emerald-500 dark:bg-emerald-950/50' : 'bg-slate-50 hover:bg-slate-100 dark:bg-slate-800/60 dark:hover:bg-slate-800'}`}>
                              <span className="min-w-0"><span className="block truncate text-[11px] font-semibold text-slate-800 dark:text-slate-100">{account.display_name || account.username}</span><span className="block truncate text-[10px] text-slate-500">{account.available ? `${account.username} · ${account.email}` : 'Credentials unavailable'}</span></span>
                              <span className="shrink-0 text-[10px] font-bold text-emerald-700 dark:text-emerald-300">{account.available ? 'Select' : 'Unavailable'}</span>
                            </button>
                          ))}
                        </div>
                      </section>
                    )) : <p className="p-4 text-center text-xs text-slate-500">No Pune demo accounts match this search.</p>}
                  </div>
                </div>}
                <p className="mt-2 text-[10px] text-slate-500">Selecting an account fills the login form; credentials are server-verified for this isolated local demo.</p>
              </>}
            </section>
          )}
        </form>

      </div>
    </div>
  );
}
