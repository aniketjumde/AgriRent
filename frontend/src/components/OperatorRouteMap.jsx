import { useEffect, useRef } from 'react';
import L from 'leaflet';
import 'leaflet/dist/leaflet.css';

const getValidCoordinates = (location) => {
  if (!location || location.latitude === null || location.latitude === undefined || String(location.latitude).trim() === '' ||
      location.longitude === null || location.longitude === undefined || String(location.longitude).trim() === '') return null;
  const latitude = Number(location.latitude);
  const longitude = Number(location.longitude);
  if (!Number.isFinite(latitude) || latitude < -90 || latitude > 90 ||
      !Number.isFinite(longitude) || longitude < -180 || longitude > 180) return null;
  return { latitude, longitude };
};

const escapeHtml = (value) => String(value ?? '').replace(/[&<>"']/g, char => ({
  '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
})[char]);

const createCustomIcon = (color, label = '') => {
  return L.divIcon({
    html: `
      <div class="relative flex items-center justify-center w-8 h-8">
        <div class="absolute w-8 h-8 rounded-full animate-ping opacity-30" style="background-color: ${color}"></div>
        <div class="relative w-5 h-5 rounded-full border-2 border-white shadow-lg flex items-center justify-center text-[9px] font-black text-white" style="background-color: ${color}">
          ${label}
        </div>
      </div>
    `,
    className: 'custom-map-marker',
    iconSize: [32, 32],
    iconAnchor: [16, 16],
    popupAnchor: [0, -10]
  });
};

