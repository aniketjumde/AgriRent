import React, { useState } from 'react';
import MapComponent from './MapComponent';

// The point remains in the parent's session state until it is submitted with a booking.
export default function FarmLocationPicker({ location, onSelect, onGps, onAddressChange, busy, error }) {
  const [showMap, setShowMap] = useState(false);
  return <section className="p-3 rounded-xl border border-blue-200 dark:border-blue-900/50 bg-blue-50/60 dark:bg-blue-950/20 text-xs space-y-2" aria-label="Farm service location">
    <h4 className="font-bold text-blue-800 dark:text-blue-300">Farm service location</h4>
    <p className="text-slate-500">Choose the service point with GPS or the map. Selected points are sent to OpenStreetMap Nominatim for an approximate address; map tiles are supplied by OpenStreetMap. Review the address before booking.</p>
    <p className="text-slate-600 dark:text-slate-400">{location?.latitude !== '' && location?.latitude != null ? location.latitude : '—'}, {location?.longitude !== '' && location?.longitude != null ? location.longitude : '—'}</p>
    <div className="flex gap-2 flex-wrap">
      <button type="button" onClick={onGps} disabled={busy} className="px-3 py-2 rounded-lg bg-blue-600 text-white font-bold disabled:opacity-50">Use browser GPS</button>
      <button type="button" onClick={() => setShowMap(v => !v)} className="px-3 py-2 rounded-lg border border-blue-300 font-bold">{showMap ? 'Hide farm map' : 'Choose on farm map'}</button>
    </div>
    {showMap && <div className="h-[420px] rounded-xl overflow-hidden"><MapComponent userLocation={location} onLocationChange={onSelect} /></div>}
    <label className="block font-bold" htmlFor="booking-farm-address">Farm address or directions</label>
    <input id="booking-farm-address" value={location?.address || ''} maxLength={255} onChange={e => onAddressChange(e.target.value)} className="w-full p-2 rounded-lg border border-slate-300 dark:bg-slate-900" />
    {busy && <p role="status">Looking up location…</p>}
    {error && <p role="alert" className="text-amber-700">{error} You can enter the address manually.</p>}
  </section>;
}
