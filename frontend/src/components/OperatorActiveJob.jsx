import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Activity, ArrowRight, Check, ExternalLink, MapPin, MessageCircle, Navigation, Phone, RefreshCw, Send, Tractor, UserRound, X } from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import OperatorRouteMap from './OperatorRouteMap';

const ACTIVE_STATUSES = new Set([
  'ACCEPTED', 'TRAVELLING_TO_PICKUP', 'ARRIVED_AT_PICKUP', 'MACHINE_COLLECTED',
  'TRAVELLING_TO_FARM', 'ARRIVED_AT_FARM', 'IN_PROGRESS', 'WORK_COMPLETED',
  'RETURNING_TO_PICKUP', 'ARRIVED_AT_RETURN',
]);
const STAGES = [
  ['ACCEPTED', 'Job accepted'],
  ['TRAVELLING_TO_PICKUP', 'Travel to pickup'],
  ['ARRIVED_AT_PICKUP', 'Arrive at pickup'],
  ['OWNER_HANDOVER_CONFIRMED', 'Owner confirms handover'],
  ['MACHINE_COLLECTED', 'Collect machinery'],
  ['TRAVELLING_TO_FARM', 'Travel to farm'],
  ['ARRIVED_AT_FARM', 'Arrive at farm'],
  ['IN_PROGRESS', 'Start work'],
  ['WORK_COMPLETED', 'Complete work'],
  ['RETURNING_TO_PICKUP', 'Return journey'],
  ['ARRIVED_AT_RETURN', 'Arrive at return'],
  ['COMPLETED', 'Owner confirms return'],
];
const ACTION_LABELS = {
  TRAVELLING_TO_PICKUP: 'Start Travel to Pickup',
  ARRIVED_AT_PICKUP: 'Arrived at Pickup',
  MACHINE_COLLECTED: 'Collect Machinery',
  TRAVELLING_TO_FARM: 'Start Travel to Farm',
  ARRIVED_AT_FARM: 'Arrived at Farm',
  IN_PROGRESS: 'Start Work',
  WORK_COMPLETED: 'Complete Work',
  RETURNING_TO_PICKUP: 'Start Return Journey',
  ARRIVED_AT_RETURN: 'Arrived at Return Location',
};
const STATUS_LABELS = Object.fromEntries(STAGES.map(([key, label]) => [key, label]));
const readable = value => STATUS_LABELS[value] || String(value || 'Unknown').replaceAll('_', ' ').toLowerCase().replace(/\b\w/g, letter => letter.toUpperCase());
const finiteCoordinate = value => value !== null && value !== undefined && String(value).trim() !== '' && Number.isFinite(Number(value));
const hasPoint = point => point && finiteCoordinate(point.latitude) && finiteCoordinate(point.longitude) && Math.abs(Number(point.latitude)) <= 90 && Math.abs(Number(point.longitude)) <= 180;
const makePoint = (latitude, longitude, extra = {}) => ({ latitude, longitude, ...extra });
const dateText = value => value ? new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' }).format(new Date(value)) : 'Not scheduled';
const durationText = (start, end) => {
  if (!start || !end) return 'Duration unavailable';
  const hours = Math.max(0, (new Date(end) - new Date(start)) / 3600000);
  if (!Number.isFinite(hours)) return 'Duration unavailable';
  return hours >= 1 ? `${Number(hours.toFixed(1))} hours` : `${Math.round(hours * 60)} minutes`;
};
const navigationUrl = point => {
  const destination = hasPoint(point)
    ? `${Number(point.latitude)},${Number(point.longitude)}`
    : (point?.address || '').trim();
  return destination ? `https://www.google.com/maps/dir/?api=1&destination=${encodeURIComponent(destination)}&travelmode=driving` : '';
};
const errorMessage = error => error?.message || 'Something went wrong. Please try again.';

