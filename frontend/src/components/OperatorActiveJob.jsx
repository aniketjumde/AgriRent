import { useCallback, useEffect, useRef, useState } from 'react';
import { useAuth } from '../context/AuthContext';
import OperatorRouteMap from './OperatorRouteMap';

const ACTIVE = new Set(['ACCEPTED', 'TRAVELLING_TO_PICKUP', 'ARRIVED_AT_PICKUP', 'MACHINE_COLLECTED', 'TRAVELLING_TO_FARM', 'ARRIVED_AT_FARM', 'IN_PROGRESS', 'WORK_COMPLETED', 'RETURNING_TO_PICKUP', 'ARRIVED_AT_RETURN']);
const LABELS = {
  TRAVELLING_TO_PICKUP: 'Start Travel to Pickup', ARRIVED_AT_PICKUP: 'Arrived at Pickup',
  MACHINE_COLLECTED: 'Machine Collected', TRAVELLING_TO_FARM: 'Travel to Farm',
  ARRIVED_AT_FARM: 'Arrived at Farm', IN_PROGRESS: 'Start Work', WORK_COMPLETED: 'Complete Work',
  RETURNING_TO_PICKUP: 'Start Return Journey', ARRIVED_AT_RETURN: 'Arrived at Return Location',
};
const readable = status => (status || 'Unknown').replaceAll('_', ' ').toLowerCase().replace(/\b\w/g, c => c.toUpperCase());
const point = (latitude, longitude, extra = {}) => ({ latitude, longitude, ...extra });
const validPoint = p => p && p.latitude != null && p.longitude != null && String(p.latitude).trim() !== '' && String(p.longitude).trim() !== '' && Number.isFinite(Number(p.latitude)) && Number.isFinite(Number(p.longitude)) && Math.abs(Number(p.latitude)) <= 90 && Math.abs(Number(p.longitude)) <= 180;

