import React, { useEffect, useRef, useState } from 'react';
import L from 'leaflet';
import { useAuth } from '../context/AuthContext';

// No location is selected until the owner chooses one. Map centering is not a location.
function LocationMap({ location, onSelect }) {
  const container = useRef(null);
  const map = useRef(null);
  const marker = useRef(null);
  const select = useRef(onSelect);
  select.current = onSelect;
  useEffect(() => {
    const instance = L.map(container.current).setView([20.5937, 78.9629], 5);
    L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', {
      maxZoom: 19, attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors'
    }).addTo(instance);
    instance.on('click', e => select.current({ latitude: e.latlng.lat, longitude: e.latlng.lng }));
    map.current = instance;
    return () => { map.current = null; instance.remove(); };
  }, []);
  useEffect(() => {
    if (!map.current) return;
    if (marker.current) { marker.current.remove(); marker.current = null; }
    const lat = Number(location.latitude), lng = Number(location.longitude);
    if (location.latitude === '' || location.longitude === '' || !Number.isFinite(lat) || !Number.isFinite(lng) || Math.abs(lat) > 90 || Math.abs(lng) > 180) return;
    marker.current = L.marker([lat, lng], {
      draggable: true,
      icon: L.divIcon({ className: '', html: '<span style="font-size:28px">📍</span>', iconSize: [28, 32], iconAnchor: [14, 30] }),
      title: 'Machinery location'
    }).addTo(map.current);
    marker.current.on('dragend', e => { const p = e.target.getLatLng(); select.current({ latitude: p.lat, longitude: p.lng }); });
    if (!map.current.getBounds().contains([lat, lng]) || map.current.getZoom() < 10) map.current.setView([lat, lng], 12);
  }, [location.latitude, location.longitude]);
  return <div ref={container} className="h-64 w-full rounded-xl" aria-label="Machinery location map" />;
}

export default function EquipmentLocationPicker({ location, onChange }) {
  const { apiFetch } = useAuth();
  const [query, setQuery] = useState('');
  const [results, setResults] = useState([]);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const version = useRef(0);
  const timer = useRef(null);
  const cancel = () => { version.current += 1; clearTimeout(timer.current); setBusy(false); return version.current; };
  useEffect(() => () => { version.current += 1; clearTimeout(timer.current); }, []);

  const choose = (point, address = '') => {
    const lat = Number(point.latitude), lng = Number(point.longitude);
    if (!Number.isFinite(lat) || Math.abs(lat) > 90 || !Number.isFinite(lng) || Math.abs(lng) > 180) { setMessage('Choose valid coordinates.'); return; }
    const selected = { latitude: lat.toFixed(6), longitude: lng.toFixed(6), address: address.slice(0, 255) };
    const current = cancel();
    setResults([]); setMessage(address.length > 255 ? 'Address shortened; please review it.' : '');
    onChange(selected);
    if (address) return;
    setBusy(true);
    timer.current = setTimeout(async () => {
      try {
        const result = await apiFetch('/api/location/geocode/', { method: 'POST', body: JSON.stringify({ action: 'reverse', latitude: lat, longitude: lng }) });
        if (version.current !== current) return;
        const text = String(result.address || '');
        onChange({ ...selected, address: text.slice(0, 255) });
        if (text.length > 255) setMessage('Address shortened; please review it.');
      } catch (error) { if (version.current === current) setMessage(`${error.message} Enter the address manually.`); }
      finally { if (version.current === current) setBusy(false); }
    }, 1200);
  };
  const search = async () => {
    const current = cancel();
    if (query.trim().length < 3) { setMessage('Enter at least three characters.'); return; }
    setBusy(true); setMessage(''); setResults([]);
    try {
      const data = await apiFetch('/api/location/geocode/', { method: 'POST', body: JSON.stringify({ action: 'search', query: query.trim() }) });
      if (version.current !== current) return;
      setResults(data.results || []);
      if (!data.results?.length) setMessage('No results. Choose the map or use GPS.');
    } catch (error) { if (version.current === current) setMessage(error.message); }
    finally { if (version.current === current) setBusy(false); }
  };
  const gps = () => {
    const current = cancel(); setMessage('');
    if (!navigator.geolocation) { setMessage('Browser GPS is unavailable. Search or choose the map.'); return; }
    setBusy(true);
    navigator.geolocation.getCurrentPosition(({ coords }) => {
      if (current === version.current) choose({ latitude: coords.latitude, longitude: coords.longitude });
    }, error => { if (current === version.current) { setBusy(false); setMessage(`GPS unavailable: ${error.message}. Search or choose the map.`); } },
    { enableHighAccuracy: true, maximumAge: 0, timeout: 15000 });
  };
  return <fieldset className="space-y-2 border border-slate-200 dark:border-slate-700 rounded-xl p-3">
    <legend className="text-xs font-bold text-slate-500">Machinery pickup location</legend>
    <p className="text-xs text-slate-500">Search or select the machinery's actual pickup point. Search text and selected points are sent to OpenStreetMap Nominatim for lookup; map tiles use OpenStreetMap. Review the address before saving.</p>
    <div className="flex gap-2"><input aria-label="Search machinery address" value={query} maxLength={200} onChange={e => { cancel(); setResults([]); setQuery(e.target.value); }} placeholder="Search address" className="min-w-0 flex-1 p-2 border rounded text-xs dark:bg-slate-800" />
      <button type="button" onClick={search} disabled={busy} className="p-2 border rounded text-xs disabled:opacity-50">Search</button>
      <button type="button" onClick={gps} disabled={busy} className="p-2 border rounded text-xs disabled:opacity-50">Use GPS</button></div>
    {results.length > 0 && <ul aria-label="Machinery address results">{results.map((result, i) => <li key={i}><button type="button" className="text-left text-xs p-2 hover:bg-slate-100 dark:hover:bg-slate-800" onClick={() => choose(result, result.address)}>{result.address}</button></li>)}</ul>}
    <LocationMap location={location} onSelect={choose} />
    <p className="text-xs text-slate-500">Click the map or drag the pin. Coordinates: {location.latitude || '—'}, {location.longitude || '—'}</p>
    <label htmlFor="machinery-address" className="block text-xs font-bold text-slate-500">Machinery address or pickup directions</label>
    <input id="machinery-address" required maxLength={255} value={location.address} onChange={e => { cancel(); onChange({ ...location, address: e.target.value }); }} className="w-full p-2 border rounded text-xs dark:bg-slate-800" />
    {busy && <p role="status" className="text-xs">Looking up location…</p>}
    {message && <p role="alert" className="text-xs text-amber-700">{message}</p>}
  </fieldset>;
}