export default function OperatorRouteMap({ 
  operatorLocation, 
  pickupLocation, 
  destinationLocation, 
  status = 'ACCEPTED',
  isOnline = true
}) {
  const mapRef = useRef(null);
  const containerRef = useRef(null);
  const layersRef = useRef([]);

  useEffect(() => {
    if (!mapRef.current && containerRef.current) {
      const initialLocation = getValidCoordinates(operatorLocation) ||
        getValidCoordinates(pickupLocation) || getValidCoordinates(destinationLocation);
      const initialLat = initialLocation?.latitude ?? 20.5937;
      const initialLng = initialLocation?.longitude ?? 78.9629;

      const mapInstance = L.map(containerRef.current, {
        zoomControl: false
      }).setView([initialLat, initialLng], initialLocation ? 12 : 5);

      L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', {
        maxZoom: 19,
        attribution: '&copy; OpenStreetMap contributors'
      }).addTo(mapInstance);

      L.control.zoom({ position: 'topright' }).addTo(mapInstance);
      mapRef.current = mapInstance;
    }

    return () => {
      if (mapRef.current) {
        mapRef.current.stop();
        mapRef.current.remove();
        mapRef.current = null;
        layersRef.current = [];
      }
    };
  }, []);

  useEffect(() => {
    if (!mapRef.current) return;
    const map = mapRef.current;

    // Clear previous layers
    layersRef.current.forEach(layer => map.removeLayer(layer));
    layersRef.current = [];

    const boundsPoints = [];

    // 1. Last reported operator position (only when valid coordinates were returned)
    const operatorCoordinates = getValidCoordinates(operatorLocation);
    const pickupCoordinates = getValidCoordinates(pickupLocation);
    const destinationCoordinates = getValidCoordinates(destinationLocation);
    if (operatorCoordinates) {
      const opLat = operatorCoordinates.latitude;
      const opLng = operatorCoordinates.longitude;
      const markerColor = isOnline ? '#2563eb' : '#64748b';
      const opMarker = L.marker([opLat, opLng], {
        icon: createCustomIcon(markerColor, isOnline ? '🚜' : '💤')
      }).addTo(map);
      opMarker.bindPopup(`
        <div class="p-1.5 font-sans">
          <p class="font-bold text-xs ${isOnline ? 'text-blue-600' : 'text-slate-500'}">
            Reported operator location (${isOnline ? 'online' : 'offline'})
          </p>
          <p class="text-[10px] text-slate-500">Mission Status: ${escapeHtml(status)}</p>
          <p class="text-[9px] text-slate-400">Lat: ${opLat.toFixed(4)}, Lng: ${opLng.toFixed(4)}</p>
        </div>
      `);
      layersRef.current.push(opMarker);
      boundsPoints.push([opLat, opLng]);
    }

    // 2. Machine Pickup Marker (Amber)
    if (pickupCoordinates) {
      const pLat = pickupCoordinates.latitude;
      const pLng = pickupCoordinates.longitude;
      const pMarker = L.marker([pLat, pLng], {
        icon: createCustomIcon('#f59e0b', '📍')
      }).addTo(map);
      pMarker.bindPopup(`
        <div class="p-1.5 font-sans">
          <p class="font-bold text-xs text-amber-600">Step 1: Machine Pickup</p>
          <p class="text-[10px] text-slate-600">${escapeHtml(pickupLocation.address || 'Address unavailable')}</p>
          <p class="text-[10px] text-slate-500">Owner: ${escapeHtml(pickupLocation.owner_name || 'Owner')}</p>
        </div>
      `);
      layersRef.current.push(pMarker);
      boundsPoints.push([pLat, pLng]);
    }

    // 3. Farm Destination Marker (Emerald)
    if (destinationCoordinates) {
      const dLat = destinationCoordinates.latitude;
      const dLng = destinationCoordinates.longitude;
      const dMarker = L.marker([dLat, dLng], {
        icon: createCustomIcon('#10b981', '🌾')
      }).addTo(map);
      dMarker.bindPopup(`
        <div class="p-1.5 font-sans">
          <p class="font-bold text-xs text-emerald-600">Step 2: Farm Destination</p>
          <p class="text-[10px] text-slate-600">${escapeHtml(destinationLocation.address || 'Address unavailable')}</p>
          <p class="text-[10px] text-slate-500">Farmer: ${escapeHtml(destinationLocation.farmer_name || 'Farmer')}</p>
        </div>
      `);
      layersRef.current.push(dMarker);
      boundsPoints.push([dLat, dLng]);
    }

    // 4. Draw route lines based on workflow step
    // Phase 1: Heading to pickup -> Operator to Pickup (Amber dashed line)
    const isHeadingToPickup = ['ACCEPTED', 'TRAVELLING_TO_PICKUP', 'ARRIVED_AT_PICKUP', 'WORK_COMPLETED', 'RETURNING_TO_PICKUP', 'ARRIVED_AT_RETURN'].includes(status);
    if (isHeadingToPickup && operatorCoordinates && pickupCoordinates) {
      const poly = L.polyline([
        [operatorCoordinates.latitude, operatorCoordinates.longitude],
        [pickupCoordinates.latitude, pickupCoordinates.longitude]
      ], {
        color: '#f59e0b',
        weight: 4,
        dashArray: '8, 8',
        opacity: 0.85
      }).addTo(map);
      layersRef.current.push(poly);
    } 
    // Phase 2: Collected & heading to Farm -> Operator to Destination (Emerald solid line)
    else if (operatorCoordinates && destinationCoordinates) {
      const poly = L.polyline([
        [operatorCoordinates.latitude, operatorCoordinates.longitude],
        [destinationCoordinates.latitude, destinationCoordinates.longitude]
      ], {
        color: '#10b981',
        weight: 4,
        opacity: 0.85
      }).addTo(map);
      layersRef.current.push(poly);
    }

    // Fit map bounds to view all active points
    if (boundsPoints.length > 1) {
      const bounds = L.latLngBounds(boundsPoints);
      map.fitBounds(bounds, { padding: [50, 50], animate: false });
    } else if (boundsPoints.length === 1) {
      map.setView(boundsPoints[0], 13, { animate: false });
    }
  }, [operatorLocation, pickupLocation, destinationLocation, status, isOnline]);

  return (
    <div className="relative w-full h-full min-h-[380px] rounded-2xl overflow-hidden shadow-md border border-slate-200 dark:border-slate-800">
      <div ref={containerRef} className="w-full h-full min-h-[380px]"></div>
      
      {/* Legend Badge */}
      <div className="absolute bottom-3 left-3 z-[400] bg-white/90 dark:bg-slate-900/90 backdrop-blur-md px-3.5 py-2 rounded-xl shadow-lg border border-slate-200/80 dark:border-slate-800 text-[11px] font-bold flex flex-wrap items-center gap-3.5 text-slate-700 dark:text-slate-300">
        <div className="flex items-center gap-1.5">
          <span className={`w-3 h-3 rounded-full inline-block ${isOnline ? 'bg-blue-600' : 'bg-slate-400'}`}></span>
          <span>Reported operator ({isOnline ? 'online' : 'offline'})</span>
        </div>
        <div className="flex items-center gap-1.5">
          <span className="w-3 h-3 rounded-full bg-amber-500 inline-block"></span>
          <span>Pickup Yard</span>
        </div>
        <div className="flex items-center gap-1.5">
          <span className="w-3 h-3 rounded-full bg-emerald-500 inline-block"></span>
          <span>Farm Field</span>
        </div>
      </div>
    </div>
  );
}