export default function OperatorActiveJob({ onChanged }) {
  const { apiFetch } = useAuth();
  const api = useRef(apiFetch);
  const changed = useRef(onChanged);
  useEffect(() => { api.current = apiFetch; changed.current = onChanged; }, [apiFetch, onChanged]);
  const [jobs, setJobs] = useState(null);
  const [selectedId, setSelectedId] = useState(null);
  const [error, setError] = useState('');
  const [gpsError, setGpsError] = useState(null);
  const [busy, setBusy] = useState(false);
  const generation = useRef(0);
  const pending = useRef(new Set());
  const busyRef = useRef(false);
  const mounted = useRef(false);

  const refresh = useCallback(async () => {
    const version = ++generation.current;
    pending.current.add(version);
    try {
      const data = await api.current('/api/operator/dashboard/');
      if (!data || typeof data !== 'object' || Array.isArray(data)) throw new Error('The server returned an invalid operator dashboard response.');
      if (!mounted.current || version !== generation.current) return;
      // Support both the current API shape and legacy responses that expose only ongoing_jobs.
      const activeJobs = Array.isArray(data.active_jobs) ? data.active_jobs : (Array.isArray(data.ongoing_jobs) ? data.ongoing_jobs : []);
      const upcomingJobs = Array.isArray(data.upcoming_jobs) ? data.upcoming_jobs : [];
      const unique = new Map([...activeJobs, ...upcomingJobs].filter(j => j && ACTIVE.has(j.status) && !j.needs_reconciliation).map(j => [j.id, j]));
      const next = [...unique.values()];
      setJobs(next);
      setSelectedId(id => next.some(j => j.id === id) ? id : (next[0]?.id ?? null));
      setError('');
    } catch (e) {
      if (mounted.current && version === generation.current) setError(e.message || 'Unable to load assignments.');
    } finally {
      pending.current.delete(version);
    }
  }, []);

  useEffect(() => {
    mounted.current = true;
    refresh();
    const currentGeneration = generation;
    const timer = setInterval(() => {
      if (!busyRef.current && !pending.current.has(currentGeneration.current)) refresh();
    }, 12000);
    return () => { mounted.current = false; currentGeneration.current++; clearInterval(timer); };
  }, [refresh]);

  const job = jobs?.find(j => j.id === selectedId);
  const jobId = job?.id;
  const tracking = !!job && job.status !== 'ACCEPTED';
  // Only the selected physically active assignment broadcasts the browser's actual location.
  useEffect(() => {
    if (!tracking || !navigator.geolocation) return;
    let stopped = false, lastSent = 0, sending = false;
    const watch = navigator.geolocation.watchPosition(async ({ coords }) => {
      if (stopped || sending || Date.now() - lastSent < 15000) return;
      sending = true;
      lastSent = Date.now();
      try {
        await api.current(`/api/operator/jobs/${jobId}/location/`, { method: 'POST', body: JSON.stringify({ latitude: coords.latitude, longitude: coords.longitude }) });
        if (!stopped) {
          setJobs(old => old?.map(j => j.id === jobId ? { ...j, current_operator_lat: coords.latitude, current_operator_lng: coords.longitude } : j));
          setGpsError(null);
        }
      } catch (e) { if (!stopped) setGpsError({ id: jobId, message: `Location update failed: ${e.message}` }); }
      finally { sending = false; }
    }, e => { if (!stopped) setGpsError({ id: jobId, message: `GPS unavailable: ${e.message}` }); }, { enableHighAccuracy: true, maximumAge: 10000, timeout: 20000 });
    return () => { stopped = true; navigator.geolocation.clearWatch(watch); };
  }, [jobId, tracking]);

  const advance = async () => {
    const next = job?.actions?.operator_next;
    if (!next?.allowed || !LABELS[next.status] || busyRef.current) return;
    busyRef.current = true;
    generation.current++;
    setBusy(true);
    setError('');
    try {
      const updated = await api.current(`/api/operator/jobs/${job.id}/status/`, { method: 'POST', body: JSON.stringify({ status: next.status }) });
      if (!updated || updated.id !== job.id || !updated.status) throw new Error('Invalid status response.');
      if (mounted.current) setJobs(old => old?.map(j => j.id === updated.id ? updated : j).filter(j => ACTIVE.has(j.status) && !j.needs_reconciliation));
      changed.current?.();
      await refresh();
    } catch (e) {
      if (mounted.current) setError(e.message || 'Could not update job status.');
      // A conflict may mean another participant changed the assignment. Keep the error visible.
    } finally { busyRef.current = false; if (mounted.current) setBusy(false); }
  };

  const action = job?.actions?.operator_next;
  const pickup = job && point(job.pickup_latitude, job.pickup_longitude, { address: job.pickup_address, owner_name: job.owner_name });
  const farm = job && point(job.destination_latitude, job.destination_longitude, { address: job.destination_address, farmer_name: job.farmer_name });
  const operator = job && point(job.current_operator_lat, job.current_operator_lng);
  const returning = job && ['WORK_COMPLETED', 'RETURNING_TO_PICKUP', 'ARRIVED_AT_RETURN'].includes(job.status);
  return <section className="space-y-5" aria-label="Active Job & Live Tracking">
    <div><h2 className="text-2xl font-bold text-slate-900 dark:text-white">Active Job &amp; Live Tracking</h2><p className="text-sm text-slate-500">Track your assigned jobs and their next permitted step.</p></div>
    {error && <div role="alert" className="rounded-xl bg-red-50 p-4 text-red-700">{error} <button className="underline" onClick={refresh}>Retry</button></div>}
    {!jobs ? (!error && <p role="status">Loading assignments…</p>) : !jobs.length ? <div className="rounded-2xl border border-slate-200 bg-white p-8 text-slate-500">No active assignments.</div> : job && <>
      {jobs.length > 1 && <label className="block text-sm font-semibold">Select assignment <select value={selectedId} onChange={e => setSelectedId(jobs.find(j => String(j.id) === e.target.value)?.id)} className="ml-2 rounded-lg border p-2">{jobs.map(j => <option key={j.id} value={j.id}>Booking #{j.booking_id} — {j.machine_title}</option>)}</select></label>}
      <div className="rounded-2xl border border-slate-200 bg-white dark:bg-slate-900 p-6 space-y-4">
        <div className="flex flex-wrap justify-between gap-3"><div><h3 className="text-xl font-bold">{job.machine_title || 'Machinery'}</h3><p className="text-sm text-slate-500">{job.machine_category || 'Category unavailable'} · Booking #{job.booking_id}</p></div><strong className="text-emerald-700">{readable(job.status)}</strong></div>
        <div className="grid sm:grid-cols-2 gap-4 text-sm"><div><b>Owner</b><p>{job.owner_name || 'Unavailable'}</p><p>{job.owner_phone || 'Phone unavailable'}</p><p>{job.pickup_address || 'Pickup address unavailable'}</p></div><div><b>Farmer</b><p>{job.farmer_name || 'Unavailable'}</p><p>{job.farmer_phone || 'Phone unavailable'}</p><p>{job.destination_address || 'Farm address unavailable'}</p></div></div>
        {action?.allowed && LABELS[action.status] ? <button disabled={busy} onClick={advance} className="rounded-xl bg-emerald-600 px-5 py-3 text-white font-bold disabled:opacity-50">{busy ? 'Updating…' : LABELS[action.status]}</button> : <p role="status" className="rounded-xl bg-amber-50 p-3 text-sm text-amber-800">{action?.reason || 'No operator action is currently available.'}</p>}
      </div>
      <div className="rounded-2xl border border-slate-200 bg-white dark:bg-slate-900 p-4 space-y-3"><h3 className="font-bold">Live location</h3><p className="text-sm text-slate-500">{job.status === 'ACCEPTED' ? 'Location sharing starts when travel begins.' : 'Your location is shared for this selected job while this page is open and GPS permission is granted.'} Destination: {returning || ['ACCEPTED', 'TRAVELLING_TO_PICKUP', 'ARRIVED_AT_PICKUP'].includes(job.status) ? 'machinery pickup' : 'farm'}.</p>
        {tracking && !navigator.geolocation && <p role="alert" className="text-sm text-red-700">GPS is not available in this browser.</p>}
        {tracking && gpsError?.id === jobId && <p role="alert" className="text-sm text-red-700">{gpsError.message}</p>}
        {(!validPoint(operator) || !validPoint(pickup) || !validPoint(farm)) && <p className="text-sm text-amber-700">Some locations are unavailable; only reported coordinates are shown.</p>}
        {(validPoint(operator) || validPoint(pickup) || validPoint(farm)) ? <OperatorRouteMap operatorLocation={operator} pickupLocation={pickup} destinationLocation={farm} status={job.status} /> : <p>No map coordinates available.</p>}
      </div>
    </>}
  </section>;
}
