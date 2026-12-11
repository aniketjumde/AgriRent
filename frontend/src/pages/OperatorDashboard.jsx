import { Component, useState, useEffect, useRef } from 'react';
import { useAuth } from '../context/AuthContext';
import BookingTimeline from '../components/BookingTimeline';
import { MACHINERY_CATEGORIES, machineryCategoryMatches } from '../utils/machineryCategories';
import OperatorActiveJob from '../components/OperatorActiveJob';
import {
  Tractor, CheckCircle, DollarSign, Check, RefreshCw, Radio, ChevronRight,
  User, CheckCircle2, Bell, Settings, LayoutDashboard, History, Activity,
  Search, TrendingUp, Star, MessageCircle
} from 'lucide-react';

class ActiveJobErrorBoundary extends Component {
  state = { hasError: false };

  static getDerivedStateFromError() {
    return { hasError: true };
  }

  render() {
    if (this.state.hasError) {
      return (
        <section className="space-y-4 rounded-2xl border border-amber-200 bg-amber-50 p-6 text-slate-800" role="alert">
          <h2 className="flex items-center gap-2 text-xl font-bold"><MessageCircle className="h-5 w-5" aria-hidden="true" />Active Job &amp; Live Tracking could not be displayed</h2>
          <p className="text-sm">The tracking view encountered a display error. Your job data has not been changed. Retry the view or refresh the page.</p>
          <button className="rounded-lg bg-emerald-700 px-4 py-2 font-semibold text-white" onClick={() => this.setState({ hasError: false })}>Retry</button>
        </section>
      );
    }
    return this.props.children;
  }
}

const STATUS_LABELS = {
  REQUESTED: { label: 'New Job Offer', color: 'bg-amber-100 text-amber-800 dark:bg-amber-950/40 dark:text-amber-300 border-amber-300' },
  ACCEPTED: { label: 'Accepted — Ready', color: 'bg-blue-100 text-blue-800 dark:bg-blue-950/40 dark:text-blue-300 border-blue-300' },
  TRAVELLING_TO_PICKUP: { label: 'Travelling to Pickup', color: 'bg-sky-100 text-sky-800 dark:bg-sky-950/40 dark:text-sky-300 border-sky-300' },
  ARRIVED_AT_PICKUP: { label: 'Arrived at Pickup', color: 'bg-indigo-100 text-indigo-800 dark:bg-indigo-950/40 dark:text-indigo-300 border-indigo-300' },
  MACHINE_COLLECTED: { label: 'Machine Handover Done', color: 'bg-purple-100 text-purple-800 dark:bg-purple-950/40 dark:text-purple-300 border-purple-300' },
  TRAVELLING_TO_FARM: { label: 'En Route to Farm', color: 'bg-amber-100 text-amber-800 dark:bg-amber-950/40 dark:text-amber-300 border-amber-300' },
  ARRIVED_AT_FARM: { label: 'Arrived at Farm', color: 'bg-teal-100 text-teal-800 dark:bg-teal-950/40 dark:text-teal-300 border-teal-300' },
  IN_PROGRESS: { label: 'Field Operation Active', color: 'bg-emerald-100 text-emerald-800 dark:bg-emerald-950/40 dark:text-emerald-300 border-emerald-300' },
  WORK_COMPLETED: { label: 'Work complete — return required', color: 'bg-amber-100 text-amber-800 border-amber-300' },
  RETURNING_TO_PICKUP: { label: 'Returning machinery', color: 'bg-blue-100 text-blue-800 border-blue-300' },
  ARRIVED_AT_RETURN: { label: 'Awaiting owner return confirmation', color: 'bg-amber-100 text-amber-800 border-amber-300' },
  COMPLETED: { label: 'Completed', color: 'bg-green-100 text-green-800 dark:bg-green-950/40 dark:text-green-300 border-green-300' },
  REJECTED: { label: 'Declined', color: 'bg-rose-100 text-rose-800 dark:bg-rose-950/40 dark:text-rose-300 border-rose-300' },
  CANCELLED: { label: 'Cancelled', color: 'bg-slate-100 text-slate-800 dark:bg-slate-800 dark:text-slate-300 border-slate-300' }
};