export default function OperatorActiveJob({ onChanged }) {
  const { apiFetch } = useAuth();
  const apiRef = useRef(apiFetch);
  const onChangedRef = useRef(onChanged);
  const generation = useRef(0);
  const mounted = useRef(false);
  const requestBusy = useRef(false);
  const [jobs, setJobs] = useState(null);
  const [selectedId, setSelectedId] = useState(null);
  const [loadingError, setLoadingError] = useState('');
  const [actionError, setActionError] = useState('');
  const [gpsMessage, setGpsMessage] = useState('');
  const [busy, setBusy] = useState(false);
  const [chatOpen, setChatOpen] = useState(false);
  const [chatMessages, setChatMessages] = useState([]);
  const [chatText, setChatText] = useState('');
  const [chatBusy, setChatBusy] = useState(false);
  const [chatError, setChatError] = useState('');
  const chatEnd = useRef(null);

  useEffect(() => { apiRef.current = apiFetch; onChangedRef.current = onChanged; }, [apiFetch, onChanged]);

  const refresh = useCallback(async ({ silent = false } = {}) => {
    const version = ++generation.current;
    try {
      const data = await apiRef.current('/api/operator/dashboard/');
      if (!data || typeof data !== 'object' || Array.isArray(data)) throw new Error('The operator dashboard returned an invalid response.');
      if (!mounted.current || version !== generation.current) return;
      const active = Array.isArray(data.active_jobs) ? data.active_jobs : (Array.isArray(data.ongoing_jobs) ? data.ongoing_jobs : []);
      const upcoming = Array.isArray(data.upcoming_jobs) ? data.upcoming_jobs : [];
      const byId = new Map([...active, ...upcoming]
        .filter(job => job && ACTIVE_STATUSES.has(job.status) && !job.needs_reconciliation)
        .map(job => [job.id, job]));
      const next = [...byId.values()];
      setJobs(next);
      setSelectedId(previous => next.some(job => job.id === previous) ? previous : (next[0]?.id ?? null));
      setLoadingError('');
      setActionError('');
    } catch (error) {
      if (mounted.current && version === generation.current) {
        setLoadingError(errorMessage(error));
        if (!silent) setJobs(previous => previous ?? []);
      }
    }
  }, []);

  useEffect(() => {
    mounted.current = true;
    void refresh();
    const timer = window.setInterval(() => {
      if (!requestBusy.current) void refresh({ silent: true });
    }, 10000);
    return () => { mounted.current = false; generation.current += 1; window.clearInterval(timer); };
  }, [refresh]);

  const job = useMemo(() => jobs?.find(item => item.id === selectedId) || null, [jobs, selectedId]);
  const assignmentId = job?.id;
  const jobStatus = job?.status;
  const bookingId = job?.booking_id;
  const travelTarget = job && (['ACCEPTED', 'TRAVELLING_TO_PICKUP', 'ARRIVED_AT_PICKUP', 'WORK_COMPLETED', 'RETURNING_TO_PICKUP', 'ARRIVED_AT_RETURN'].includes(job.status) ? 'pickup' : 'farm');
  const pickup = job && makePoint(job.pickup_latitude, job.pickup_longitude, { address: job.pickup_address, owner_name: job.owner_name });
  const farm = job && makePoint(job.destination_latitude, job.destination_longitude, { address: job.destination_address, farmer_name: job.farmer_name });
  const operator = job && makePoint(job.current_operator_lat, job.current_operator_lng);
  const destination = travelTarget === 'pickup' ? pickup : farm;
  const navUrl = navigationUrl(destination);
  const action = job?.actions?.operator_next;
  const actionLabel = action?.allowed ? ACTION_LABELS[action.status] : null;
  const currentIndex = Math.max(0, STAGES.findIndex(([status]) => status === job?.status));

  useEffect(() => {
    if (!assignmentId || !jobStatus || jobStatus === 'ACCEPTED' || !navigator.geolocation) return undefined;
    let stopped = false;
    let sending = false;
    let lastSent = 0;
    const watchId = navigator.geolocation.watchPosition(async ({ coords }) => {
      if (stopped || sending || Date.now() - lastSent < 15000) return;
      sending = true;
      lastSent = Date.now();
      try {
        await apiRef.current(`/api/operator/jobs/${assignmentId}/location/`, {
          method: 'POST', body: JSON.stringify({ latitude: coords.latitude, longitude: coords.longitude }),
        });
        if (mounted.current && !stopped) {
          setJobs(previous => previous?.map(item => item.id === assignmentId
            ? { ...item, current_operator_lat: coords.latitude, current_operator_lng: coords.longitude }
            : item));
          setGpsMessage('Your live location is being shared for this job.');
        }
      } catch (error) {
        if (!stopped) setGpsMessage(`Location update failed: ${errorMessage(error)}`);
      } finally { sending = false; }
    }, error => {
      if (!stopped) setGpsMessage(`GPS unavailable (${error.message}). Allow location access or use the map link.`);
    }, { enableHighAccuracy: true, maximumAge: 10000, timeout: 20000 });
    return () => { stopped = true; navigator.geolocation.clearWatch(watchId); };
  }, [assignmentId, jobStatus]);

  useEffect(() => { chatEnd.current?.scrollIntoView({ behavior: 'smooth', block: 'nearest' }); }, [chatMessages]);

  const advanceJob = async () => {
    if (!job || !action?.allowed || !ACTION_LABELS[action.status] || requestBusy.current) return;
    const expectedId = job.id;
    requestBusy.current = true;
    generation.current += 1;
    setBusy(true);
    setActionError('');
    try {
      await apiRef.current(`/api/operator/jobs/${expectedId}/status/`, {
        method: 'POST', body: JSON.stringify({ status: action.status }),
      });
      await refresh();
      onChangedRef.current?.();
    } catch (error) {
      if (mounted.current) {
        setActionError(errorMessage(error));
        // Reconcile immediately after a conflict; the server remains authoritative.
        void refresh({ silent: true });
      }
    } finally {
      requestBusy.current = false;
      if (mounted.current) setBusy(false);
    }
  };

  const loadChat = async () => {
    if (!bookingId) return;
    setChatOpen(true);
    setChatError('');
    try {
      const messages = await apiRef.current(`/api/bookings/${bookingId}/messages/`);
      if (mounted.current) setChatMessages(Array.isArray(messages) ? messages : []);
    } catch (error) { if (mounted.current) setChatError(errorMessage(error)); }
  };

  const sendChatMessage = async event => {
    event.preventDefault();
    const content = chatText.trim();
    if (!content || !bookingId || chatBusy) return;
    setChatBusy(true);
    setChatError('');
    try {
      const sent = await apiRef.current(`/api/bookings/${bookingId}/messages/`, {
        method: 'POST', body: JSON.stringify({ content }),
      });
      setChatMessages(previous => [...previous, sent]);
      setChatText('');
    } catch (error) { setChatError(errorMessage(error)); }
    finally { setChatBusy(false); }
  };

  if (jobs === null && !loadingError) return <section className="space-y-4" aria-label="Active Job & Live Tracking"><h2 className="text-2xl font-bold">Active Job &amp; Live Tracking</h2><p role="status" className="flex items-center gap-2 text-slate-500"><RefreshCw className="h-4 w-4 animate-spin" /> Loading assigned jobs…</p></section>;

  return (
    <section className="space-y-5" aria-label="Active Job & Live Tracking">
      <header className="flex flex-wrap items-start justify-between gap-3">
        <div><h2 className="text-2xl font-bold text-slate-900 dark:text-white">Active Job &amp; Live Tracking</h2><p className="text-sm text-slate-500">Follow the server-authorized workflow, share GPS, and keep the Farmer and Owner informed.</p></div>
        <button type="button" onClick={() => void refresh()} className="inline-flex items-center gap-2 rounded-xl border px-3 py-2 text-sm font-semibold" aria-label="Refresh active jobs"><RefreshCw className="h-4 w-4" /> Refresh</button>
      </header>

      {loadingError && <div role="alert" className="rounded-xl border border-red-200 bg-red-50 p-4 text-sm text-red-800">Could not load active assignments: {loadingError} <button type="button" className="ml-2 underline" onClick={() => void refresh()}>Retry</button></div>}
      {actionError && <div role="alert" className="rounded-xl border border-red-200 bg-red-50 p-4 text-sm text-red-800">{actionError}</div>}

      {jobs?.length > 1 && <label className="flex flex-wrap items-center gap-2 text-sm font-semibold">Choose active assignment
        <select value={selectedId ?? ''} onChange={event => setSelectedId(jobs.find(item => String(item.id) === event.target.value)?.id ?? null)} className="rounded-lg border bg-white px-3 py-2 dark:bg-slate-900">
          {jobs.map(item => <option key={item.id} value={item.id}>Booking #{item.booking_id} · {item.machine_title || 'Machinery'} · {readable(item.status)}</option>)}
        </select>
      </label>}

      {!job && !loadingError && <div className="rounded-2xl border border-slate-200 bg-white p-8 text-center dark:border-slate-800 dark:bg-slate-900"><Activity className="mx-auto mb-3 h-8 w-8 text-emerald-600" /><h3 className="font-bold">No active assignments</h3><p className="mt-1 text-sm text-slate-500">Accepted jobs and active work appear here. Completed, cancelled, rejected, and flagged assignments are kept out of this view.</p></div>}

      {job && <>
        <article className="overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-sm dark:border-slate-800 dark:bg-slate-900">
          <div className="grid md:grid-cols-[180px_1fr]">
            <div className="flex min-h-40 items-center justify-center bg-slate-100 dark:bg-slate-800">
              {job.machine_image ? <img src={job.machine_image} alt={job.machine_title || 'Rented machinery'} className="h-full max-h-52 w-full object-cover" onError={event => { event.currentTarget.style.display = 'none'; }} /> : <Tractor className="h-14 w-14 text-emerald-600" />}
            </div>
            <div className="space-y-4 p-5">
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div><h3 className="text-xl font-black text-slate-900 dark:text-white">{job.machine_title || 'Machinery'}</h3><p className="text-sm text-slate-500">{job.machine_category || 'Category unavailable'}</p></div>
                <span className="rounded-full bg-emerald-50 px-3 py-1 text-sm font-bold text-emerald-800 dark:bg-emerald-950/40 dark:text-emerald-300">{readable(job.status)}</span>
              </div>
              <div className="grid gap-2 text-sm sm:grid-cols-2">
                <p><b>Booking ID:</b> #{bookingId}</p><p><b>Assignment ID:</b> #{assignmentId}</p>
                <p><b>Planned start:</b> {dateText(job.start_date)}</p><p><b>Planned duration:</b> {durationText(job.start_date, job.end_date)}</p>
              </div>
              <div className="grid gap-4 border-t pt-4 text-sm sm:grid-cols-2">
                <ContactCard title="Machinery owner" name={job.owner_name} phone={job.owner_phone} address={job.pickup_address} />
                <ContactCard title="Farmer" name={job.farmer_name} phone={job.farmer_phone} address={job.destination_address} />
              </div>
              <div className="flex flex-wrap gap-2 border-t pt-4">
                {actionLabel ? <button type="button" disabled={busy} onClick={advanceJob} className="inline-flex items-center gap-2 rounded-xl bg-emerald-700 px-5 py-3 font-bold text-white hover:bg-emerald-800 disabled:cursor-wait disabled:opacity-60">{busy ? <RefreshCw className="h-4 w-4 animate-spin" /> : <ArrowRight className="h-4 w-4" />}{busy ? 'Updating job…' : actionLabel}</button> : <p role="status" className="rounded-xl bg-amber-50 px-4 py-3 text-sm text-amber-900">{action?.reason || (job.status === 'ARRIVED_AT_RETURN' ? 'Waiting for the Owner to confirm machinery return.' : 'No operator action is currently permitted.')}</p>}
                <button type="button" onClick={() => void loadChat()} className="inline-flex items-center gap-2 rounded-xl border border-emerald-700 px-4 py-3 font-semibold text-emerald-800 hover:bg-emerald-50 dark:text-emerald-300"><MessageCircle className="h-4 w-4" /> Message Farmer &amp; Owner</button>
              </div>
              {job.status === 'ARRIVED_AT_FARM' && <p className="text-sm text-slate-500">The scheduled time is a planning reference. Start work when the server-authorized action is available.</p>}
              {job.status === 'ARRIVED_AT_PICKUP' && !job.owner_handover_confirmed_at && <p role="status" className="text-sm text-amber-800">The Owner must confirm machinery handover before you can collect it.</p>}
            </div>
          </div>
        </article>

        <section className="rounded-2xl border border-slate-200 bg-white p-5 dark:border-slate-800 dark:bg-slate-900" aria-label="Job progress timeline">
          <h3 className="mb-4 font-bold">Job progress</h3>
          <ol className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
            {STAGES.map(([status, title], index) => {
              const handoverEvent = status === 'OWNER_HANDOVER_CONFIRMED'
                ? job.status_history?.find(entry => entry.note === 'Owner confirmed machinery handover.')
                : null;
              const event = handoverEvent || job.status_history?.find(entry => entry.to_status === status);
              const done = status === 'OWNER_HANDOVER_CONFIRMED'
                ? !!job.owner_handover_confirmed_at || !!handoverEvent
                : index < currentIndex || !!event || (status === 'ACCEPTED' && !!job.accepted_at);
              const current = status === job.status;
              return <li key={status} className={`flex items-start gap-3 rounded-xl border p-3 ${current ? 'border-emerald-400 bg-emerald-50 dark:bg-emerald-950/20' : 'border-slate-100 dark:border-slate-800'}`}>
                <span className={`mt-0.5 flex h-6 w-6 shrink-0 items-center justify-center rounded-full ${done ? 'bg-emerald-600 text-white' : 'bg-slate-100 text-slate-500 dark:bg-slate-800'}`}>{done ? <Check className="h-4 w-4" /> : index + 1}</span>
                <div><p className={`text-sm font-semibold ${current ? 'text-emerald-800 dark:text-emerald-300' : ''}`}>{title}</p>{(event?.recorded_at || (status === 'ACCEPTED' && job.accepted_at)) && <time className="text-xs text-slate-500">{dateText(event?.recorded_at || job.accepted_at)}</time>}{current && <p className="text-xs text-slate-500">Current status</p>}</div>
              </li>;
            })}
          </ol>
        </section>

        <section className="space-y-3 rounded-2xl border border-slate-200 bg-white p-4 dark:border-slate-800 dark:bg-slate-900" aria-label="Live GPS tracking map">
          <div className="flex flex-wrap items-center justify-between gap-3"><div><h3 className="font-bold">Live GPS tracking</h3><p className="text-sm text-slate-500">Route target: {travelTarget === 'pickup' ? 'machinery pickup' : 'farm destination'}.</p></div>
            {navUrl && <a href={navUrl} target="_blank" rel="noreferrer" className="inline-flex items-center gap-2 rounded-lg border px-3 py-2 text-sm font-semibold"><Navigation className="h-4 w-4" /> Navigate in Google Maps <ExternalLink className="h-3.5 w-3.5" /></a>}
          </div>
          {job.status !== 'ACCEPTED' && <p role="status" className="text-xs text-slate-500">{gpsMessage || (navigator.geolocation ? 'Allow location access to share live GPS with the booking participants.' : 'This browser does not provide GPS. Use the navigation link instead.')}</p>}
          {job.status !== 'ACCEPTED' && !navigator.geolocation && <p className="text-sm text-amber-800">Browser GPS is unavailable. The interactive map and navigation link remain available if coordinates or an address exist.</p>}
          {hasPoint(operator) || hasPoint(pickup) || hasPoint(farm)
            ? <OperatorRouteMap operatorLocation={operator} pickupLocation={pickup} destinationLocation={farm} status={job.status} />
            : <div className="flex min-h-40 items-center justify-center rounded-xl bg-slate-50 p-6 text-center text-sm text-slate-500 dark:bg-slate-800">Map coordinates have not been provided. Check the pickup/farm addresses or use a location link when one is available.</div>}
          {navUrl && <a className="inline-flex items-center gap-1 text-sm text-emerald-700 underline dark:text-emerald-300" href={navUrl} target="_blank" rel="noreferrer"><MapPin className="h-4 w-4" />Open route to {travelTarget === 'pickup' ? 'pickup location' : 'farm location'}</a>}
        </section>
      </>}

      {chatOpen && <div className="fixed inset-0 z-[10000] flex items-center justify-center bg-slate-950/60 p-4" role="dialog" aria-modal="true" aria-label="Message booking participants">
        <div className="flex max-h-[85vh] w-full max-w-xl flex-col overflow-hidden rounded-2xl bg-white shadow-2xl dark:bg-slate-900">
          <div className="flex items-center justify-between border-b p-4"><div><h3 className="font-bold">Message Farmer &amp; Owner</h3><p className="text-xs text-slate-500">Booking #{bookingId}</p></div><button type="button" onClick={() => setChatOpen(false)} aria-label="Close messages" className="rounded-lg p-2 hover:bg-slate-100 dark:hover:bg-slate-800"><X className="h-5 w-5" /></button></div>
          {chatError && <p role="alert" className="mx-4 mt-3 rounded-lg bg-red-50 p-3 text-sm text-red-700">{chatError}</p>}
          <div className="min-h-40 flex-1 space-y-3 overflow-y-auto p-4">{chatMessages.length === 0 ? <p className="py-8 text-center text-sm text-slate-500">No messages yet. Send a message to the Farmer and Owner.</p> : chatMessages.map(message => <div key={message.id} className="rounded-xl bg-slate-50 p-3 text-sm dark:bg-slate-800"><p className="mb-1 font-semibold">{message.sender_name || message.sender_username || 'Booking participant'}</p><p className="whitespace-pre-wrap">{message.content}</p><time className="mt-1 block text-right text-[11px] text-slate-500">{dateText(message.timestamp)}</time></div>)}<div ref={chatEnd} /></div>
          <form onSubmit={sendChatMessage} className="flex gap-2 border-t p-3"><input value={chatText} onChange={event => setChatText(event.target.value)} maxLength={2000} placeholder="Write a message…" className="min-w-0 flex-1 rounded-xl border bg-white px-3 py-2 text-sm dark:bg-slate-950" /><button type="submit" disabled={chatBusy || !chatText.trim()} className="inline-flex items-center gap-2 rounded-xl bg-emerald-700 px-4 py-2 font-semibold text-white disabled:opacity-50"><Send className="h-4 w-4" />Send</button></form>
        </div>
      </div>}
    </section>
  );
}

function ContactCard({ title, name, phone, address }) {
  return <div className="space-y-1.5"><h4 className="flex items-center gap-1.5 font-bold"><UserRound className="h-4 w-4 text-emerald-700" />{title}</h4><p>{name || 'Name unavailable'}</p><p className="text-slate-600 dark:text-slate-300">{address || 'Address unavailable'}</p>{phone ? <a className="inline-flex items-center gap-1 text-emerald-700 underline dark:text-emerald-300" href={`tel:${phone}`}><Phone className="h-3.5 w-3.5" />{phone}</a> : <p className="text-slate-500">Phone unavailable</p>}</div>;
}