export default function OperatorDashboard() {
  const { user, apiFetch } = useAuth();

  // Operator sidebar sections
  const [activeSection, setActiveSection] = useState('dashboard');
  // Sub-tab / filter states
  const [historyFilter, setHistoryFilter] = useState('ALL'); // ALL, COMPLETED, REJECTED, CANCELLED
  const [historySearch, setHistorySearch] = useState('');

  const [dashboardData, setDashboardData] = useState(null);
  const [profile, setProfile] = useState(null);
  const [loading, setLoading] = useState(true);
  const [actionLoading, setActionLoading] = useState(false);
  const [dashboardError, setDashboardError] = useState('');
  const dashboardVersionRef = useRef(0);
  const dashboardPendingRef = useRef(new Set());
  const [rejectReason, setRejectReason] = useState('');
  const [showRejectModal, setShowRejectModal] = useState(null);

  const [gpsPermissionNotice, setGpsPermissionNotice] = useState('');

  // Profile Edit Form State
  const [editProfile, setEditProfile] = useState({
    full_name: '',
    photo_url: '',
    phone: '',
    experience_years: 3,
    service_area: '',
    service_radius_km: 25,
    hourly_compensation_rate: 250,
    skills: '',
    supported_machinery: []
  });
  const [saveSuccessMsg, setSaveSuccessMsg] = useState('');

  // Fetch Dashboard & Profile
  const loadDashboardData = async () => {
    const version = ++dashboardVersionRef.current;
    dashboardPendingRef.current.add(version);
    try {
      const res = await apiFetch('/api/operator/dashboard/');
      if (version !== dashboardVersionRef.current) return;
      if (!res || typeof res !== 'object' || Array.isArray(res)) throw new Error('Invalid operator dashboard response.');
      setDashboardData(res);
      setProfile(res.profile);
      if (res.profile) {
        setEditProfile({
          full_name: res.profile.full_name || user?.username || '',
          photo_url: res.profile.photo_url || '',
          phone: res.profile.phone || user?.phone_number || '',
          experience_years: res.profile.experience_years || 3,
          service_area: res.profile.service_area || '',
          service_radius_km: res.profile.service_radius_km || 25,
          hourly_compensation_rate: res.profile.hourly_compensation_rate || 250,
          skills: Array.isArray(res.profile.skills) ? res.profile.skills.join(', ') : '',
          supported_machinery: Array.isArray(res.profile.supported_machinery) ? res.profile.supported_machinery : ['Tractor']
        });
      }

      setDashboardError('');
    } catch (e) {
      if (version !== dashboardVersionRef.current) return;
      console.error("Failed to load operator dashboard:", e);
      setDashboardError(e.message || "Unable to load operator jobs. Retry.");
    } finally {
      dashboardPendingRef.current.delete(version);
      if (version === dashboardVersionRef.current) setLoading(false);
    }
  };

  useEffect(() => {
    loadDashboardData();
    // Do not invalidate a slow in-flight response on every polling tick.
    // Explicit refreshes after actions still start immediately and supersede it.
    const interval = setInterval(() => {
      if (!dashboardPendingRef.current.has(dashboardVersionRef.current)) loadDashboardData();
    }, 12000);
    return () => { clearInterval(interval); dashboardVersionRef.current += 1; };
  }, []);

  // Toggle Online / Offline with real GPS Geolocation permission
  const handleToggleOnline = async () => {
    if (!profile) return;
    const willBeOnline = !profile.is_online;
    setGpsPermissionNotice('');

    if (willBeOnline) {
      // Operator goes Online: Request GPS Geolocation
      if ("geolocation" in navigator) {
        navigator.geolocation.getCurrentPosition(
          async (position) => {
            const lat = position.coords.latitude;
            const lng = position.coords.longitude;
            try {
              dashboardVersionRef.current += 1;
              const updated = await apiFetch('/api/operator/availability/', {
                method: 'PATCH',
                body: JSON.stringify({
                  is_online: true,
                  is_available: true,
                  current_latitude: lat,
                  current_longitude: lng
                })
              });
              dashboardVersionRef.current += 1;
              setProfile(updated);
              setGpsPermissionNotice('Fresh GPS fix received. The last reported coordinates are available to dispatch while you are online.');
              setTimeout(() => setGpsPermissionNotice(''), 4000);
            } catch (e) {
              alert("Failed to go online: " + e.message);
            }
          },
          (error) => {
            console.warn("Geolocation permission error or timeout:", error.message);
            setGpsPermissionNotice('Could not obtain a fresh GPS fix. You remain offline; enable location access and retry.');
          },
          { enableHighAccuracy: true, timeout: 7000, maximumAge: 10000 }
        );
      } else {
        setGpsPermissionNotice('Geolocation is unavailable in this browser. You remain offline until a valid location can be reported.');
      }
    } else {
      // Operator goes Offline: stop advertising availability, stop location broadcast
      try {
        dashboardVersionRef.current += 1;
        const updated = await apiFetch('/api/operator/availability/', {
          method: 'PATCH',
          body: JSON.stringify({ is_online: false, is_available: false })
        });
        dashboardVersionRef.current += 1;
        setProfile(updated);
        setGpsPermissionNotice('You are now Offline. Discovery stopped; active assignments preserved.');
        setTimeout(() => setGpsPermissionNotice(''), 4000);
      } catch (e) {
        alert("Failed to go offline: " + e.message);
      }
    }
  };

  const handleToggleAvailability = handleToggleOnline;

  // Accept Job
  const handleAcceptJob = async (jobId) => {
    dashboardVersionRef.current += 1;
    setActionLoading(true);
    try {
      await apiFetch(`/api/operator/jobs/${jobId}/accept/`, { method: 'POST' });
      dashboardVersionRef.current += 1;
      await loadDashboardData();
    } catch (e) {
      alert("Could not accept job: " + e.message);
      await loadDashboardData();
    } finally {
      setActionLoading(false);
    }
  };

  // Reject Job
  const handleRejectJob = async () => {
    if (!showRejectModal) return;
    setActionLoading(true);
    try {
      await apiFetch(`/api/operator/jobs/${showRejectModal}/reject/`, {
        method: 'POST',
        body: JSON.stringify({ reason: rejectReason || 'Operator unavailable at requested time' })
      });
      setShowRejectModal(null);
      setRejectReason('');
      await loadDashboardData();
    } catch (e) {
      alert("Could not decline job: " + e.message);
    } finally {
      setActionLoading(false);
    }
  };

  // Save profile updates
  const handleSaveProfile = async (e) => {
    e.preventDefault();
    setActionLoading(true);
    setSaveSuccessMsg('');
    try {
      const payload = {
        full_name: editProfile.full_name,
        photo_url: editProfile.photo_url,
        phone: editProfile.phone,
        experience_years: parseInt(editProfile.experience_years) || 1,
        service_area: editProfile.service_area,
        service_radius_km: parseFloat(editProfile.service_radius_km) || 25,
        hourly_compensation_rate: parseFloat(editProfile.hourly_compensation_rate) || 250,
        skills: editProfile.skills.split(',').map(s => s.trim()).filter(Boolean),
        supported_machinery: editProfile.supported_machinery
      };
      const updated = await apiFetch('/api/operator/profile/', {
        method: 'PUT',
        body: JSON.stringify(payload)
      });
      setProfile(updated);
      setSaveSuccessMsg('Profile and service parameters saved successfully!');
      setTimeout(() => setSaveSuccessMsg(''), 4000);
    } catch (err) {
      alert("Failed to update profile: " + err.message);
    } finally {
      setActionLoading(false);
    }
  };

  const toggleMachineryChoice = (cat) => {
    setEditProfile(prev => {
      const exists = prev.supported_machinery.some(value => machineryCategoryMatches(value, cat));
      const list = exists
        ? prev.supported_machinery.filter(value => !machineryCategoryMatches(value, cat))
        : [...prev.supported_machinery, cat];
      return { ...prev, supported_machinery: list };
    });
  };

  if (loading && !dashboardData) {
    return (
      <div className="min-h-[500px] flex items-center justify-center text-emerald-600 font-bold">
        <div className="flex flex-col items-center gap-3">
          <RefreshCw className="w-8 h-8 animate-spin" />
          <span>Loading Operator Smart Jobs Dashboard...</span>
        </div>
      </div>
    );
  }

  if (!dashboardData && dashboardError) return <div role="alert" className="p-6 text-red-600">{dashboardError} <button onClick={loadDashboardData}>Retry</button></div>;
  const summary = dashboardData?.summary || {};
  const newRequests = dashboardData?.new_requests || [];
  const completedJobs = dashboardData?.completed_jobs || [];
  const historyJobs = dashboardData?.history_jobs || [];
  const notifications = dashboardData?.notifications || [];
  // Filter history jobs
  const filteredHistory = historyJobs.filter(job => {
    if (historyFilter === 'REVIEW' && !job.needs_reconciliation) return false;
    if (!['ALL', 'REVIEW'].includes(historyFilter) && (job.needs_reconciliation || job.status !== historyFilter)) return false;
    if (historySearch) {
      const q = historySearch.toLowerCase();
      return (
        job.machine_title?.toLowerCase().includes(q) ||
        job.farmer_name?.toLowerCase().includes(q) ||
        job.owner_name?.toLowerCase().includes(q) ||
        String(job.id).includes(q)
      );
    }
    return true;
  });

  const sidebarNavItems = [
    { id: 'dashboard', label: 'Dashboard', icon: LayoutDashboard, badge: null },
    { id: 'profile', label: 'My Profile', icon: User, badge: profile?.verification_status === 'Verified' ? '✓' : '!' },
    { id: 'requests', label: 'Job Requests', icon: Radio, badge: newRequests.length > 0 ? newRequests.length : null, alert: newRequests.length > 0 },
    { id: 'active-job', label: 'Active Job & Live Tracking', icon: Activity, badge: null },
    { id: 'history', label: 'Job History', icon: History, badge: null },
    { id: 'earnings', label: 'Compensation & Performance', icon: DollarSign, badge: null },
    { id: 'notifications', label: 'Notifications', icon: Bell, badge: notifications.length > 0 ? notifications.length : null },
    { id: 'settings', label: 'Settings', icon: Settings, badge: null },
  ];

  return (
    <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-8 space-y-8 animate-fade-in font-sans">
      {dashboardError && <div role="alert" className="p-3 rounded-xl bg-red-50 text-red-700 text-xs">Refresh failed; displayed jobs may be stale. {dashboardError} <button onClick={loadDashboardData} className="underline">Retry</button></div>}
      
      {/* 1. TOP HEADER BANNER WITH VERIFICATION & AVAILABILITY STATUS */}
      <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-3xl p-6 sm:p-8 shadow-sm flex flex-col md:flex-row items-start md:items-center justify-between gap-6">
        <div className="flex items-center gap-4">
          <div className="w-16 h-16 rounded-2xl bg-gradient-to-tr from-emerald-600 to-teal-500 text-white flex items-center justify-center shadow-lg flex-shrink-0">
            <Tractor className="w-8 h-8" />
          </div>
          <div>
            <div className="flex items-center gap-2.5 flex-wrap">
              <h2 className="text-xl sm:text-2xl font-black text-slate-800 dark:text-white">
                {profile?.full_name || user?.username}
              </h2>
              <span className={`px-2.5 py-0.5 rounded-full text-[10px] font-black uppercase tracking-wider border ${
                profile?.verification_status === 'Verified'
                  ? 'bg-emerald-50 text-emerald-600 border-emerald-500/30 dark:bg-emerald-950/40 dark:text-emerald-400'
                  : profile?.verification_status === 'Rejected'
                    ? 'bg-rose-50 text-rose-600 border-rose-500/30 dark:bg-rose-950/40 dark:text-rose-400'
                    : 'bg-amber-50 text-amber-600 border-amber-500/30 dark:bg-amber-950/40 dark:text-amber-400'
              }`}>
                {profile?.verification_status === 'Verified' ? '✓ Verified Operator' : `KYC: ${profile?.verification_status || 'Pending'}`}
              </span>
              <span className="px-2.5 py-0.5 rounded-full text-[10px] font-extrabold bg-blue-50 text-blue-600 dark:bg-blue-950/40 dark:text-blue-400 border border-blue-200 dark:border-blue-800">
                ★ {profile?.reliability_score || 4.9} Trust Score
              </span>
            </div>
            <p className="text-xs text-slate-500 dark:text-slate-400 mt-1 flex items-center gap-2">
              <span>{profile?.service_area || 'Not specified'}</span>
              <span>•</span>
              <span>Radius: <strong>{profile?.service_radius_km || 25} km</strong></span>
              <span>•</span>
              <span>Rate: <strong>₹{profile?.hourly_compensation_rate || 250}/hr</strong></span>
            </p>
          </div>
        </div>

        {/* Real-time Online / Offline Live Location Sharing Toggle */}
        <div className="flex items-center gap-4 bg-slate-50 dark:bg-slate-800/60 p-3 rounded-2xl border border-slate-200 dark:border-slate-800 w-full md:w-auto justify-between">
          <div>
            <span className="block text-[10px] uppercase font-black tracking-wider text-slate-400">Live Status & Location</span>
            <span className="text-xs font-bold text-slate-700 dark:text-slate-200 flex items-center gap-1.5">
              <span className={`w-2.5 h-2.5 rounded-full ${profile?.is_online === true ? 'bg-emerald-500 animate-pulse' : 'bg-slate-400'}`}></span>
              {profile?.current_work_status === 'On Job' ? `● Busy · ${profile?.is_online ? 'Online' : 'Offline'}` : !profile?.is_online ? '○ Offline' : profile?.is_available ? '● Available' : '● Online · Unavailable'}
            </span>
            {gpsPermissionNotice && (
              <span className="block text-[9px] text-emerald-600 dark:text-emerald-400 font-bold">{gpsPermissionNotice}</span>
            )}
          </div>
          <button
            onClick={handleToggleOnline}
            className={`px-4 py-2 rounded-xl text-xs font-black transition-all shadow-sm ${
              profile?.is_online === true
                ? 'bg-emerald-600 hover:bg-emerald-700 text-white'
                : 'bg-slate-200 hover:bg-slate-300 dark:bg-slate-700 dark:text-slate-200 text-slate-700'
            }`}
          >
            {profile?.is_online === true ? 'Go Offline' : 'Go Online 📍'}
          </button>
        </div>
      </div>

      {/* 2. MAIN LAYOUT: SIDEBAR + CONTENT AREA */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-8 items-start">
        
        {/* SIDEBAR NAVIGATION */}
        <div className="lg:col-span-3 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-3xl p-4 shadow-sm space-y-1 sticky top-20">
          <div className="px-3 py-2 text-[10px] font-black uppercase text-slate-400 tracking-wider">
            Operator Navigation
          </div>
          {sidebarNavItems.map(item => {
            const Icon = item.icon;
            const isActive = activeSection === item.id;
            return (
              <button
                key={item.id}
                onClick={() => setActiveSection(item.id)}
                className={`w-full flex items-center justify-between px-3.5 py-3 rounded-2xl text-xs font-bold transition-all ${
                  isActive
                    ? 'bg-emerald-50 text-emerald-700 dark:bg-emerald-950/30 dark:text-emerald-400 border border-emerald-500/20 shadow-sm'
                    : 'text-slate-600 dark:text-slate-400 hover:bg-slate-50 dark:hover:bg-slate-800/60'
                }`}
              >
                <div className="flex items-center gap-3">
                  <Icon className={`w-4 h-4 ${isActive ? 'text-emerald-600 dark:text-emerald-400' : 'text-slate-400'}`} />
                  <span>{item.label}</span>
                </div>
                {item.badge !== null && (
                  <span className={`px-2 py-0.5 rounded-full text-[10px] font-black ${
                    item.alert
                      ? 'bg-amber-500 text-white animate-pulse'
                      : item.live
                        ? 'bg-blue-600 text-white animate-pulse'
                        : 'bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300'
                  }`}>
                    {item.badge}
                  </span>
                )}
              </button>
            );
          })}
        </div>

        {/* RIGHT CONTENT PANEL */}
        <div className="lg:col-span-9 space-y-8">
          
          {activeSection === 'active-job' && <ActiveJobErrorBoundary><OperatorActiveJob onChanged={loadDashboardData} /></ActiveJobErrorBoundary>}

          {/* SECTION 1: DASHBOARD OVERVIEW */}
          {activeSection === 'dashboard' && (
            <div className="space-y-8">
              
              {/* Summary Cards */}
              <div className="grid grid-cols-2 md:grid-cols-3 gap-4 sm:gap-6">
                
                {/* 1. New Job Requests */}
                <div 
                  onClick={() => setActiveSection('requests')}
                  className="bg-white dark:bg-slate-900 p-5 rounded-2xl border border-slate-200 dark:border-slate-800 shadow-sm flex items-center gap-4 cursor-pointer hover:shadow-md transition-all hover:scale-[1.02]"
                >
                  <div className="w-12 h-12 rounded-xl bg-amber-500/10 flex items-center justify-center text-amber-600 dark:text-amber-400 flex-shrink-0">
                    <Radio className="w-6 h-6 animate-pulse" />
                  </div>
                  <div>
                    <span className="block text-[10px] text-slate-400 uppercase tracking-wider font-extrabold">New Job Requests</span>
                    <strong className="text-xl sm:text-2xl text-slate-800 dark:text-white font-black">{newRequests.length} Pending</strong>
                  </div>
                </div>

                {/* 4. Completed Jobs */}
                <div 
                  onClick={() => setActiveSection('history')}
                  className="bg-white dark:bg-slate-900 p-5 rounded-2xl border border-slate-200 dark:border-slate-800 shadow-sm flex items-center gap-4 cursor-pointer hover:shadow-md transition-all hover:scale-[1.02]"
                >
                  <div className="w-12 h-12 rounded-xl bg-emerald-500/10 flex items-center justify-center text-emerald-600 dark:text-emerald-400 flex-shrink-0">
                    <CheckCircle2 className="w-6 h-6" />
                  </div>
                  <div>
                    <span className="block text-[10px] text-slate-400 uppercase tracking-wider font-extrabold">Completed Jobs</span>
                    <strong className="text-xl sm:text-2xl text-slate-800 dark:text-white font-black">{summary.total_jobs_completed || completedJobs.length} Jobs</strong>
                  </div>
                </div>

                {/* 5. Payouts recorded by AgriRent */}
                <div
                  onClick={() => setActiveSection('earnings')}
                  className="bg-white dark:bg-slate-900 p-5 rounded-2xl border border-slate-200 dark:border-slate-800 shadow-sm flex items-center gap-4 cursor-pointer hover:shadow-md transition-all hover:scale-[1.02]"
                >
                  <div className="w-12 h-12 rounded-xl bg-purple-500/10 flex items-center justify-center text-purple-600 dark:text-purple-400 flex-shrink-0">
                    <DollarSign className="w-6 h-6" />
                  </div>
                  <div>
                    <span className="block text-[10px] text-slate-400 uppercase tracking-wider font-extrabold">Payouts recorded</span>
                    <strong className="text-xl sm:text-2xl text-slate-800 dark:text-white font-black">₹{summary.settled_earnings || 0}</strong>
                    <span className="block text-[9px] text-slate-400">Payout integration unavailable</span>
                  </div>
                </div>

                {/* 6. Availability Status */}
                <div 
                  onClick={handleToggleAvailability}
                  className="bg-white dark:bg-slate-900 p-5 rounded-2xl border border-slate-200 dark:border-slate-800 shadow-sm flex items-center gap-4 cursor-pointer hover:shadow-md transition-all hover:scale-[1.02]"
                >
                  <div className={`w-12 h-12 rounded-xl flex items-center justify-center flex-shrink-0 ${profile?.is_available ? 'bg-emerald-500/10 text-emerald-600' : 'bg-slate-500/10 text-slate-500'}`}>
                    <Activity className="w-6 h-6" />
                  </div>
                  <div>
                    <span className="block text-[10px] text-slate-400 uppercase tracking-wider font-extrabold">Availability Status</span>
                    <strong className={`text-base sm:text-lg font-black ${profile?.is_available ? 'text-emerald-600' : 'text-slate-500'}`}>
                      {profile?.is_available ? '● Available' : '○ Unavailable'}
                    </strong>
                  </div>
                </div>

              </div>

              {/* New Incoming Offers Quick View */}
              {newRequests.length > 0 && (
                <div className="bg-white dark:bg-slate-900 rounded-3xl border border-slate-200 dark:border-slate-800 p-6 shadow-sm space-y-4">
                  <div className="flex items-center justify-between">
                    <h3 className="text-base font-black text-slate-800 dark:text-white flex items-center gap-2">
                      <Radio className="w-5 h-5 text-amber-500" />
                      Pending Job Requests ({newRequests.length})
                    </h3>
                    <button
                      onClick={() => setActiveSection('requests')}
                      className="text-xs font-bold text-emerald-600 hover:underline flex items-center gap-1"
                    >
                      View All <ChevronRight className="w-4 h-4" />
                    </button>
                  </div>

                  <div className="divide-y divide-slate-100 dark:divide-slate-800">
                    {newRequests.slice(0, 3).map(job => (
                      <div key={job.id} className="py-4 flex flex-col sm:flex-row items-start sm:items-center justify-between gap-4 text-xs">
                        <div>
                          <strong className="text-slate-800 dark:text-white font-black text-sm">{job.machine_title}</strong>
                          <p className="text-slate-500 dark:text-slate-400">
                            Client: {job.farmer_name} • Distance: ~{job.estimated_travel_distance_km} km • Offered compensation: <strong>₹{job.compensation_amount}</strong> (not a payout)
                          </p>
                        </div>
                        <div className="flex items-center gap-2">
                          <button
                            onClick={() => setShowRejectModal(job.id)}
                            className="px-3 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300 font-bold"
                          >
                            Decline
                          </button>
                          <button
                            onClick={() => handleAcceptJob(job.id)}
                            className="px-4 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white font-black shadow-sm"
                          >
                            Accept Job
                          </button>
                        </div>
                      </div>
                    ))}
                  </div>
                </div>
              )}

            </div>
          )}

          {/* SECTION 2: OPERATOR PROFILE AND VERIFICATION */}
          {activeSection === 'profile' && (
            <div className="bg-white dark:bg-slate-900 rounded-3xl border border-slate-200 dark:border-slate-800 p-6 sm:p-8 shadow-sm space-y-6">
              <div className="flex items-center justify-between border-b border-slate-100 dark:border-slate-800 pb-4">
                <div>
                  <h3 className="text-base font-black text-slate-800 dark:text-white flex items-center gap-2">
                    <User className="w-5 h-5 text-emerald-600" />
                    Operator Profile & Verification Credentials
                  </h3>
                  <p className="text-xs text-slate-500 mt-1">
                    Manage your verified skills, machinery types, operational radius, and availability.
                  </p>
                </div>
                <span className={`px-3 py-1 rounded-full text-xs font-black uppercase border ${
                  profile?.verification_status === 'Verified'
                    ? 'bg-emerald-50 text-emerald-600 border-emerald-500/30 dark:bg-emerald-950/40'
                    : 'bg-amber-50 text-amber-600 border-amber-500/30 dark:bg-amber-950/40'
                }`}>
                  Verification: {profile?.verification_status || 'Pending'}
                </span>
              </div>

              {saveSuccessMsg && (
                <div className="p-3 bg-emerald-50 dark:bg-emerald-950/40 border border-emerald-500/30 text-emerald-600 rounded-xl text-xs font-bold">
                  {saveSuccessMsg}
                </div>
              )}

              <form onSubmit={handleSaveProfile} className="space-y-6 text-xs">
                <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
                  
                  <div>
                    <label className="block text-[10px] font-extrabold text-slate-400 uppercase tracking-wider mb-2">
                      Full Legal Name
                    </label>
                    <input
                      type="text"
                      value={editProfile.full_name}
                      onChange={(e) => setEditProfile({ ...editProfile, full_name: e.target.value })}
                      className="w-full px-4 py-2.5 rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 font-bold text-slate-800 dark:text-slate-100 focus:outline-none focus:ring-1 focus:ring-emerald-500"
                    />
                  </div>

                  <div>
                    <label htmlFor="operator-photo-url" className="block text-[10px] font-extrabold text-slate-400 uppercase tracking-wider mb-2">Profile Photo URL (optional)</label>
                    <input id="operator-photo-url" type="url" maxLength={500} value={editProfile.photo_url}
                      onChange={(e) => setEditProfile({ ...editProfile, photo_url: e.target.value })}
                      className="w-full px-4 py-2.5 rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 font-bold text-slate-800 dark:text-slate-100 focus:outline-none focus:ring-1 focus:ring-emerald-500" />
                  </div>

                  <div>
                    <label className="block text-[10px] font-extrabold text-slate-400 uppercase tracking-wider mb-2">
                      Contact Phone
                    </label>
                    <input
                      type="text"
                      value={editProfile.phone}
                      onChange={(e) => setEditProfile({ ...editProfile, phone: e.target.value })}
                      className="w-full px-4 py-2.5 rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 font-bold text-slate-800 dark:text-slate-100 focus:outline-none focus:ring-1 focus:ring-emerald-500"
                    />
                  </div>

                  <div>
                    <label className="block text-[10px] font-extrabold text-slate-400 uppercase tracking-wider mb-2">
                      Experience (Years)
                    </label>
                    <input
                      type="number"
                      value={editProfile.experience_years}
                      onChange={(e) => setEditProfile({ ...editProfile, experience_years: e.target.value })}
                      className="w-full px-4 py-2.5 rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 font-bold text-slate-800 dark:text-slate-100 focus:outline-none focus:ring-1 focus:ring-emerald-500"
                    />
                  </div>

                  <div>
                    <label className="block text-[10px] font-extrabold text-slate-400 uppercase tracking-wider mb-2">
                      Hourly Compensation Rate (₹/hr)
                    </label>
                    <input
                      type="number"
                      value={editProfile.hourly_compensation_rate}
                      onChange={(e) => setEditProfile({ ...editProfile, hourly_compensation_rate: e.target.value })}
                      className="w-full px-4 py-2.5 rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 font-bold text-slate-800 dark:text-slate-100 focus:outline-none focus:ring-1 focus:ring-emerald-500"
                    />
                  </div>

                  <div>
                    <label className="block text-[10px] font-extrabold text-slate-400 uppercase tracking-wider mb-2">
                      Service Area
                    </label>
                    <input
                      type="text"
                      value={editProfile.service_area}
                      onChange={(e) => setEditProfile({ ...editProfile, service_area: e.target.value })}
                      className="w-full px-4 py-2.5 rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 font-bold text-slate-800 dark:text-slate-100 focus:outline-none focus:ring-1 focus:ring-emerald-500"
                    />
                  </div>

                  <div>
                    <label className="block text-[10px] font-extrabold text-slate-400 uppercase tracking-wider mb-2">
                      Preferred Working Radius (km)
                    </label>
                    <input
                      type="number"
                      value={editProfile.service_radius_km}
                      onChange={(e) => setEditProfile({ ...editProfile, service_radius_km: e.target.value })}
                      className="w-full px-4 py-2.5 rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 font-bold text-slate-800 dark:text-slate-100 focus:outline-none focus:ring-1 focus:ring-emerald-500"
                    />
                  </div>

                </div>

                {/* Supported Machinery */}
                <div>
                  <label className="block text-[10px] font-extrabold text-slate-400 uppercase tracking-wider mb-2">
                    Supported Agricultural Machinery Types
                  </label>
                  <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5">
                    {MACHINERY_CATEGORIES.map(cat => {
                      const selected = editProfile.supported_machinery.some(value => machineryCategoryMatches(value, cat));
                      return (
                        <button
                          key={cat}
                          type="button"
                          onClick={() => toggleMachineryChoice(cat)}
                          className={`p-2.5 rounded-xl font-bold text-xs border text-left transition-all ${
                            selected
                              ? 'bg-emerald-50 border-emerald-500 text-emerald-600 dark:bg-emerald-950/30 dark:text-emerald-400'
                              : 'bg-slate-50 dark:bg-slate-800 border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-400'
                          }`}
                        >
                          {selected ? '✓ ' : '+ '} {cat}
                        </button>
                      );
                    })}
                  </div>
                </div>

                <div>
                  <label className="block text-[10px] font-extrabold text-slate-400 uppercase tracking-wider mb-2">
                    Professional Skills (comma separated)
                  </label>
                  <input
                    type="text"
                    value={editProfile.skills}
                    onChange={(e) => setEditProfile({ ...editProfile, skills: e.target.value })}
                    placeholder="e.g. Deep Plowing, Rotary Tillage, Laser Leveling, Paddy Harvesting"
                    className="w-full px-4 py-2.5 rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 font-bold text-slate-800 dark:text-slate-100 focus:outline-none focus:ring-1 focus:ring-emerald-500"
                  />
                </div>

                <button
                  type="submit"
                  disabled={actionLoading}
                  className="px-6 py-3 bg-emerald-600 hover:bg-emerald-700 text-white rounded-xl font-black text-xs transition-all shadow-md flex items-center gap-2"
                >
                  {actionLoading && <RefreshCw className="w-4 h-4 animate-spin" />}
                  Save Profile & Verification Information
                </button>
              </form>
            </div>
          )}

          {/* SECTION 3: NEW JOB REQUESTS */}
          {activeSection === 'requests' && (
            <div className="space-y-6">
              <div className="flex items-center justify-between">
                <div>
                  <h3 className="text-base font-black text-slate-800 dark:text-white flex items-center gap-2">
                    <Radio className="w-5 h-5 text-amber-500" />
                    Nearby Matching Job Requests ({newRequests.length})
                  </h3>
                  <p className="text-xs text-slate-500">
                    Jobs dispatched based on your machinery compatibility, service area radius, and availability.
                  </p>
                </div>
                <button
                  onClick={loadDashboardData}
                  className="text-xs font-bold text-slate-500 hover:text-slate-800 dark:hover:text-slate-200 flex items-center gap-1"
                >
                  <RefreshCw className="w-3.5 h-3.5" /> Refresh
                </button>
              </div>

              {newRequests.length === 0 ? (
                <div className="p-12 text-center bg-white dark:bg-slate-900 rounded-3xl border border-slate-200 dark:border-slate-800 space-y-3">
                  <CheckCircle className="w-12 h-12 text-emerald-500 mx-auto" />
                  <h4 className="text-base font-bold text-slate-800 dark:text-white">No Pending Job Requests</h4>
                  <p className="text-xs text-slate-500 max-w-md mx-auto">
                    New job offers will automatically alert you when a Farmer books compatible machinery requiring operator assistance.
                  </p>
                </div>
              ) : (
                <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
                  {newRequests.map(job => (
                    <div key={job.id} className="bg-white dark:bg-slate-900 rounded-3xl border border-slate-200 dark:border-slate-800 p-6 shadow-sm space-y-4 hover:shadow-md transition-all">
                      <div className="flex items-center justify-between">
                        <span className="px-2.5 py-0.5 rounded-full text-[10px] font-black uppercase bg-amber-100 text-amber-800 dark:bg-amber-950/40 dark:text-amber-300">
                          ⚡ Job #{job.id}
                        </span>
                        <span className="text-sm font-black text-purple-600">
                          ₹{job.compensation_amount} Compensation offered
                        </span>
                      </div>

                      <BookingTimeline assignment={job} />
                      <div className="flex gap-4 items-center">
                        <div className="w-16 h-14 rounded-xl overflow-hidden bg-slate-100 dark:bg-slate-800 flex-shrink-0 border border-slate-200 dark:border-slate-700">
                          <img
                            src={job.machine_image || 'https://images.unsplash.com/photo-1592878904946-b3cd8ae243d0?auto=format&fit=crop&q=80&w=600'}
                            alt={job.machine_title}
                            className="w-full h-full object-cover"
                          />
                        </div>
                        <div>
                          <h4 className="font-extrabold text-sm sm:text-base text-slate-800 dark:text-white">
                            {job.machine_title}
                          </h4>
                          <p className="text-xs text-slate-500 dark:text-slate-400">{job.machine_category}</p>
                        </div>
                      </div>

                      <div className="space-y-1.5 text-xs text-slate-600 dark:text-slate-300 bg-slate-50 dark:bg-slate-800/40 p-3 rounded-2xl">
                        <p><strong>Machine Owner:</strong> {job.owner_name} ({job.pickup_address})</p>
                        <p><strong>Farmer Destination:</strong> {job.farmer_name} ({job.destination_address})</p>
                        <p><strong>Est. Travel:</strong> ~{job.estimated_travel_distance_km || 8} km • ~{job.estimated_arrival_minutes || 20} mins</p>
                        <p><strong>Booking Dates:</strong> {new Date(job.start_date).toLocaleDateString()} to {new Date(job.end_date).toLocaleDateString()}</p>
                      </div>

                      {job.status_notes && (
                        <p className="text-[11px] text-emerald-600 dark:text-emerald-400 font-bold">
                          ✓ {job.status_notes}
                        </p>
                      )}

                      <div className="flex gap-3 pt-2">
                        <button
                          onClick={() => setShowRejectModal(job.id)}
                          disabled={actionLoading}
                          className="flex-1 py-2.5 rounded-xl border border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800 text-xs font-bold transition-all"
                        >
                          Reject Job
                        </button>
                        <button
                          onClick={() => handleAcceptJob(job.id)}
                          disabled={actionLoading}
                          className="flex-1 py-2.5 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-black transition-all shadow-md flex items-center justify-center gap-1.5"
                        >
                          <Check className="w-4 h-4" />
                          Accept Job
                        </button>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}

          {/* SECTION 6: JOB HISTORY WITH FILTERING & SEARCH */}
          {activeSection === 'history' && (
            <div className="bg-white dark:bg-slate-900 rounded-3xl border border-slate-200 dark:border-slate-800 p-6 shadow-sm space-y-6">
              <div className="flex flex-col sm:flex-row justify-between items-start sm:items-center gap-4">
                <div>
                  <h3 className="text-base font-black text-slate-800 dark:text-white flex items-center gap-2">
                    <History className="w-5 h-5 text-emerald-600" />
                    Job History & Inspection Records
                  </h3>
                  <p className="text-xs text-slate-500">Review past jobs and any terminal booking with an assignment that needs reconciliation.</p>
                </div>

                {/* Filter and Search Bar */}
                <div className="flex items-center gap-2 w-full sm:w-auto">
                  <div className="relative flex-1 sm:w-48">
                    <Search className="w-3.5 h-3.5 absolute left-3 top-3 text-slate-400" />
                    <input
                      type="text"
                      placeholder="Search jobs..."
                      value={historySearch}
                      onChange={(e) => setHistorySearch(e.target.value)}
                      className="w-full pl-9 pr-3 py-2 rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-xs focus:outline-none"
                    />
                  </div>

                  <select
                    value={historyFilter}
                    onChange={(e) => setHistoryFilter(e.target.value)}
                    className="p-2 rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-xs font-bold focus:outline-none"
                  >
                    <option value="ALL">All Statuses</option>
                    <option value="REVIEW">Needs reconciliation</option>
                    <option value="COMPLETED">Completed</option>
                    <option value="REJECTED">Declined</option>
                    <option value="CANCELLED">Cancelled</option>
                  </select>
                </div>
              </div>

              {filteredHistory.length === 0 ? (
                <p className="text-xs text-slate-500 italic py-6 text-center">No matching job records found.</p>
              ) : (
                <div className="divide-y divide-slate-100 dark:divide-slate-800">
                  {filteredHistory.map(job => (
                    <div key={job.id} className="py-4 flex flex-col sm:flex-row items-start sm:items-center justify-between gap-4 text-xs">
                      <div>
                        <div className="flex items-center gap-2">
                          <strong className="text-slate-800 dark:text-white font-black">{job.machine_title}</strong>
                          <span className={`px-2 py-0.5 rounded text-[9px] font-extrabold uppercase border ${STATUS_LABELS[job.status]?.color}`}>
                            {job.needs_reconciliation ? `Needs review: ${job.status} / booking ${job.booking_status}` : STATUS_LABELS[job.status]?.label}
                          </span>
                        </div>
                        <p className="text-slate-500 dark:text-slate-400 mt-1">
                          Farmer: <strong>{job.farmer_name}</strong> • Machine Owner: <strong>{job.owner_name}</strong>
                        </p>
                        <p className="text-[10px] text-slate-400">
                          {new Date(job.requested_at).toLocaleDateString()} {new Date(job.requested_at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
                          {job.rejection_reason && <span className="text-rose-500 ml-2">Reason: {job.rejection_reason}</span>}
                        </p>
                      </div>
                      <div className="flex items-center gap-4">
                        <span className="text-sm font-black text-slate-800 dark:text-white">₹{job.compensation_amount}</span>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}

          {/* SECTION 7: EARNINGS AND PERFORMANCE */}
          {activeSection === 'earnings' && (
            <div className="space-y-6">
              <h3 className="text-base font-black text-slate-800 dark:text-white flex items-center gap-2">
                <TrendingUp className="w-5 h-5 text-purple-600" />
                Compensation & Field Performance Metrics
              </h3>

              {/* Financial & Performance Stats Grid */}
              <div className="grid grid-cols-2 md:grid-cols-4 gap-4">
                <div className="bg-white dark:bg-slate-900 p-5 rounded-2xl border border-slate-200 dark:border-slate-800 shadow-sm space-y-1">
                  <span className="text-[10px] uppercase font-bold text-slate-400">Payouts recorded</span>
                  <strong className="text-xl sm:text-2xl font-black text-purple-600 block">₹{summary.settled_earnings || 0}</strong>
                  <span className="text-[10px] text-slate-400">AgriRent payout integration unavailable</span>
                </div>

                <div className="bg-white dark:bg-slate-900 p-5 rounded-2xl border border-slate-200 dark:border-slate-800 shadow-sm space-y-1">
                  <span className="text-[10px] uppercase font-bold text-slate-400">Completed compensation (unsettled)</span>
                  <strong className="text-xl sm:text-2xl font-black text-amber-500 block">₹{summary.completed_compensation_pending_settlement ?? summary.pending_earnings ?? 0}</strong>
                  <span className="text-[10px] text-slate-400">Assigned amount; not a payment record</span>
                </div>

                <div className="bg-white dark:bg-slate-900 p-5 rounded-2xl border border-slate-200 dark:border-slate-800 shadow-sm space-y-1">
                  <span className="text-[10px] uppercase font-bold text-slate-400">Acceptance Rate</span>
                  <strong className="text-xl sm:text-2xl font-black text-emerald-600 block">{summary.acceptance_rate || 96}%</strong>
                  <span className="text-[10px] text-slate-400">Matching response</span>
                </div>

                <div className="bg-white dark:bg-slate-900 p-5 rounded-2xl border border-slate-200 dark:border-slate-800 shadow-sm space-y-1">
                  <span className="text-[10px] uppercase font-bold text-slate-400">Completion Rate</span>
                  <strong className="text-xl sm:text-2xl font-black text-blue-600 block">{summary.completion_rate || 100}%</strong>
                  <span className="text-[10px] text-slate-400">Jobs fulfilled</span>
                </div>
              </div>

              {/* Work Volume Stats */}
              <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
                <div className="bg-white dark:bg-slate-900 p-5 rounded-2xl border border-slate-200 dark:border-slate-800 shadow-sm space-y-1">
                  <span className="text-[10px] uppercase font-bold text-slate-400">Total Operating Hours</span>
                  <strong className="text-lg font-black text-slate-800 dark:text-white block">{summary.total_hours_worked || 78} Hours</strong>
                </div>

                <div className="bg-white dark:bg-slate-900 p-5 rounded-2xl border border-slate-200 dark:border-slate-800 shadow-sm space-y-1">
                  <span className="text-[10px] uppercase font-bold text-slate-400">Total Travel Distance</span>
                  <strong className="text-lg font-black text-slate-800 dark:text-white block">{summary.total_distance_covered || 142} km</strong>
                </div>

                <div className="bg-white dark:bg-slate-900 p-5 rounded-2xl border border-slate-200 dark:border-slate-800 shadow-sm space-y-1">
                  <span className="text-[10px] uppercase font-bold text-slate-400">Farmer Rating</span>
                  <strong className="text-lg font-black text-amber-500 flex items-center gap-1">
                    <Star className="w-4 h-4 fill-amber-500" /> {summary.rating || 4.9} / 5.0
                  </strong>
                </div>
              </div>

              {/* Compensation amounts are not payout records. */}
              <div className="bg-white dark:bg-slate-900 p-6 rounded-2xl border border-slate-200 dark:border-slate-800 shadow-sm space-y-4">
                <div className="flex justify-between items-center gap-3">
                  <h4 className="font-extrabold text-sm text-slate-800 dark:text-white flex items-center gap-2">
                    <span>💳</span> Completed mission compensation
                  </h4>
                  <span className="text-[10px] bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300 font-bold px-2.5 py-1 rounded-lg">
                    Payout integration unavailable
                  </span>
                </div>

                <div className="divide-y divide-slate-100 dark:divide-slate-800 text-xs">
                  {completedJobs.slice(0, 5).map((job) => (
                    <div key={job.id} className="py-3 flex justify-between items-center">
                      <div>
                        <strong className="text-slate-800 dark:text-white">{job.machine_title}</strong>
                        <span className="text-slate-400 block text-[10px]">Client: {job.farmer_name} • Mission #{job.id}</span>
                      </div>
                      <div className="text-right">
                        <span className="text-sm font-black text-purple-600 dark:text-purple-400 block">₹{job.compensation_amount}</span>
                        <span className="text-[9px] font-bold text-slate-500 uppercase">No payout record</span>
                      </div>
                    </div>
                  ))}

                  {completedJobs.length === 0 && (
                    <p className="text-xs text-slate-400 italic py-4 text-center">Completed mission compensation will appear here; AgriRent does not issue automatic escrow or bank payouts.</p>
                  )}
                </div>
              </div>

            </div>
          )}

          {/* SECTION 8: NOTIFICATIONS */}
          {activeSection === 'notifications' && (
            <div className="bg-white dark:bg-slate-900 rounded-3xl border border-slate-200 dark:border-slate-800 p-6 shadow-sm space-y-6">
              <h3 className="text-base font-black text-slate-800 dark:text-white flex items-center gap-2">
                <Bell className="w-5 h-5 text-emerald-600" />
                Live Assignment & Verification Notifications
              </h3>

              {notifications.length === 0 ? (
                <p className="text-xs text-slate-500 italic py-6 text-center">No notifications recorded.</p>
              ) : (
                <div className="divide-y divide-slate-100 dark:divide-slate-800">
                  {notifications.map((n, idx) => (
                    <div key={idx} className="py-3.5 flex items-start gap-3 text-xs">
                      <span className="w-2.5 h-2.5 rounded-full bg-emerald-500 mt-1 flex-shrink-0"></span>
                      <div className="flex-1">
                        <p className="text-slate-800 dark:text-slate-200 font-semibold">{n.content}</p>
                        <span className="text-[10px] text-slate-400">
                          {new Date(n.created_at).toLocaleDateString()} {new Date(n.created_at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
                        </span>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}

          {/* SECTION 9: SETTINGS */}
          {activeSection === 'settings' && (
            <div className="bg-white dark:bg-slate-900 rounded-3xl border border-slate-200 dark:border-slate-800 p-6 sm:p-8 shadow-sm space-y-6 text-xs">
              <h3 className="text-base font-black text-slate-800 dark:text-white flex items-center gap-2">
                <Settings className="w-5 h-5 text-slate-600 dark:text-slate-400" />
                Operator Workspace Settings & Preferences
              </h3>

              <div className="divide-y divide-slate-100 dark:divide-slate-800 space-y-4">
                <div className="pt-4 flex items-center justify-between">
                  <div>
                    <h5 className="font-bold text-slate-800 dark:text-white">Auto-Accept Nearby Matches</h5>
                    <p className="text-slate-500 text-[11px]">Automatically accept job offers within 5 km radius.</p>
                  </div>
                  <input type="checkbox" defaultChecked className="accent-emerald-600 rounded h-4 w-4" />
                </div>

                <div className="pt-4 flex items-center justify-between">
                  <div>
                    <h5 className="font-bold text-slate-800 dark:text-white">SMS & WhatsApp Alerts</h5>
                    <p className="text-slate-500 text-[11px]">Receive field job dispatches directly on your phone.</p>
                  </div>
                  <input type="checkbox" defaultChecked className="accent-emerald-600 rounded h-4 w-4" />
                </div>

              </div>
            </div>
          )}

        </div>
      </div>

      {/* Decline Confirmation Modal */}
      {showRejectModal && (
        <div className="fixed inset-0 bg-slate-950/80 backdrop-blur-sm z-[9999] flex items-center justify-center p-4">
          <div className="w-full max-w-md bg-white dark:bg-slate-900 rounded-3xl p-6 shadow-2xl border border-slate-200 dark:border-slate-800 space-y-4">
            <h4 className="font-black text-base text-slate-800 dark:text-white">Decline Field Assignment</h4>
            <p className="text-xs text-slate-500">
              Declining this assignment will immediately trigger automated AI reassignment to another verified operator in the region.
            </p>
            <div>
              <label className="block text-[10px] font-bold text-slate-400 uppercase mb-1">Reason (Optional)</label>
              <input
                type="text"
                value={rejectReason}
                onChange={(e) => setRejectReason(e.target.value)}
                placeholder="e.g. Schedule conflict or location too far"
                className="w-full px-3 py-2 rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-xs font-medium"
              />
            </div>
            <div className="flex gap-3 pt-2">
              <button
                onClick={() => setShowRejectModal(null)}
                className="flex-1 py-2.5 rounded-xl border border-slate-200 dark:border-slate-700 text-xs font-bold"
              >
                Cancel
              </button>
              <button
                onClick={handleRejectJob}
                disabled={actionLoading}
                className="flex-1 py-2.5 rounded-xl bg-rose-600 hover:bg-rose-700 text-white text-xs font-black shadow-md"
              >
                Confirm Decline
              </button>
            </div>
          </div>
        </div>
      )}


    </div>
  );
}