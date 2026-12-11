import { localMinuteAtOrAfter } from '../components/bookingTime';
import React, { useState, useEffect, useRef } from 'react';
import { useNavigate, useLocation } from 'react-router-dom';
import { Search, Filter, Compass, Tractor, Bot, HelpCircle, MessageCircle, Mic, Star, Sparkles, X, Calendar, MapPin, RefreshCw, Send, Check, Info, ShieldAlert, ShoppingBag, Truck, CalendarDays, ArrowLeft, Bookmark, Clock, FileText, Receipt, CheckCircle2 } from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import { useLanguage } from '../context/LanguageContext';
import MapComponent from '../components/MapComponent';
import SmartBookingCart from '../components/SmartBookingCart';
import EquipmentDetailDrawer from '../components/EquipmentDetailDrawer';
import BookingReviewModal from '../components/BookingReviewModal';
import BookingTimeline from '../components/BookingTimeline';
import OperatorAssignmentDetails from '../components/OperatorAssignmentDetails';
import FarmLocationPicker from '../components/FarmLocationPicker';
import OperatorRouteMap from '../components/OperatorRouteMap';
import VoiceBookingModal from '../components/VoiceBookingModal';
import { loadRazorpayCheckout } from '../lib/razorpayCheckout';

import { getFallbackImage, handleImageError } from '../components/machineryImages';
import { MACHINERY_CATEGORIES, canonicalMachineryCategory, machineryCategoryMatches } from '../utils/machineryCategories';

const displayAvailability = status => status === 'Under Maintenance' ? 'Maintenance' : (status || 'Checking');

// Cart items survive sessions, but farm coordinates and address must not.
const stripCartLocation = (item) => {
  const { farmer_lat, farmer_lng, farm_latitude, farm_longitude, latitude, longitude, lat, lng,
    farm_address, farmer_address, farmer_location, quote_id, quote_expires_at, ...safe } = item;
  return safe;
};
const cartItemsForLocation = (items, location) => items.map(item => ({
  ...stripCartLocation(item), farmer_lat: location.latitude, farmer_lng: location.longitude,
  farm_address: String(location.address || '').trim()
}));

export default function FarmerDashboard() {
  const { apiFetch, user, token } = useAuth();
  const bookingRefreshApi = useRef(apiFetch);
  useEffect(() => { bookingRefreshApi.current = apiFetch; }, [apiFetch]);
  const { t, locale } = useLanguage();
  const navigate = useNavigate();
  const location = useLocation();

  const [listings, setListings] = useState([]);
  const [bookings, setBookings] = useState([]);
  const [workflowError, setWorkflowError] = useState('');
  const [loading, setLoading] = useState(false);
  const [activeSubTab, setActiveSubTab] = useState('listings'); // 'listings', 'my-bookings', 'govt-schemes'

  // Weather Advisory states
  const [weatherData, setWeatherData] = useState(null);
  const [weatherLoading, setWeatherLoading] = useState(false);

  // Government Subsidies & Loan Checker states
  const [govtSchemes, setGovtSchemes] = useState(null);
  const [loanIncome, setLoanIncome] = useState('');
  const [loanLand, setLoanLand] = useState('');
  const [loanCost, setLoanCost] = useState('');
  const [loanResult, setLoanResult] = useState(null);
  const [loanLoading, setLoanLoading] = useState(false);

  // Search & Filters
  const [searchTerm, setSearchTerm] = useState('');
  const [categoryFilter, setCategoryFilter] = useState('');
  const [maxPriceFilter, setMaxPriceFilter] = useState(3000);
  const [bookingStatusFilter, setBookingStatusFilter] = useState('All');

  // Equipment Details View
  const [selectedDetailListing, setSelectedDetailListing] = useState(null);

  // Booking Modal States (Cooperative splits & Insurance options added)
  const [bookingListing, setBookingListing] = useState(null);
  const [startDate, setStartDate] = useState('');
  const [bookingTime, setBookingTime] = useState('08:00');
  const [calendar, setCalendar] = useState(null);
  const [calendarError, setCalendarError] = useState('');
  const [selectedAvailability, setSelectedAvailability] = useState(null);
  const [usageHours, setUsageHours] = useState('8');
  const [bookingAcreage, setBookingAcreage] = useState(2);
  const [bookingOperation, setBookingOperation] = useState('Land Preparation');
  const [bookingQuoteState, setBookingQuoteState] = useState({ requestKey: '', data: null, error: '' });
  const [bookingQuoteLoading, setBookingQuoteLoading] = useState(false);
  const [acceptedBookingQuoteId, setAcceptedBookingQuoteId] = useState('');
  const [deliveryOption, setDeliveryOption] = useState('Pickup'); // 'Pickup' or 'Delivery'
  const [microRentalShared, setMicroRentalShared] = useState(false);
  const [insuranceOptIn, setInsuranceOptIn] = useState(false);
  const [requiresOperator, setRequiresOperator] = useState(false);
  const [paymentsList, setPaymentsList] = useState([]);
  
  // Farm coordinates remain in component memory until explicitly submitted in a booking.
  const [farmerLocation, setFarmerLocation] = useState({ latitude: '', longitude: '', address: '' });
  const farmerLatitude = Number(farmerLocation?.latitude);
  const farmerLongitude = Number(farmerLocation?.longitude);
  const hasFarmCoordinates = farmerLocation?.latitude !== null && farmerLocation?.latitude !== undefined &&
    String(farmerLocation.latitude).trim() !== '' && farmerLocation?.longitude !== null && farmerLocation?.longitude !== undefined &&
    String(farmerLocation.longitude).trim() !== '' && Number.isFinite(farmerLatitude) && farmerLatitude >= -90 && farmerLatitude <= 90 &&
    Number.isFinite(farmerLongitude) && farmerLongitude >= -180 && farmerLongitude <= 180;
  const [gpsLoading, setGpsLoading] = useState(false);
  const [gpsError, setGpsError] = useState(null);
  const [geocodeLoading, setGeocodeLoading] = useState(false);
  const [geocodeError, setGeocodeError] = useState('');
  const [addressQuery, setAddressQuery] = useState('');
  const [addressResults, setAddressResults] = useState([]);
  const locationVersion = useRef(0);
  const geocodeTimer = useRef(null);
  const geocodeCache = useRef(new Map());
  useEffect(() => () => { locationVersion.current += 1; clearTimeout(geocodeTimer.current); }, []);
  const [searchRadiusKm, setSearchRadiusKm] = useState(25);
  const [availabilityFilter, setAvailabilityFilter] = useState('all'); // all, available, busy
  const [sortByFilter, setSortByFilter] = useState('distance'); // distance, price_low, price_high, rating
  const [nearbyListings, setNearbyListings] = useState([]);
  const [nearbyLoading, setNearbyLoading] = useState(false);
  const nearbyRequestVersion = useRef(0);
  const [viewModeMobile, setViewModeMobile] = useState('both'); // 'map', 'list', 'both'

  // Smart Booking Cart State (persisted in localStorage)
  const [cartItems, setCartItems] = useState(() => {
    try {
      const saved = localStorage.getItem('agrirent_smart_cart');
      return saved ? JSON.parse(saved).map(stripCartLocation) : [];
    } catch (e) {
      return [];
    }
  });
  const [isCartOpen, setIsCartOpen] = useState(false);
  const [validatingCart, setValidatingCart] = useState(false);
  const [cartNotice, setCartNotice] = useState('');
  const [drawerEquipment, setDrawerEquipment] = useState(null);
  const [paymentLoadingId, setPaymentLoadingId] = useState(null);
  const [paymentLoadingPhase, setPaymentLoadingPhase] = useState('');
  const [paymentErrors, setPaymentErrors] = useState({});
  const paymentAttemptRef = useRef(null);
  const [paymentReceiptModal, setPaymentReceiptModal] = useState(null);
  const [notes, setNotes] = useState('');
  const [bookingLoading, setBookingLoading] = useState(false);

  // Booking Confirmation Receipt Modal
  const [receiptData, setReceiptData] = useState(null);

  // Booking record summary modal
  const [showLedgerBooking, setShowLedgerBooking] = useState(null);

  // Live Operator GPS Mission Tracking Modal
  const [trackingAssignment, setTrackingAssignment] = useState(null);
  const [trackingLoading, setTrackingLoading] = useState(false);

  // Farmer Analytics Summary State
  const [analyticsData, setAnalyticsData] = useState(null);
  const [farmerNotifications, setFarmerNotifications] = useState([]);

  // AI Recommendation Connector
  const [cropType, setCropType] = useState('Paddy');
  const [landSize, setLandSize] = useState(5.0);
  const [taskType, setTaskType] = useState('Harvesting');
  const [aiRecResult, setAiRecResult] = useState(null);
  const [aiLoading, setAiLoading] = useState(false);
  // Step 8: AI Booking Review Modal state
  const [reviewModalOpen, setReviewModalOpen] = useState(false);
  const [reviewBookingError, setReviewBookingError] = useState(null);
  const [selectedReviewMatch, setSelectedReviewMatch] = useState(null);
  const [aiMatchResults, setAiMatchResults] = useState(null);
  const [aiMatchLoading, setAiMatchLoading] = useState(false);

  // Voice Booking
  const [isVoiceOpen, setIsVoiceOpen] = useState(false);
  const [recFilterTab, setRecFilterTab] = useState('All'); // 'All' or 'Saved'

  // Chat Log integration
  const [activeChatBooking, setActiveChatBooking] = useState(null);
  const [chatMessages, setChatMessages] = useState([]);
  const [newMessage, setNewMessage] = useState('');

  // SIH Stats Ribbon States
  const [aiRecCount, setAiRecCount] = useState(4);
  const [aiRecHistory, setAiRecHistory] = useState([
    {
      id: "rec-1",
      crop: "Paddy",
      task: "Harvesting",
      recommendation: "Kubota Harvester",
      category: "Harvester",
      reason: "High efficiency harvester recommended for paddy field harvesting on wet terrain.",
      timestamp: "2026-06-19T09:15:00Z",
      saved: true,
      confidence: 96
    },
    {
      id: "rec-2",
      crop: "Sugarcane",
      task: "Tilling",
      recommendation: "John Deere 5050D Tractor",
      category: "Tractor",
      reason: "Heavy tractor suggested for high-depth sugarcane root bed tilling.",
      timestamp: "2026-06-18T14:30:00Z",
      saved: false,
      confidence: 92
    },
    {
      id: "rec-3",
      crop: "Cotton",
      task: "Sowing",
      recommendation: "Pneumatic Planter Seeder",
      category: "Seeder",
      reason: "Precision pneumatic seeder recommended for even spacing of cotton crops.",
      timestamp: "2026-06-17T11:05:00Z",
      saved: true,
      confidence: 89
    },
    {
      id: "rec-4",
      crop: "Wheat",
      task: "Spraying",
      recommendation: "Boom Sprayer",
      category: "Sprayer",
      reason: "Tractor-mounted boom sprayer suggested for pesticide coverage over 8.0 acres of wheat.",
      timestamp: "2026-06-16T08:20:00Z",
      saved: false,
      confidence: 94
    }
  ]);
  const [voiceBookingCount, setVoiceBookingCount] = useState(0);
  const [voiceHistory, setVoiceHistory] = useState([]);
  const [showVoiceHistory, setShowVoiceHistory] = useState(false);
  const [showAiHistory, setShowAiHistory] = useState(false);

  const toggleSaveAiRec = (id) => {
    setAiRecHistory(prev => prev.map(rec => {
      if (rec.id === id) {
        const nextSaved = !rec.saved;
        alert(nextSaved ? "Recommendation saved successfully!" : "Recommendation removed from saved list.");
        return { ...rec, saved: nextSaved };
      }
      return rec;
    }));
  };

  const deleteAiRec = (id) => {
    if (window.confirm("Are you sure you want to delete this recommendation from history?")) {
      setAiRecHistory(prev => prev.filter(rec => rec.id !== id));
      setAiRecCount(prev => Math.max(0, prev - 1));
    }
  };

  const deleteVoiceQuery = (id) => {
    if (window.confirm("Are you sure you want to delete this voice query from history?")) {
      setVoiceHistory(prev => prev.filter(vq => vq.id !== id));
      setVoiceBookingCount(prev => Math.max(0, prev - 1));
    }
  };

  const applyAiRecFilter = (rec) => {
    setCategoryFilter(rec.category);
    setActiveSubTab('listings');
    setSelectedDetailListing(null);
    navigate('/dashboard');
    alert(`Applied recommended category filter: "${rec.category}"`);
  };


  // Save cart changes to localStorage
  useEffect(() => {
    try {
      localStorage.setItem('agrirent_smart_cart', JSON.stringify(cartItems.map(stripCartLocation)));
    } catch (e) {
      console.warn("Could not save cart to storage:", e);
    }
  }, [cartItems]);

  const cancelLocationLookup = () => {
    locationVersion.current += 1;
    clearTimeout(geocodeTimer.current);
    setGpsLoading(false);
    setGeocodeLoading(false);
    return locationVersion.current;
  };

  const reversePoint = (point, version) => {
    setGeocodeError('');
    setGeocodeLoading(true);
    const key = `reverse:${point.latitude},${point.longitude}`;
    geocodeTimer.current = setTimeout(async () => {
      try {
        let result = geocodeCache.current.get(key);
        if (!result) {
          result = await apiFetch('/api/location/geocode/', { method: 'POST', body: JSON.stringify({ action: 'reverse', ...point }) });
          geocodeCache.current.set(key, result);
        }
        if (version !== locationVersion.current) return;
        const address = String(result.address || '');
        setFarmerLocation(prev => ({ ...prev, address: address.slice(0, 255) }));
        if (address.length > 255) setGeocodeError('Address was shortened to fit the booking field; please review it.');
      } catch (error) {
        if (version === locationVersion.current) setGeocodeError(error.message || 'Address lookup failed; enter the address manually.');
      } finally {
        if (version === locationVersion.current) setGeocodeLoading(false);
      }
    }, 1200);
  };

  const selectFarmPoint = (point, address = '') => {
    const version = cancelLocationLookup();
    const latitude = Number(point.latitude), longitude = Number(point.longitude);
    if (!Number.isFinite(latitude) || latitude < -90 || latitude > 90 || !Number.isFinite(longitude) || longitude < -180 || longitude > 180) {
      setGpsError('Invalid coordinates. Select a valid point.'); return;
    }
    const next = { latitude: Number(latitude.toFixed(6)), longitude: Number(longitude.toFixed(6)) };
    setGpsError(null);
    setAddressResults([]);
    setFarmerLocation({ ...next, address: address.slice(0, 255) });
    if (address) {
      setGeocodeError(address.length > 255 ? 'Address was shortened to fit the booking field; please review it.' : '');
    } else reversePoint(next, version);
  };

  const requestBrowserGps = () => {
    const version = cancelLocationLookup();
    if (!navigator.geolocation) {
      setGpsError('Geolocation is unavailable. Search an address or select a point on the map.'); return;
    }
    setGpsLoading(true); setGpsError(null);
    navigator.geolocation.getCurrentPosition(pos => {
      if (version !== locationVersion.current) return;
      setGpsLoading(false);
      selectFarmPoint({ latitude: pos.coords.latitude, longitude: pos.coords.longitude });
    }, err => {
      if (version !== locationVersion.current) return;
      setGpsLoading(false);
      setGpsError(err.code === 1 ? 'Location permission denied. Search an address or select a point on the map.' :
        err.code === 3 ? 'Location request timed out. Retry, search an address or select the map.' :
        'Location unavailable. Retry, search an address or select the map.');
    }, { enableHighAccuracy: true, timeout: 15000, maximumAge: 0 });
  };

  const searchFarmAddress = async (event) => {
    event.preventDefault();
    const query = addressQuery.trim();
    if (query.length < 3) { setGeocodeError('Enter at least three characters to search.'); return; }
    const version = cancelLocationLookup();
    setGeocodeError(''); setGeocodeLoading(true); setAddressResults([]);
    try {
      const key = `search:${query}`;
      let result = geocodeCache.current.get(key);
      if (!result) {
        result = await apiFetch('/api/location/geocode/', { method: 'POST', body: JSON.stringify({ action: 'search', query }) });
        geocodeCache.current.set(key, result);
      }
      if (version !== locationVersion.current) return;
      setAddressResults(result.results || []);
      if (!result.results?.length) setGeocodeError('No address found. Try a more detailed search or select the map.');
    } catch (error) {
      if (version === locationVersion.current) setGeocodeError(error.message || 'Address search failed. Select the map or enter coordinates manually.');
    } finally { if (version === locationVersion.current) setGeocodeLoading(false); }
  };

  const selectedStart = startDate && bookingTime ? new Date(`${startDate}T${bookingTime}:00`) : null;
  const selectedEnd = selectedStart && Number(usageHours) > 0 ? new Date(selectedStart.getTime() + Number(usageHours) * 3600000) : null;
  const hasSchedule = selectedStart && selectedEnd && Number.isFinite(selectedStart.getTime()) && selectedStart > new Date();
  const calendarEquipmentId = bookingListing?.id || selectedDetailListing?.id;
  useEffect(() => {
    let cancelled = false;
    setCalendar(null);
    setCalendarError('');
    if (!calendarEquipmentId || !startDate || !Number(usageHours)) return () => { cancelled = true; };
    const dayStart = new Date(`${startDate}T00:00:00`);
    if (!Number.isFinite(dayStart.getTime())) return () => { cancelled = true; };
    const refresh = () => apiFetch('/api/equipment/calendar/', { method: 'POST', body: JSON.stringify({
      equipment_id: calendarEquipmentId, day_start: dayStart.toISOString(), duration_hours: Number(usageHours)
    }) }).then(result => { if (!cancelled) { setCalendar(result); setCalendarError(''); } })
      .catch(() => { if (!cancelled) { setCalendar(null); setCalendarError('Availability calendar could not be loaded.'); } });
    refresh();
    const timer = setInterval(refresh, 30000);
    return () => { cancelled = true; clearInterval(timer); };
  }, [calendarEquipmentId, startDate, usageHours]);

  useEffect(() => {
    let cancelled = false;
    setSelectedAvailability(null);
    let timer;
    if (calendarEquipmentId && hasSchedule) {
      const refresh = () => apiFetch('/api/equipment/availability/', {method:'POST', body: JSON.stringify({equipment_id:calendarEquipmentId,
        start_date:selectedStart.toISOString(), end_date:selectedEnd.toISOString()})})
        .then(result => { if (!cancelled) setSelectedAvailability(result); })
        .catch(() => { if (!cancelled) setSelectedAvailability({available:false, message:'Availability could not be checked.'}); });
      refresh();
      timer = setInterval(refresh, 30000);
    }
    return () => { cancelled = true; clearInterval(timer); };
  }, [calendarEquipmentId, startDate, bookingTime, usageHours]);

  // Refresh the unfiltered catalog as well as nearby search, without blocking booking.
  useEffect(() => {
    let active = true;
    const refresh = () => {
      if (document.visibilityState !== 'visible') return;
      apiFetch('/api/equipment/').then(data => { if (active) setListings(data); })
        .catch(error => console.warn('Could not refresh equipment status:', error));
    };
    const timer = window.setInterval(refresh, 30000);
    window.addEventListener('focus', refresh);
    return () => { active = false; window.clearInterval(timer); window.removeEventListener('focus', refresh); };
  }, [apiFetch]);

  // Fetch nearby inventory only after the Farmer has explicitly supplied a valid location.
  const fetchNearbyEquipment = async (loc = farmerLocation, radius = searchRadiusKm, cat = categoryFilter, maxP = maxPriceFilter, avail = availabilityFilter, sort = sortByFilter) => {
    const version = ++nearbyRequestVersion.current;
    const lat = Number(loc?.latitude);
    const lng = Number(loc?.longitude);
    if (loc?.latitude === null || loc?.latitude === undefined || String(loc.latitude).trim() === '' ||
        loc?.longitude === null || loc?.longitude === undefined || String(loc.longitude).trim() === '' ||
        !Number.isFinite(lat) || lat < -90 || lat > 90 || !Number.isFinite(lng) || lng < -180 || lng > 180) {
      setNearbyListings([]);
      setNearbyLoading(false);
      return;
    }
    setNearbyLoading(true);
    try {
      const params = new URLSearchParams({
        lat: String(lat),
        lng: String(lng),
        radius: radius,
        category: cat ? (canonicalMachineryCategory(cat) || cat) : '',
        max_price: maxP || '',
        availability: avail || 'all',
        sort_by: sort || 'distance'
      });
      if (hasSchedule) { params.set('start_date', selectedStart.toISOString()); params.set('end_date', selectedEnd.toISOString()); }
      const data = await apiFetch(`/api/equipment/nearby/?${params.toString()}`);
      if (version === nearbyRequestVersion.current && data && data.results) {
        setNearbyListings(data.results);
      }
    } catch (e) {
      if (version === nearbyRequestVersion.current) { setNearbyListings([]); setGpsError('Nearby equipment could not be loaded. Please retry.'); }
      console.warn("Failed fetching nearby equipment:", e);
    } finally {
      if (version === nearbyRequestVersion.current) setNearbyLoading(false);
    }
  };

  // Trigger nearby fetch whenever filters or location change
  useEffect(() => {
    const refresh = () => fetchNearbyEquipment(farmerLocation, searchRadiusKm, categoryFilter, maxPriceFilter, availabilityFilter, sortByFilter);
    refresh();
    const timer = setInterval(refresh, 30000);
    return () => { clearInterval(timer); nearbyRequestVersion.current += 1; };
  }, [farmerLocation.latitude, farmerLocation.longitude, searchRadiusKm, categoryFilter, maxPriceFilter, availabilityFilter, sortByFilter, startDate, bookingTime, usageHours]);

  // Cart operations
  const handleAddToCart = (item) => {
    setCartItems(prev => {
      // Check if item already exists
      const exists = prev.findIndex(i => i.equipment_id === item.equipment_id);
      if (exists >= 0) {
        const updated = [...prev];
        updated[exists] = item;
        return updated;
      }
      return [...prev, item];
    });
    setDrawerEquipment(null);
    setIsCartOpen(true);
  };

  const handleUpdateCartItem = (itemId, updatedData) => {
    setCartItems(prev => prev.map(i => i.id === itemId ? { ...i, ...updatedData } : i));
  };

  const handleRemoveCartItem = (itemId) => {
    setCartItems(prev => prev.filter(i => i.id !== itemId));
  };

  const handleClearCart = () => {
    if (window.confirm("Are you sure you want to clear your agricultural booking cart?")) {
      setCartItems([]);
    }
  };

  const handleValidateCart = async (items = cartItems) => {
    if (!Array.isArray(items)) items = cartItems;
    if (items.length === 0) return;
    if (!hasFarmCoordinates) { setCartNotice('Select a valid farm location before checking the cart.'); return; }
    setValidatingCart(true);
    try {
      const res = await apiFetch('/api/cart/validate/', {
        method: 'POST',
        body: JSON.stringify({
          farmer_lat: farmerLocation.latitude,
          farmer_lng: farmerLocation.longitude,
          farm_address: farmerLocation.address || '',
          items: cartItemsForLocation(items, farmerLocation)
        })
      });

      if (res && res.items) {
        setCartItems(res.items.map((vi, idx) => ({
          ...items[idx],
          ...vi,
          conflict_warning: vi.conflict_warning
        })));
        if (!res.valid) {
          setCartNotice('Some selected times are unavailable. Choose a suggested time below.');
        } else {
          setCartNotice('Availability and prices updated. Please review before continuing.');
        }
      }
    } catch (e) {
      setCartNotice(e.message || 'Could not check availability. Please try again.');
    } finally {
      setValidatingCart(false);
    }
  };

  const handleUseCartSuggestion = (item) => {
    if (!item.next_available_start || validatingCart) return;
    const start = new Date(localMinuteAtOrAfter(item.next_available_start));
    const duration = new Date(item.end_date).getTime() - new Date(item.start_date).getTime();
    if (!Number.isFinite(start.getTime()) || !Number.isFinite(duration) || duration <= 0) return;
    const items = cartItems.map(entry => entry.id === item.id ? {
      ...entry, start_date: start.toISOString(), end_date: new Date(start.getTime() + duration).toISOString(),
      conflict_warning: 'Checking this time…', next_available_start: null, quote_id: null
    } : entry);
    setCartItems(items);
    void handleValidateCart(items);
  };

  const handleProceedCartCheckout = async () => {
    if (cartItems.length === 0) return;
    if (!hasFarmCoordinates) { alert('Select a valid farm location before validating the cart.'); return; }
    setValidatingCart(true);
    try {
      // Revalidate entire cart against backend dynamic pricing before booking creation
      const valRes = await apiFetch('/api/cart/validate/', {
        method: 'POST',
        body: JSON.stringify({
          farmer_lat: farmerLocation.latitude,
          farmer_lng: farmerLocation.longitude,
          farm_address: farmerLocation.address || '',
          items: cartItemsForLocation(cartItems, farmerLocation)
        })
      });

      if (!valRes.valid) {
        setCartNotice('Some selected times are unavailable. Choose a suggested time below.');
        if (valRes.items) {
          setCartItems(valRes.items.map((item, index) => ({
            ...cartItems[index],
            ...item,
            conflict_warning: item.conflict_warning
          })));
        }
        setValidatingCart(false);
        return;
      }

      // A revalidation can change the server price. Require explicit Farmer consent
      // before accepting any fresh quote whose total differs from the reviewed cart.
      const changedPrices = valRes.items
        .map((item, index) => ({
          item,
          previous: Number(cartItems[index]?.item_total ?? cartItems[index]?.estimated_cost ?? 0),
          next: Number(item.item_total ?? 0)
        }))
        .filter(({ previous, next }) => Math.round(previous * 100) !== Math.round(next * 100));
      const locationChanged = cartItems.some(item => String(item.farmer_lat ?? '') !== String(farmerLocation.latitude) || String(item.farmer_lng ?? '') !== String(farmerLocation.longitude) || String(item.farm_address || '') !== String(farmerLocation.address || ''));
      if (changedPrices.length || locationChanged) {
        setCartItems(valRes.items.map((item, index) => ({
          ...cartItems[index],
          ...item,
          conflict_warning: item.conflict_warning
        })));
        const changeSummary = changedPrices.map(({ item, previous, next }) =>
          `${item.equipment_title || 'Equipment'}: ₹${previous.toFixed(2)} → ₹${next.toFixed(2)}`
        ).join('\n');
        const accepted = window.confirm(
          `Review the current farm location (${farmerLocation.latitude}, ${farmerLocation.longitude}; ${farmerLocation.address || 'address not supplied'}) and the recalculated totals. Accept and submit the whole cart?\n\n${changeSummary || 'Prices unchanged.'}`
        );
        if (!accepted) return;
      }

      // Revalidated items carry fresh server-owned quote IDs. Create the whole cart
      // atomically so a conflict cannot leave only part of the Farmer's cart booked.
      const batchItems = valRes.items.map(item => ({
        quote_id: item.quote_id,
        equipment: item.equipment_id,
        start_date: item.start_date,
        end_date: item.end_date,
        rental_type: item.rental_type || 'hourly',
        duration: item.duration,
        acreage: item.acreage || 2.0,
        farming_operation: item.farming_operation || 'Land Preparation',
        delivery_option: item.delivery_option || 'Pickup',
        requires_operator: item.requires_operator === true || item.requires_operator === 'true',
        selected_operator_profile: item.selected_operator_profile || null,
        insurance_opt_in: item.insurance_opt_in === true || item.insurance_opt_in === 'true',
        micro_rental_shared: item.micro_rental_shared === true || item.micro_rental_shared === 'true',
        farmer_lat: item.farmer_lat ?? item.latitude ?? farmerLocation.latitude,
        farmer_lng: item.farmer_lng ?? item.longitude ?? farmerLocation.longitude,
        farm_address: item.farm_address || farmerLocation.address || '',
        notes: `Operation: ${item.farming_operation || 'Fieldwork'}, Acreage: ${item.acreage || 2} acres`
      }));
      await apiFetch('/api/bookings/batch/', {
        method: 'POST',
        body: JSON.stringify({ items: batchItems })
      });

      alert("Slots are temporarily reserved. Pay each booking in My Bookings before the payment hold expires; requests are sent to owners only after verified payment.");
      setCartItems([]);
      setIsCartOpen(false);
      setActiveSubTab('my-bookings');
      navigate('/dashboard/my-bookings');
      loadDashboardData();
    } catch (e) {
      if (e.message?.toLowerCase().includes('unauthorized') || e.message?.toLowerCase().includes('credentials')) {
        alert("Your session has expired or you are not logged in. Please log in again to confirm your booking.");
        navigate('/login');
      } else if (e.data?.code === 'slot_unavailable') {
        await handleValidateCart(cartItems);
        setCartNotice('A time was just booked by someone else. Please choose another time.');
      } else {
        setCartNotice(e.message || 'Could not complete this booking. Please try again.');
      }
    } finally {
      setValidatingCart(false);
    }
  };

  const loadPayments = async () => {
    try {
      const res = await apiFetch('/api/payments/history/');
      setPaymentsList(res || []);
    } catch (e) {
      console.warn("Could not load payment history:", e);
    }
  };

  useEffect(() => {
    let disposed = false, pending = false;
    const refresh = async () => {
      if (document.visibilityState !== 'visible' || pending) return;
      pending = true;
      try {
        const data = await bookingRefreshApi.current('/api/bookings/');
        if (!disposed) setBookings(data || []);
      } catch (error) { console.warn('Could not refresh bookings:', error); }
      finally { pending = false; }
    };
    const timer = window.setInterval(refresh, 5000);
    window.addEventListener('focus', refresh);
    return () => { disposed = true; window.clearInterval(timer); window.removeEventListener('focus', refresh); };
  }, []);

  const loadDashboardData = async () => {
    setLoading(true);
    setWeatherLoading(true);
    try {
      loadPayments();

      try {
        const analytics = await apiFetch('/api/dashboard/farmer/');
        setAnalyticsData(analytics);
      } catch (e) {
        console.warn("Could not load farmer analytics:", e);
      }

      try {
        const notifs = await apiFetch('/api/notifications/');
        setFarmerNotifications(notifs || []);
      } catch (e) {
        console.warn("Could not load notifications:", e);
      }

      const equipData = await apiFetch('/api/equipment/');
      setListings(equipData);

      const bookingData = await apiFetch('/api/bookings/');
      setBookings(bookingData);

      if (hasFarmCoordinates) {
        const wParams = new URLSearchParams({
          lat: String(farmerLatitude),
          lng: String(farmerLongitude),
          location: farmerLocation?.address || ''
        });
        const wData = await apiFetch(`/api/weather/?${wParams.toString()}`);
        setWeatherData(wData);
      } else {
        setWeatherData(null);
      }

      const schemesData = await apiFetch('/api/govt-schemes/');
      setGovtSchemes(schemesData);
    } catch (e) {
      console.error("Failed to load dashboard data:", e);
    } finally {
      setLoading(false);
      setWeatherLoading(false);
    }
  };

  const handleOpenLiveTracking = async (booking) => {
    const assignmentId = booking.latest_assignment?.id;
    if (!assignmentId) {
      alert("No operator assignment created yet for this booking. Once accepted, last-reported operator location may be available.");
      return;
    }
    setTrackingLoading(true);
    try {
      const trackData = await apiFetch(`/api/operator/jobs/${assignmentId}/tracking/`);
      setTrackingAssignment(trackData);
    } catch (e) {
      console.warn("Failed to fetch authorized live job tracking:", e);
      setTrackingAssignment(null);
      alert('Live tracking data is unavailable or you do not have access to it. No fallback route or location will be shown.');
    } finally {
      setTrackingLoading(false);
    }
  };

  useEffect(() => {
    const path = location.pathname;
    if (path === '/dashboard/ai-recs') {
      setActiveSubTab('ai-recs-history');
      setSelectedDetailListing(null);
    } else if (path === '/dashboard/voice-queries') {
      setActiveSubTab('voice-queries-history');
      setSelectedDetailListing(null);
    } else if (path === '/dashboard/my-bookings') {
      setActiveSubTab('my-bookings');
      setSelectedDetailListing(null);
    } else if (path === '/dashboard/govt-schemes') {
      setActiveSubTab('govt-schemes');
      setSelectedDetailListing(null);
    } else if (path === '/dashboard' || path === '/dashboard/') {
      setActiveSubTab('listings');
      setSelectedDetailListing(null);
    }
  }, [location.pathname]);

  // Refresh location-specific advisory only for a valid Farmer-selected farm point.
  useEffect(() => {
    if (!hasFarmCoordinates) return;
    const refreshDynamicWeather = async () => {
      try {
        const wParams = new URLSearchParams({
          lat: String(farmerLatitude),
          lng: String(farmerLongitude),
          location: farmerLocation.address || ''
        });
        const dynamicWData = await apiFetch(`/api/weather/?${wParams.toString()}`);
        setWeatherData(dynamicWData);
      } catch (err) {
        console.warn("Could not reload dynamic weather:", err);
      }
    };
    refreshDynamicWeather();
  }, [farmerLocation?.latitude, farmerLocation?.longitude, farmerLocation?.address, hasFarmCoordinates, farmerLatitude, farmerLongitude, apiFetch]);

  useEffect(() => {
    loadDashboardData();

    const handleDemoFilter = (e) => {
      if (e.detail && e.detail.category) {
        setCategoryFilter(e.detail.category);
      }
    };
    const handleNewBookingCreated = () => {
      loadDashboardData();
    };

    window.addEventListener('agrirent_demo_filter', handleDemoFilter);
    window.addEventListener('agrirent_new_booking_created', handleNewBookingCreated);

    return () => {
      window.removeEventListener('agrirent_demo_filter', handleDemoFilter);
      window.removeEventListener('agrirent_new_booking_created', handleNewBookingCreated);
    };
  }, []);

  useEffect(() => {
    const handleNewMessage = (e) => {
      if (activeChatBooking && e.detail.bookingId === activeChatBooking.id) {
        apiFetch(`/api/bookings/${activeChatBooking.id}/messages/`)
          .then(msgs => setChatMessages(msgs))
          .catch(err => console.error(err));
      }
    };
    window.addEventListener('agrirent_new_message', handleNewMessage);
    return () => {
      window.removeEventListener('agrirent_new_message', handleNewMessage);
    };
  }, [activeChatBooking]);

  const bookingDays = Math.ceil(Number(usageHours) / 24);
  const quoteStart = selectedStart;
  const quoteEnd = selectedEnd;
  const quoteFarmerLat = Number(farmerLocation?.latitude);
  const quoteFarmerLng = Number(farmerLocation?.longitude);
  let bookingQuoteInputError = '';
  if (bookingListing && startDate) {
    if (!hasSchedule) bookingQuoteInputError = 'Choose a future start time and duration.';
    else if (!hasFarmCoordinates) bookingQuoteInputError = 'Set a valid farm location before requesting a booking quote.';
    else if ((deliveryOption === 'Delivery' || requiresOperator) && !String(farmerLocation?.address || '').trim()) bookingQuoteInputError = 'Add a farm address before requesting delivery or operator assistance.';
    else if (!Number.isFinite(Number(bookingAcreage)) || Number(bookingAcreage) <= 0 || Number(bookingAcreage) > 10000) bookingQuoteInputError = 'Farm acreage must be greater than zero and no more than 10,000 acres.';
  }
  const bookingQuoteRequestBody = bookingListing && hasSchedule && !bookingQuoteInputError
    ? {
        equipment_id: bookingListing.id, start_date: quoteStart.toISOString(), end_date: quoteEnd.toISOString(),
        rental_type: 'hourly', duration: Number(usageHours), acreage: Number(bookingAcreage),
        farming_operation: bookingOperation, requires_operator: requiresOperator, delivery_option: deliveryOption,
        insurance_opt_in: insuranceOptIn, micro_rental_shared: microRentalShared,
        farmer_lat: quoteFarmerLat, farmer_lng: quoteFarmerLng, farm_address: String(farmerLocation?.address || '').trim()
      } : null;
  const bookingQuoteRequestKey = bookingQuoteRequestBody ? JSON.stringify(bookingQuoteRequestBody) : '';
  const currentBookingQuoteState = bookingQuoteState.requestKey === bookingQuoteRequestKey ? bookingQuoteState : null;
  const currentBookingQuote = currentBookingQuoteState?.data || null;
  const currentBookingQuoteError = bookingQuoteInputError || currentBookingQuoteState?.error || '';

  const requestBookingQuote = async () => {
    if (!bookingQuoteRequestBody || !bookingQuoteRequestKey) {
      setBookingQuoteState({ requestKey: bookingQuoteRequestKey, data: null, error: bookingQuoteInputError || 'Choose a valid schedule and farm location before requesting a quote.' });
      return null;
    }
    if (quoteStart.getTime() <= Date.now()) {
      setBookingQuoteState({ requestKey: bookingQuoteRequestKey, data: null, error: 'The booking start date must be in the future.' });
      return null;
    }
    setBookingQuoteLoading(true);
    setAcceptedBookingQuoteId('');
    try {
      const quote = await apiFetch('/api/pricing/quote/', {
        method: 'POST',
        body: JSON.stringify(bookingQuoteRequestBody)
      });
      const error = quote?.is_available ? '' : (quote?.conflict_message || 'This equipment is unavailable for the selected dates.');
      setBookingQuoteState({ requestKey: bookingQuoteRequestKey, data: quote, error });
      return quote;
    } catch (error) {
      setBookingQuoteState({ requestKey: bookingQuoteRequestKey, data: null, error: error.message || 'The server could not validate this booking quote.' });
      return null;
    } finally {
      setBookingQuoteLoading(false);
    }
  };

  const closeBookingModal = () => {
    setBookingListing(null);
    setBookingQuoteState({ requestKey: '', data: null, error: '' });
    setAcceptedBookingQuoteId('');
  };

  // Submit only the exact, current server quote after the Farmer accepts its total.
  const handleConfirmBooking = async (e) => {
    e.preventDefault();
    if (!bookingListing || bookingDays <= 0) return;
    if (!currentBookingQuote?.quote_id || currentBookingQuoteState?.requestKey !== bookingQuoteRequestKey) {
      await requestBookingQuote();
      return;
    }
    if (!currentBookingQuote.is_available) return;
    if (!currentBookingQuote.quote_expires_at || new Date(currentBookingQuote.quote_expires_at).getTime() <= Date.now()) {
      await requestBookingQuote();
      alert('The quote expired. A fresh quote was requested; review the updated total before continuing.');
      return;
    }
    if (acceptedBookingQuoteId !== currentBookingQuote.quote_id) return;

    setBookingLoading(true);
    try {
      const data = await apiFetch('/api/bookings/', {
        method: 'POST',
        body: JSON.stringify({
          quote_id: currentBookingQuote.quote_id,
          equipment: currentBookingQuote.equipment_id,
          start_date: currentBookingQuote.start_date,
          end_date: currentBookingQuote.end_date,
          rental_type: currentBookingQuote.rental_type,
          duration: currentBookingQuote.duration,
          acreage: currentBookingQuote.acreage,
          farming_operation: currentBookingQuote.farming_operation,
          delivery_option: bookingQuoteRequestBody.delivery_option,
          notes: notes.trim(),
          micro_rental_shared: bookingQuoteRequestBody.micro_rental_shared,
          insurance_opt_in: bookingQuoteRequestBody.insurance_opt_in,
          requires_operator: bookingQuoteRequestBody.requires_operator,
          farmer_lat: currentBookingQuote.farmer_location?.latitude ?? bookingQuoteRequestBody.farmer_lat,
          farmer_lng: currentBookingQuote.farmer_location?.longitude ?? bookingQuoteRequestBody.farmer_lng,
          farm_address: bookingQuoteRequestBody.farm_address
        })
      });

      if (!data.payment_before_approval) setReceiptData({
        bookingId: data.id,
        equipmentId: bookingListing.id,
        equipmentTitle: bookingListing.title,
        equipmentCategory: bookingListing.category,
        image_url: bookingListing.image_url,
        days: bookingDays,
        hours: usageHours,
        cost: data.total_cost,
        deliveryOption: data.delivery_option,
        status: data.status,
        farmer: user?.username,
        micro_rental_shared: data.micro_rental_shared,
        insurance_opt_in: data.insurance_opt_in
      });

      if (notes.includes('[Voice Booking Input]')) {
        setVoiceBookingCount(prev => prev + 1);
        setVoiceHistory(prev => [
          { query: notes, timestamp: new Date().toISOString() },
          ...prev
        ]);
      }

      setBookingListing(null);
      setStartDate('');
      setBookingQuoteState({ requestKey: '', data: null, error: '' });
      setAcceptedBookingQuoteId('');
      setBookingAcreage(2);
      setBookingOperation('Land Preparation');
      setDeliveryOption('Pickup');
      setMicroRentalShared(false);
      setInsuranceOptIn(false);
      setRequiresOperator(false);
      setNotes('');
      setSelectedDetailListing(null);
      if (data.payment_before_approval) await handlePayWithRazorpay(data);
      loadDashboardData();
    } catch (err) {
      if (err.data?.code === 'slot_unavailable') {
        setSelectedAvailability({ available: false, status: 'Busy', message: err.message, next_available_start: err.data.next_available_start });
        setAcceptedBookingQuoteId('');
        setBookingQuoteState({ requestKey: bookingQuoteRequestKey, data: null, error: err.message });
      } else {
        setBookingQuoteState({ requestKey: bookingQuoteRequestKey, data: null, error: err.message || 'Could not book this machinery. Please try again.' });
      }
    } finally {
      setBookingLoading(false);
    }
  };


  // --- RAZORPAY STANDARD CHECKOUT INTEGRATION ---
  const handlePayWithRazorpay = async (booking) => {
    // Prevent rapid duplicate clicks across bookings before React has rerendered.
    if (paymentAttemptRef.current) return;
    const attemptToken = Symbol(`razorpay-booking-${booking.id}`);
    paymentAttemptRef.current = attemptToken;
    setPaymentLoadingId(booking.id);
    setPaymentLoadingPhase('Loading secure checkout…');
    setPaymentErrors(previous => {
      const next = { ...previous };
      delete next[booking.id];
      return next;
    });

    const setAttemptPhase = phase => {
      if (paymentAttemptRef.current === attemptToken) setPaymentLoadingPhase(phase);
    };
    const finishAttempt = () => {
      if (paymentAttemptRef.current !== attemptToken) return;
      paymentAttemptRef.current = null;
      setPaymentLoadingId(null);
      setPaymentLoadingPhase('');
    };
    const showPaymentError = (message, retryable = true) => setPaymentErrors(previous => ({ ...previous, [booking.id]: { message, retryable } }));
    let checkoutOpened = false;
    let verificationStarted = false;
    let providerFailureReceived = false;
    let orderData = null;
    const explicitMockMode = Boolean(token?.startsWith('mock-')) || (() => {
      try { return window.localStorage.getItem('agrirent_use_mock_mode') === 'true'; }
      catch { return false; }
    })();

    const recordCheckoutCancellation = async (orderId) => {
      if (!orderId) return false;
      try {
        await apiFetch('/api/payments/razorpay/cancel/', {
          method: 'POST',
          body: JSON.stringify({ razorpay_order_id: orderId })
        });
        return true;
      } catch (err) {
        // A completed/authorized payment can race with modal dismissal; the server
        // rejects that downgrade, so do not offer another payment until refreshed.
        console.warn('Could not record Checkout dismissal:', err.message);
        return false;
      }
    };

    try {
      // Load and validate the SDK before creating an order. A CDN or CSP failure
      // therefore creates no orphan order and starts no payment attempt.
      const RazorpayCheckout = explicitMockMode ? null : await loadRazorpayCheckout();
      if (!explicitMockMode) setAttemptPhase('Preparing secure payment…');

      // The server creates or reuses the exact pending provider order. Never
      // create a synthetic production order or mark a payment successful here.
      orderData = await apiFetch('/api/payments/razorpay/order/', {
        method: 'POST',
        body: JSON.stringify({ booking_id: booking.id })
      });
      if (!orderData?.order_id) {
        throw new Error('The payment service did not return a valid Razorpay order.');
      }

      // Deliberate, explicit browser-local demo only. No Razorpay transaction occurs.
      if (explicitMockMode) {
        const mockPaymentId = `mock_pay_${Math.random().toString(36).substring(2, 12)}`;
        const verifyRes = await apiFetch('/api/payments/razorpay/verify/', {
          method: 'POST',
          body: JSON.stringify({
            booking_id: booking.id,
            razorpay_order_id: orderData.order_id,
            razorpay_payment_id: mockPaymentId
          })
        });
        if (verifyRes?.status === 'success') {
          setPaymentReceiptModal(verifyRes.transaction || null);
          alert('Demo-only payment simulation completed in this browser. No Razorpay charge was made.');
          loadDashboardData();
          loadPayments();
        } else {
          throw new Error(verifyRes?.message || 'The demo payment could not be simulated.');
        }
        return;
      }

      if (!orderData.key_id) {
        throw new Error('Razorpay public key is missing. No payment was started.');
      }

      setAttemptPhase('Opening Razorpay Checkout…');
      const options = {
        key: orderData.key_id,
        amount: orderData.amount,
        currency: orderData.currency || 'INR',
        name: 'AgriRent',
        description: `Rental payment for ${orderData.equipment_title || 'Agricultural Machinery'}`,
        order_id: orderData.order_id,
        handler: async function (response) {
          verificationStarted = true;
          setAttemptPhase('Verifying payment…');
          try {
            const verifyRes = await apiFetch('/api/payments/razorpay/verify/', {
              method: 'POST',
              body: JSON.stringify({
                booking_id: booking.id,
                razorpay_order_id: response.razorpay_order_id || orderData.order_id,
                razorpay_payment_id: response.razorpay_payment_id,
                razorpay_signature: response.razorpay_signature
              })
            });

            if (verifyRes?.status === 'success' && verifyRes.transaction?.status === 'Captured') {
              const currentBookingStatus = verifyRes.booking?.status || booking.status;
              alert(`Payment captured. Booking request status is ${currentBookingStatus}; payment does not bypass owner approval.`);
              setPaymentReceiptModal(verifyRes.transaction);
            } else if (verifyRes?.status === 'authorized') {
              const message = 'Payment is authorized but not yet captured. The booking has not been marked paid; refresh before retrying.';
              showPaymentError(message, false);
              alert(message);
            } else if (verifyRes?.status === 'pending') {
              const message = 'Payment is still pending with Razorpay. The booking has not been marked paid; refresh before retrying.';
              showPaymentError(message, false);
              alert(message);
            } else if (verifyRes?.status === 'failed') {
              showPaymentError('Razorpay reported that this payment failed. Retry when ready.');
              alert('Razorpay reported that this payment failed. You can retry from the booking.');
            } else if (verifyRes?.status === 'duplicate_capture') {
              showPaymentError('A duplicate capture was detected. One payment is recorded; contact support before trying again.', false);
              alert('Razorpay reported a duplicate capture. One payment is recorded; contact support to reconcile the additional charge.');
              setPaymentReceiptModal(verifyRes.transaction || null);
            } else if (verifyRes?.status === 'duplicate_authorization') {
              showPaymentError('A second authorization was detected. Contact support before retrying.', false);
              alert('Razorpay reported a second authorization for this booking. No additional capture was recorded; contact support before retrying.');
            } else {
              throw new Error(verifyRes?.message || 'Razorpay did not confirm a captured payment.');
            }
          } catch (err) {
            const message = `Payment submitted but not confirmed by the server: ${err.message}. It has not been marked paid; refresh or contact support.`;
            showPaymentError(message, false);
            alert(message);
          } finally {
            finishAttempt();
            loadDashboardData();
            loadPayments();
          }
        },
        prefill: {
          name: orderData.farmer?.name || user?.username || '',
          email: orderData.farmer?.email || user?.email || '',
          contact: orderData.farmer?.contact || user?.phone_number || ''
        },
        theme: { color: '#059669' },
        modal: {
          ondismiss: function () {
            if (verificationStarted || providerFailureReceived) return;
            setAttemptPhase('Saving checkout status…');
            void recordCheckoutCancellation(orderData.order_id).then(cancelled => {
              if (cancelled) {
                showPaymentError('Checkout was closed before payment completed. The booking remains unpaid. Choose Retry Payment to try again.');
              } else {
                showPaymentError('Could not confirm whether payment completed. Refresh the booking status before retrying.', false);
              }
            }).finally(() => {
              finishAttempt();
              loadDashboardData();
              loadPayments();
            });
          }
        }
      };

      const checkout = new RazorpayCheckout(options);
      checkout.on('payment.failed', function (response) {
        providerFailureReceived = true;
        const providerError = response?.error || {};
        void apiFetch('/api/payments/razorpay/failure/', {
          method: 'POST',
          body: JSON.stringify({
            razorpay_order_id: orderData.order_id,
            razorpay_payment_id: providerError.metadata?.payment_id,
            error_code: providerError.code,
            error_description: providerError.description
          })
        }).catch((err) => console.warn('Could not record Razorpay failure callback:', err.message))
          .finally(() => {
            const message = `Payment failed: ${providerError.description || 'Razorpay did not complete the payment.'} You can retry from this booking.`;
            showPaymentError(message);
            finishAttempt();
            alert(message);
            loadDashboardData();
            loadPayments();
          });
      });
      checkout.open();
      checkoutOpened = true;
      setAttemptPhase('Waiting for payment…');
    } catch (err) {
      // SDK failures occur before order creation. Cancel only a real server order
      // if Checkout setup failed after the order was created but before it opened.
      let cancellationConfirmed = true;
      if (orderData?.order_id && !checkoutOpened && !explicitMockMode) {
        cancellationConfirmed = await recordCheckoutCancellation(orderData.order_id);
      }
      showPaymentError(
        err.message || 'Razorpay Checkout could not start. No payment was started.',
        cancellationConfirmed,
      );
    } finally {
      // Keep Pay disabled while Checkout is open; callback handlers release it.
      if (!checkoutOpened) finishAttempt();
    }
  };

  const handleVerifyService = async (bookingId) => {
    if (!window.confirm('Confirm the service was completed?')) return;
    try {
      await apiFetch(`/api/bookings/${bookingId}/verify-service/`, { method: 'POST' });
      await loadDashboardData();
      setWorkflowError('');
    } catch (error) { setWorkflowError(error.message || 'Could not verify service. Please try again.'); }
  };

  const handleCloseBooking = async (bookingId) => {
    if (!window.confirm("Are you sure you want to close this completed booking? AgriRent does not automatically release funds or process owner payouts.")) return;
    try {
      await apiFetch(`/api/bookings/${bookingId}/status/`, {
        method: 'PATCH',
        body: JSON.stringify({ status: 'Closed', reason: 'Farmer verified work completion' })
      });
      alert(`Booking #${bookingId} has been successfully verified and closed.`);
      loadDashboardData();
    } catch (e) {
      alert("Error closing booking: " + e.message);
    }
  };

  const handleCancelBooking = async (bookingId) => {
    if (!window.confirm("Are you sure you want to cancel this booking request?")) return;
    try {
      const result = await apiFetch(`/api/bookings/${bookingId}/status/`, {
        method: 'PATCH',
        body: JSON.stringify({ status: 'Cancelled' })
      });
      if (result.refund) alert(result.refund.message || result.refund.error || 'Cancellation recorded; check payment history for refund status.');
      loadDashboardData();
    } catch (e) {
      alert("Cancellation failed: " + e.message);
    }
  };

  // Run AI Recommendation
  const handleRunAIMatching = async () => {
    if (!hasFarmCoordinates) {
      alert('Set your farm service point using GPS, the map, or Location settings before requesting AI matches.');
      return;
    }
    setAiMatchLoading(true);
    try {
      const res = await apiFetch('/api/ai/match/', {
        method: 'POST',
        body: JSON.stringify({
          farming_operation: taskType === 'Tilling' ? 'Tilling' : (taskType === 'Harvesting' ? 'Harvesting' : (taskType === 'Sowing' ? 'Sowing' : 'Land Preparation')),
          crop_type: cropType,
          land_size: landSize,
          farmer_lat: farmerLocation.latitude,
          farmer_lng: farmerLocation.longitude,
          start_date: hasSchedule ? selectedStart.toISOString() : new Date(Date.now() + 24 * 3600000).toISOString(),
          end_date: hasSchedule ? selectedEnd.toISOString() : new Date(Date.now() + 28 * 3600000).toISOString(),
          duration_hours: hasSchedule ? Number(usageHours) : 4.0,
          requires_operator: true
        })
      });
      setAiMatchResults(res);
      if (res.recommendations && res.recommendations.length > 0) {
        alert(`AI Matching Engine found ${res.recommendations.length} available machine-operator pairs for ${cropType}! Top match score: ${res.recommendations[0].match_metrics.overall_score}%`);
      } else {
        alert("No compatible machinery or operators found for this task in your radius.");
      }
    } catch (e) {
      alert("AI matching error: " + e.message);
    } finally {
      setAiMatchLoading(false);
    }
  };

  const handleReviewFromAdvisor = (recResult) => {
    const cat = recResult?.recommended_category?.toLowerCase() || '';
    const matchingListing = listings.find(l => machineryCategoryMatches(l.category, cat) && l.is_available) ||
                            listings.find(l => (l.category || '').toLowerCase().includes(cat) && l.is_available) ||
                            listings.find(l => machineryCategoryMatches(l.category, cat)) ||
                            listings[0];

    if (!matchingListing) {
      alert("No machinery found in inventory matching category: " + recResult?.recommended_category);
      return;
    }

    const durationHrs = recResult?.estimated_hours || 4.0;
    const hourlyRate = parseFloat(matchingListing.rental_price_per_hour || 500);
    const estBase = Math.round(hourlyRate * durationHrs);
    const estTax = Math.round(estBase * 0.05);

    const matchPayload = {
      equipment: matchingListing,
      operator: null,
      match_metrics: {
        overall_score: Math.round((recResult?.confidence_score || 0.88) * 100),
        suitability_label: 'AI Crop Recommendation'
      },
      estimated_costs: {
        base_rental: estBase,
        operator_charges: 0,
        transport_charges: 200,
        subtotal: estBase,
        tax: estTax,
        estimated_total: estBase + estTax
      },
      distance_km: matchingListing.distance_km || 5.2,
      start_date: new Date(Date.now() + 2 * 3600 * 1000).toISOString(),
      end_date: new Date(Date.now() + (2 + durationHrs) * 3600 * 1000).toISOString(),
      farming_operation: taskType || 'Fieldwork',
      duration_hours: durationHrs,
      acreage: landSize || 2.0
    };

    setReviewBookingError(null);
    setSelectedReviewMatch(matchPayload);
    setReviewModalOpen(true);
  };

  const handleOpenReviewForRecommendation = (rec) => {
    setReviewBookingError(null);
    setSelectedReviewMatch({
      ...rec,
      farming_operation: taskType || 'Land Preparation',
      duration_hours: 4.0,
      acreage: landSize || 2.0
    });
    setReviewModalOpen(true);
  };

  const handleConfirmDirectBooking = async (bookingPayload) => {
    setValidatingCart(true);
    try {
      if (!bookingPayload.quote_id) {
        throw new Error('A valid server quote is required before booking. Refresh the quote and review it again.');
      }
      const res = await apiFetch('/api/bookings/', {
        method: 'POST',
        body: JSON.stringify({
          quote_id: bookingPayload.quote_id,
          equipment: bookingPayload.equipment_id,
          start_date: bookingPayload.start_date,
          end_date: bookingPayload.end_date,
          rental_type: bookingPayload.rental_type || 'hourly',
          duration: bookingPayload.duration || 4.0,
          acreage: bookingPayload.acreage || 2.0,
          farming_operation: bookingPayload.farming_operation || 'Land Preparation',
          delivery_option: bookingPayload.delivery_option || 'Pickup',
          requires_operator: bookingPayload.requires_operator === true,
          selected_operator_profile: bookingPayload.selected_operator_profile || bookingPayload.operator_id || null,
          insurance_opt_in: bookingPayload.insurance_opt_in === true,
          micro_rental_shared: bookingPayload.micro_rental_shared === true,
          farmer_lat: bookingPayload.farmer_lat ?? farmerLocation.latitude,
          farmer_lng: bookingPayload.farmer_lng ?? farmerLocation.longitude,
          farm_address: bookingPayload.farm_address || farmerLocation.address || '',
          notes: bookingPayload.notes
        })
      });

      alert(`Slot temporarily reserved for booking #${res.id}. Pay the full amount before the hold expires to submit your request.`);
      setReviewModalOpen(false);
      setActiveSubTab('my-bookings');
      navigate('/dashboard/my-bookings');
      if (res.payment_before_approval) await handlePayWithRazorpay(res);
      loadDashboardData();
    } catch (e) {
      setReviewBookingError({ message: e.message || 'Could not book this machinery. Please try again.', next_available_start: e.data?.next_available_start || null });
    } finally {
      setValidatingCart(false);
    }
  };

  const handleGetRecommendation = async () => {
    setAiLoading(true);
    setAiRecResult(null);
    try {
      const res = await apiFetch('/api/ai/recommend/', {
        method: 'POST',
        body: JSON.stringify({
          crop_type: cropType,
          land_size: landSize,
          task_type: taskType
        })
      });
      setAiRecResult(res);
      setAiRecCount(prev => prev + 1);
      setAiRecHistory(prev => [
        { crop: cropType, task: taskType, recommendation: res.recommended_category, timestamp: new Date().toISOString() },
        ...prev
      ]);
      
      // AI Recommendation Connector Flow:
      // Auto-filter list catalog matching the recommended category!
      setCategoryFilter(res.recommended_category);
    } catch (e) {
      alert("AI recommendation failed: " + e.message);
    } finally {
      setAiLoading(false);
    }
  };


  // Chat triggers
  const openChat = async (booking) => {
    setActiveChatBooking(booking);
    try {
      const messages = await apiFetch(`/api/bookings/${booking.id}/messages/`);
      setChatMessages(messages);
    } catch (e) {
      console.error(e);
    }
  };

  const handleSendMessage = async (e) => {
    e.preventDefault();
    if (!newMessage.trim() || !activeChatBooking) return;
    try {
      const sent = await apiFetch(`/api/bookings/${activeChatBooking.id}/messages/`, {
        method: 'POST',
        body: JSON.stringify({ content: newMessage })
      });
      setChatMessages(prev => [...prev, sent]);
      setNewMessage('');
    } catch (e) {
      alert("Message failed: " + e.message);
    }
  };

  const displaySourceList = hasFarmCoordinates ? nearbyListings : listings;
  const filteredListings = displaySourceList.filter(item => {
    const term = searchTerm.toLowerCase();
    const matchesSearch = 
      item.title.toLowerCase().includes(term) || 
      item.description.toLowerCase().includes(term) ||
      (item.category || '').toLowerCase().includes(term) ||
      (item.address || '').toLowerCase().includes(term) ||
      (item.owner_name || '').toLowerCase().includes(term);
    const matchesCategory = categoryFilter ? machineryCategoryMatches(item.category, categoryFilter) : true;
    const matchesPrice = parseFloat(item.rental_price_per_hour) <= maxPriceFilter;
    const matchesAvailability = hasFarmCoordinates || availabilityFilter === 'all' || (availabilityFilter === 'available' ? item.current_availability_status === 'Available' : item.current_availability_status !== 'Available');
    return matchesSearch && matchesCategory && matchesPrice && matchesAvailability;
  });


  return (
    <div className="max-w-7xl mx-auto px-4 py-8 space-y-8 font-sans">
      
      {/* 1. Header & Navigation Subtabs */}
      <div className="flex flex-col md:flex-row items-start md:items-center justify-between gap-4 border-b border-slate-200 dark:border-slate-800 pb-4">
        <div>
          <h1 className="text-2xl sm:text-3xl font-black text-slate-800 dark:text-white flex items-center gap-2">
            Farmer Workspace 🌾
          </h1>
          <p className="text-xs sm:text-sm text-slate-500 dark:text-slate-400">
            Book machinery, configure delivery logs, run AI recommended advisor, and negotiate chats.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            onClick={() => { setActiveSubTab('listings'); setSelectedDetailListing(null); }}
            className={`px-3.5 py-2 rounded-xl text-xs font-bold border transition-all ${
              activeSubTab === 'listings' && !selectedDetailListing
                ? 'bg-emerald-600 border-emerald-600 text-white shadow-xs'
                : 'bg-white dark:bg-slate-900 border-slate-200 dark:border-slate-800 text-slate-600 dark:text-slate-350 hover:bg-slate-50'
            }`}
          >
            Explore Equipment 🚜
          </button>
          
          <button
            onClick={() => { setActiveSubTab('my-bookings'); setSelectedDetailListing(null); }}
            className={`px-3.5 py-2 rounded-xl text-xs font-bold border transition-all ${
              activeSubTab === 'my-bookings'
                ? 'bg-emerald-600 border-emerald-600 text-white shadow-xs'
                : 'bg-white dark:bg-slate-900 border-slate-200 dark:border-slate-800 text-slate-600 dark:text-slate-350 hover:bg-slate-50'
            }`}
          >
            My Bookings 📋
          </button>

          <button
            onClick={() => { setActiveSubTab('live-mission'); setSelectedDetailListing(null); }}
            className={`px-3.5 py-2 rounded-xl text-xs font-bold border transition-all ${
              activeSubTab === 'live-mission'
                ? 'bg-blue-600 border-blue-600 text-white shadow-xs'
                : 'bg-white dark:bg-slate-900 border-slate-200 dark:border-slate-800 text-slate-600 dark:text-slate-350 hover:bg-slate-50'
            }`}
          >
            Live Mission 📍
          </button>

          <button
            onClick={() => { setActiveSubTab('payments'); setSelectedDetailListing(null); }}
            className={`px-3.5 py-2 rounded-xl text-xs font-bold border transition-all ${
              activeSubTab === 'payments'
                ? 'bg-emerald-600 border-emerald-600 text-white shadow-xs'
                : 'bg-white dark:bg-slate-900 border-slate-200 dark:border-slate-800 text-slate-600 dark:text-slate-350 hover:bg-slate-50'
            }`}
          >
            Payments 💳
          </button>

          <button
            onClick={() => { setActiveSubTab('notifications'); setSelectedDetailListing(null); }}
            className={`px-3.5 py-2 rounded-xl text-xs font-bold border transition-all relative ${
              activeSubTab === 'notifications'
                ? 'bg-emerald-600 border-emerald-600 text-white shadow-xs'
                : 'bg-white dark:bg-slate-900 border-slate-200 dark:border-slate-800 text-slate-600 dark:text-slate-350 hover:bg-slate-50'
            }`}
          >
            <span>Notifications 🔔</span>
            {farmerNotifications.filter(n => !n.is_read).length > 0 && (
              <span className="ml-1 px-1.5 py-0.2 bg-amber-400 text-slate-950 rounded-full text-[9px] font-black">
                {farmerNotifications.filter(n => !n.is_read).length}
              </span>
            )}
          </button>

          <button
            onClick={() => { setActiveSubTab('profile'); setSelectedDetailListing(null); }}
            className={`px-3.5 py-2 rounded-xl text-xs font-bold border transition-all ${
              activeSubTab === 'profile'
                ? 'bg-emerald-600 border-emerald-600 text-white shadow-xs'
                : 'bg-white dark:bg-slate-900 border-slate-200 dark:border-slate-800 text-slate-600 dark:text-slate-350 hover:bg-slate-50'
            }`}
          >
            My Farm / Profile 🏡
          </button>

          <button
            onClick={() => { setActiveSubTab('govt-schemes'); setSelectedDetailListing(null); }}
            className={`px-3.5 py-2 rounded-xl text-xs font-bold border transition-all ${
              activeSubTab === 'govt-schemes'
                ? 'bg-emerald-600 border-emerald-600 text-white shadow-xs'
                : 'bg-white dark:bg-slate-900 border-slate-200 dark:border-slate-800 text-slate-600 dark:text-slate-350 hover:bg-slate-50'
            }`}
          >
            Subsidies 📜
          </button>

          <button
            onClick={() => setIsCartOpen(true)}
            className="relative flex items-center gap-1.5 px-3.5 py-2 bg-emerald-600 hover:bg-emerald-700 text-white rounded-xl font-bold shadow-md text-xs transition-all"
          >
            <ShoppingBag className="w-4 h-4" />
            <span>Cart</span>
            {cartItems.length > 0 && (
              <span className="ml-1 w-5 h-5 bg-amber-400 text-slate-900 rounded-full text-[10px] font-black flex items-center justify-center animate-bounce">
                {cartItems.length}
              </span>
            )}
          </button>
          
          <button
            onClick={() => setIsVoiceOpen(true)}
            className="flex items-center gap-1.5 px-3.5 py-2 bg-amber-500 hover:bg-amber-600 text-white rounded-xl font-bold shadow-sm text-xs"
          >
            <Mic className="w-4 h-4 animate-pulse" />
            Voice Book
          </button>
        </div>
      </div>
      
      {/* Farmer Dashboard Stats Ribbon (Actual Transactions & Availability) */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-4 animate-fade-in">
        <button 
          onClick={() => { setActiveSubTab('my-bookings'); setBookingStatusFilter('All'); setSelectedDetailListing(null); }}
          className="bg-white dark:bg-slate-900 p-4 rounded-2xl border border-slate-200 dark:border-slate-800/80 shadow-sm flex items-center gap-3 text-left w-full cursor-pointer hover:shadow-md transition-all hover:scale-[1.02] active:scale-[0.98]"
        >
          <div className="w-10 h-10 rounded-xl bg-emerald-500/10 flex items-center justify-center text-emerald-600 dark:text-emerald-400">
            <ShoppingBag className="w-5 h-5" />
          </div>
          <div>
            <span className="block text-[10px] text-slate-400 uppercase tracking-wider font-extrabold">Total Bookings</span>
            <strong className="text-base sm:text-lg text-slate-800 dark:text-white">
              {analyticsData?.total_bookings ?? bookings.length} Bookings
            </strong>
          </div>
        </button>

        <button 
          onClick={() => { setActiveSubTab('my-bookings'); setBookingStatusFilter('In Progress'); setSelectedDetailListing(null); }}
          className="bg-white dark:bg-slate-900 p-4 rounded-2xl border border-slate-200 dark:border-slate-800/80 shadow-sm flex items-center gap-3 text-left w-full cursor-pointer hover:shadow-md transition-all hover:scale-[1.02] active:scale-[0.98]"
        >
          <div className="w-10 h-10 rounded-xl bg-blue-500/10 flex items-center justify-center text-blue-600 dark:text-blue-400">
            <Calendar className="w-5 h-5" />
          </div>
          <div>
            <span className="block text-[10px] text-slate-400 uppercase tracking-wider font-extrabold">Active Rentals</span>
            <strong className="text-base sm:text-lg text-slate-800 dark:text-white">
              {analyticsData?.active_rentals ?? bookings.filter(b => b.status === 'In Progress').length} Active
            </strong>
          </div>
        </button>

        <button 
          onClick={() => { setActiveSubTab('payments'); setSelectedDetailListing(null); }}
          className="bg-white dark:bg-slate-900 p-4 rounded-2xl border border-slate-200 dark:border-slate-800/80 shadow-sm flex items-center justify-between gap-3 text-left w-full cursor-pointer hover:shadow-md transition-all hover:scale-[1.02] active:scale-[0.98]"
        >
          <div className="flex items-center gap-3">
            <div className="w-10 h-10 rounded-xl bg-purple-500/10 flex items-center justify-center text-purple-600 dark:text-purple-400">
              <span className="text-base">💳</span>
            </div>
            <div>
              <span className="block text-[10px] text-slate-400 uppercase tracking-wider font-extrabold">Rental Spending</span>
              <strong className="text-base sm:text-lg text-slate-800 dark:text-white">
                ₹{analyticsData?.total_spent ?? paymentsList.filter(p => ['Captured', 'Refund Pending', 'Refunded'].includes(p.status)).reduce((acc, p) => acc + Math.max(0, Number(p.amount || 0) - (p.status === 'Refunded' ? Number(p.refund_amount || 0) : 0)), 0)}
              </strong>
            </div>
          </div>
          <span className="text-[9px] px-2 py-1 bg-slate-100 hover:bg-slate-200 dark:bg-slate-800 dark:hover:bg-slate-700 rounded text-slate-600 dark:text-slate-300 font-bold">
            Receipts
          </span>
        </button>

        <button 
          onClick={() => { setActiveSubTab('listings'); setSelectedDetailListing(null); }}
          className="bg-white dark:bg-slate-900 p-4 rounded-2xl border border-slate-200 dark:border-slate-800/80 shadow-sm flex items-center justify-between gap-3 text-left w-full cursor-pointer hover:shadow-md transition-all hover:scale-[1.02] active:scale-[0.98]"
        >
          <div className="flex items-center gap-3">
            <div className="w-10 h-10 rounded-xl bg-amber-500/10 flex items-center justify-center text-amber-600 dark:text-amber-400">
              <Tractor className="w-5 h-5" />
            </div>
            <div>
              <span className="block text-[10px] text-slate-400 uppercase tracking-wider font-extrabold">Nearby Available</span>
              <strong className="text-base sm:text-lg text-slate-800 dark:text-white">
                {analyticsData?.nearby_available_equipment ?? listings.filter(l => l.is_available).length} Machines
              </strong>
            </div>
          </div>
          <span className="text-[9px] px-2 py-1 bg-slate-100 hover:bg-slate-200 dark:bg-slate-800 dark:hover:bg-slate-700 rounded text-slate-600 dark:text-slate-300 font-bold">
            Live Map
          </span>
        </button>
      </div>

      {/* 2. Farmer Views switcher */}
      {activeSubTab === 'listings' && !selectedDetailListing && (
        <div className="space-y-8 animate-fade-in">
          
          {/* AI Suitability advisor & Map split */}
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-8">
            
            {/* Advisor & Weather widgets */}
            <div className="lg:col-span-4 space-y-6">
              
              {/* Advisor widget */}
              <div className="glass p-6 rounded-2xl border border-slate-200 dark:border-slate-850 shadow-sm flex flex-col justify-between space-y-4">
                <div>
                  <h3 className="text-sm font-extrabold text-slate-800 dark:text-slate-100 flex items-center gap-2">
                    <Bot className="w-5 h-5 text-emerald-600" />
                    AI Suitability Advisor
                  </h3>
                  <p className="text-[10px] text-slate-450 mt-1">Request custom KNN suggestion based on crop and tasks. Output sets catalog filters!</p>

                  <div className="space-y-3.5 mt-4 text-xs">
                    <div>
                      <label className="block font-bold text-slate-450 mb-1">Crop Type</label>
                      <select
                        value={cropType}
                        onChange={(e) => setCropType(e.target.value)}
                        className="w-full p-2.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-800 dark:text-slate-100 focus:outline-none"
                      >
                        <option>Paddy</option>
                        <option>Wheat</option>
                        <option>Cotton</option>
                        <option>Sugarcane</option>
                        <option>Maize</option>
                        <option>Vegetables</option>
                      </select>
                    </div>

                    <div className="grid grid-cols-2 gap-3">
                      <div>
                        <label className="block font-bold text-slate-450 mb-1">Land Size (Acres)</label>
                        <input
                          type="number"
                          step="0.5"
                          value={landSize}
                          onChange={(e) => setLandSize(parseFloat(e.target.value))}
                          className="w-full p-2.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-800 dark:text-slate-100 focus:outline-none"
                        />
                      </div>
                      <div>
                        <label className="block font-bold text-slate-450 mb-1">Task Type</label>
                        <select
                          value={taskType}
                          onChange={(e) => setTaskType(e.target.value)}
                          className="w-full p-2.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-800 dark:text-slate-100 focus:outline-none"
                        >
                          <option>Harvesting</option>
                          <option>Tilling</option>
                          <option>Sowing</option>
                          <option>Spraying</option>
                        </select>
                      </div>
                    </div>
                  </div>
                </div>

                <div className="grid grid-cols-2 gap-2 mt-2">
                  <button
                    onClick={handleGetRecommendation}
                    disabled={aiLoading}
                    className="w-full py-2.5 bg-slate-100 hover:bg-slate-200 dark:bg-slate-800 dark:hover:bg-slate-700 text-slate-700 dark:text-slate-200 rounded-xl font-bold transition-all text-xs flex items-center justify-center gap-1.5 disabled:opacity-50"
                  >
                    {aiLoading && <RefreshCw className="w-3.5 h-3.5 animate-spin" />}
                    <span>KNN Advisor</span>
                  </button>

                  <button
                    onClick={handleRunAIMatching}
                    disabled={aiMatchLoading}
                    className="w-full py-2.5 bg-emerald-600 hover:bg-emerald-700 text-white rounded-xl font-bold shadow-sm transition-all text-xs flex items-center justify-center gap-1.5 disabled:opacity-50"
                  >
                    {aiMatchLoading ? <RefreshCw className="w-3.5 h-3.5 animate-spin" /> : <Sparkles className="w-3.5 h-3.5 text-amber-300" />}
                    <span>AI Match Engine</span>
                  </button>
                </div>

                                {aiMatchResults && aiMatchResults.recommendations && (
                  <div className="p-3.5 rounded-xl border border-emerald-200 dark:border-emerald-900 bg-white dark:bg-slate-900 space-y-2.5 text-xs animate-fade-in">
                    <div className="flex justify-between items-center">
                      <span className="font-extrabold text-emerald-700 dark:text-emerald-400 flex items-center gap-1">
                        <Sparkles className="w-3.5 h-3.5 text-amber-500" />
                        AI Ranked Pairs ({aiMatchResults.recommendations.length})
                      </span>
                    </div>
                    <div className="space-y-2 max-h-48 overflow-y-auto pr-1">
                      {aiMatchResults.recommendations.slice(0, 3).map((rec, rIdx) => (
                        <div key={rIdx} className="p-2.5 rounded-lg border border-slate-100 dark:border-slate-800 bg-slate-50 dark:bg-slate-850 flex items-center justify-between gap-2">
                          <div>
                            <div className="font-bold text-slate-800 dark:text-white">{rec.equipment.title}</div>
                            <div className="text-[10px] text-slate-500">
                              Match: <strong className="text-emerald-600">{rec.match_metrics.overall_score}%</strong> | {rec.distance_km} km
                            </div>
                          </div>
                          <button
                            onClick={() => handleOpenReviewForRecommendation(rec)}
                            className="px-2.5 py-1.5 bg-emerald-600 text-white font-bold rounded-lg text-[10px] hover:bg-emerald-700 transition-all"
                          >
                            Review & Book
                          </button>
                        </div>
                      ))}
                    </div>
                  </div>
                )}

                {aiRecResult && (
                  <div className="p-4 rounded-xl border border-emerald-100 bg-emerald-50/50 dark:bg-slate-850/40 dark:border-slate-800 text-xs animate-fade-in text-slate-800 dark:text-slate-200 space-y-2">
                    <div className="flex justify-between items-center">
                      <span className="font-extrabold uppercase tracking-wider text-emerald-700 dark:text-emerald-400 flex items-center gap-1">
                        <Sparkles className="w-3.5 h-3.5 text-amber-500" /> AI Recommended
                      </span>
                      <span className="px-2 py-0.5 rounded bg-emerald-100 dark:bg-emerald-950/40 text-emerald-700 dark:text-emerald-400 font-bold">
                        {Math.round(aiRecResult.confidence_score * 100)}% Conf
                      </span>
                    </div>
                    <p className="text-[11px] text-slate-500 dark:text-slate-400">Suitable machinery identified for your {cropType} crop and {landSize} acres.</p>
                    <div className="space-y-1 bg-white/60 dark:bg-slate-900/60 p-2.5 rounded-lg border border-emerald-100/60 dark:border-slate-800">
                      <div>Category: <strong className="text-emerald-700 dark:text-emerald-400">{aiRecResult.recommended_category}</strong></div>
                      <div>Estimated duration: <strong>{aiRecResult.estimated_hours} Hours ({Math.ceil(aiRecResult.estimated_hours / 8)} Days)</strong></div>
                      <div>Est. Rental Cost: <strong>₹{aiRecResult.estimated_rental_cost}</strong></div>
                    </div>
                    {/* Direct Quick Review & Book from Advisor */}
                    <button
                      onClick={() => handleReviewFromAdvisor(aiRecResult)}
                      className="w-full py-2 bg-emerald-600 hover:bg-emerald-700 text-white rounded-lg font-bold text-xs shadow-sm transition-all flex items-center justify-center gap-1.5 mt-2"
                    >
                      <Sparkles className="w-3.5 h-3.5 text-amber-300" />
                      <span>Review & Book {aiRecResult.recommended_category}</span>
                    </button>
                  </div>
                )}
              </div>

              {/* Weather Advisory widget */}
              {weatherData && (
                <div className="glass p-5 rounded-2xl border border-slate-200 dark:border-slate-850 shadow-sm space-y-4">
                  <h4 className="text-xs font-black uppercase text-emerald-650 dark:text-emerald-450 tracking-wider flex items-center gap-1">
                    🌤️ Weather-Aware Sowing Advisor
                  </h4>
                  <div className="flex justify-between items-center text-xs">
                    <span>Location: <strong>{weatherData.location}</strong></span>
                    <span className="text-[10px] text-slate-400 font-extrabold bg-slate-100 dark:bg-slate-800 px-2 py-0.5 rounded">Live Advisory</span>
                  </div>

                  {/* 5-Day grid */}
                  <div className="grid grid-cols-5 gap-1 text-[9px] text-center font-bold">
                    {weatherData.forecast?.map((day, idx) => (
                      <div key={idx} className="p-1 bg-slate-50 dark:bg-slate-950/40 rounded border border-slate-100 dark:border-slate-800/80">
                        <span className="block text-slate-400">{day.day}</span>
                        <strong className="block my-0.5 text-slate-705 dark:text-slate-100">{day.temp}°C</strong>
                        <span className="block text-slate-450 truncate">{day.condition}</span>
                        <span className="block text-blue-500 text-[8px]">{day.rain_chance}% Rain</span>
                      </div>
                    ))}
                  </div>

                  {weatherData.rainfall_warning && (
                    <div className="p-2.5 rounded-lg bg-amber-50 dark:bg-amber-950/20 border border-amber-100 dark:border-amber-900/60 text-[10px] text-amber-800 dark:text-amber-400 leading-tight">
                      <strong>Rainfall Warning:</strong> {weatherData.rainfall_warning}
                    </div>
                  )}

                  {weatherData.recommended_booking_dates && (
                    <div className="text-[10px] text-slate-500">
                      Recommended booking dates: <strong className="text-emerald-600">{weatherData.recommended_booking_dates.join(", ")}</strong>
                    </div>
                  )}
                  {weatherData.crop_cycle_recommendation && (
                    <div className="text-[10px] text-slate-550 border-t border-slate-100 dark:border-slate-800/60 pt-2 font-medium">
                      Crop Cycle: <span className="italic">{weatherData.crop_cycle_recommendation}</span>
                    </div>
                  )}
                </div>
              )}

            </div>

            {/* Live Interactive Agricultural Map & Controls */}
            <div className="lg:col-span-8 flex flex-col h-[460px] min-h-[420px] bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 shadow-sm overflow-hidden">
              {/* Map Bar: GPS Status, Radius Selector & Location Coordinate */}
              <div className="p-3 bg-slate-50 dark:bg-slate-950/80 border-b border-slate-200 dark:border-slate-800 flex flex-wrap items-center justify-between gap-2.5 text-xs">
                <div className="flex items-center gap-2">
                  <button
                    onClick={requestBrowserGps}
                    disabled={gpsLoading}
                    className="px-2.5 py-1.5 bg-blue-600 hover:bg-blue-700 disabled:bg-blue-400 text-white rounded-lg font-bold flex items-center gap-1.5 shadow-xs transition-all"
                    title="Detect current GPS location"
                  >
                    <MapPin className={`w-3.5 h-3.5 ${gpsLoading ? 'animate-bounce' : ''}`} />
                    <span>{gpsLoading ? 'Detecting GPS...' : 'My GPS Location'}</span>
                  </button>

                  <div className="text-[11px] text-slate-500 font-medium hidden sm:flex items-center gap-1">
                    <span>Farm Point:</span>
                    <strong className="text-slate-800 dark:text-slate-200 font-mono">
                      {hasFarmCoordinates ? `${farmerLatitude.toFixed(4)}, ${farmerLongitude.toFixed(4)}` : 'Not set'}
                    </strong>
                  </div>
                </div>

                {/* Radius Buttons */}
                <div className="flex items-center gap-1.5">
                  <span className="text-[11px] font-bold text-slate-400 uppercase hidden md:inline">Radius:</span>
                  {[5, 10, 25, 50].map((r) => (
                    <button
                      key={r}
                      onClick={() => setSearchRadiusKm(r)}
                      className={`px-2.5 py-1 rounded-lg text-xs font-black transition-all ${
                        searchRadiusKm === r
                          ? 'bg-emerald-600 text-white shadow-xs'
                          : 'bg-white dark:bg-slate-800 text-slate-600 dark:text-slate-350 border border-slate-200 dark:border-slate-700 hover:bg-slate-100'
                      }`}
                    >
                      {r} km
                    </button>
                  ))}
                </div>
              </div>

              {/* GPS warning / Info pill */}
              {gpsError && (
                <div className="px-3 py-1.5 bg-amber-50 dark:bg-amber-950/30 text-amber-800 dark:text-amber-300 text-[11px] border-b border-amber-100 dark:border-amber-900 flex items-center justify-between">
                  <span>{gpsError}</span>
                  <button onClick={() => setGpsError(null)} className="font-bold underline text-[10px]">Dismiss</button>
                </div>
              )}

              <p className="px-3 py-1 text-[10px] text-slate-500">Selecting a point requests an approximate address from OpenStreetMap Nominatim. You can edit it before booking.</p>
              {geocodeLoading && <p role="status" className="px-3 text-xs text-slate-500">Looking up address…</p>}
              {geocodeError && <p role="alert" className="px-3 text-xs text-amber-700">{geocodeError}</p>}
              {/* Leaflet Live Map */}
              <div className="flex-1 relative">
                <MapComponent
                  listings={hasFarmCoordinates ? nearbyListings : listings}
                  userLocation={farmerLocation}
                  radiusKm={searchRadiusKm}
                  onLocationChange={selectFarmPoint}
                  onMarkerSelect={(item) => setDrawerEquipment(item)}
                  onBookClick={(item) => setDrawerEquipment(item)}
                />
              </div>
            </div>
          </div>

          {/* Catalog listings filter bar */}
          <div className="space-y-4">
            <div className="glass p-4 rounded-2xl border border-slate-200 dark:border-slate-800 flex flex-wrap gap-3 items-center justify-between">
              <div className="flex-1 min-w-[220px] relative">
                <Search className="w-4 h-4 text-slate-400 absolute left-3.5 top-3.5" />
                <input
                  type="text"
                  value={searchTerm}
                  onChange={(e) => setSearchTerm(e.target.value)}
                  placeholder={t('searchPlaceholder')}
                  className="w-full pl-10 pr-4 py-2 text-xs sm:text-sm rounded-xl bg-slate-100 dark:bg-slate-800 focus:outline-none focus:ring-1 focus:ring-emerald-500 text-slate-800 dark:text-slate-100"
                />
              </div>

              <label className="text-xs font-bold text-slate-600">Booking date <input aria-label="Booking date" type="date" value={startDate} onChange={e => setStartDate(e.target.value)} className="ml-1 p-2 rounded-lg border" /></label>
              <label className="text-xs font-bold text-slate-600">Start time <input aria-label="Search start time" type="time" step="3600" value={bookingTime} onChange={e => setBookingTime(e.target.value)} className="ml-1 p-2 rounded-lg border" /></label>
              <label className="text-xs font-bold text-slate-600">Hours <input aria-label="Booking duration in hours" type="number" min="1" max="2160" value={usageHours} onChange={e => setUsageHours(e.target.value)} className="ml-1 p-2 rounded-lg border w-20" /></label>
              <a href="/images/demo/CREDITS.txt" target="_blank" rel="noreferrer" className="text-xs underline text-slate-500">Illustrative photo credits</a>
              <span className="text-xs text-slate-500">{hasSchedule && hasFarmCoordinates ? 'Availability for selected period' : 'Current availability · choose a location and schedule for period availability'}</span>
              {/* Availability Filter */}
              <select
                value={availabilityFilter}
                onChange={(e) => setAvailabilityFilter(e.target.value)}
                className="px-3 py-2 rounded-xl text-xs font-bold bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200"
              >
                <option value="all">Availability: All</option>
                <option value="available">Only Available</option>
                <option value="busy">Reserved / Busy</option>
              </select>

              {/* Sort By Filter */}
              <select
                value={sortByFilter}
                onChange={(e) => setSortByFilter(e.target.value)}
                className="px-3 py-2 rounded-xl text-xs font-bold bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200"
              >
                <option value="distance">Sort: Nearest Distance</option>
                <option value="price_low">Sort: Price Low to High</option>
                <option value="price_high">Sort: Price High to Low</option>
                <option value="rating">Sort: Top Rated</option>
              </select>

              <div className="flex flex-wrap gap-1.5 w-full pt-1">
                {['', ...MACHINERY_CATEGORIES].map(cat => (
                  <button
                    key={cat}
                    onClick={() => setCategoryFilter(cat)}
                    className={`px-3 py-1.5 rounded-lg text-xs font-bold border transition-all ${
                      categoryFilter === cat
                        ? 'bg-emerald-600 border-emerald-600 text-white shadow-xs'
                        : 'bg-white dark:bg-slate-850 border-slate-250 dark:border-slate-700 text-slate-600 dark:text-slate-350 hover:bg-slate-50'
                    }`}
                  >
                    {cat || t('all')}
                  </button>
                ))}
              </div>
            </div>

            {/* listings catalog grid */}
            <div className="grid grid-cols-1 md:grid-cols-3 gap-6">
              {(loading || (hasFarmCoordinates && nearbyLoading)) ? (
                // Listings Skeleton loader
                [1, 2, 3].map(i => (
                  <div key={i} className="bg-white dark:bg-slate-900 border border-slate-100 dark:border-slate-850 rounded-2xl overflow-hidden p-5 shadow-sm space-y-4 animate-pulse">
                    <div className="h-[110px] bg-slate-100 dark:bg-slate-800 rounded-lg"></div>
                    <div className="h-4 bg-slate-250 dark:bg-slate-800 rounded w-2/3"></div>
                    <div className="h-3 bg-slate-250 dark:bg-slate-800 rounded w-full"></div>
                    <div className="h-3 bg-slate-250 dark:bg-slate-800 rounded w-5/6"></div>
                  </div>
                ))
              ) : (
                filteredListings.map(item => (
                <div 
                  key={item.id} 
                  className="bg-white dark:bg-slate-900 border border-slate-100 dark:border-slate-850 rounded-2xl overflow-hidden shadow-sm hover:shadow-lg transition-all flex flex-col justify-between cursor-pointer group"
                  onClick={() => setSelectedDetailListing(item)}
                >
                  <div>
                    <div className="relative flex justify-center items-center h-[110px] bg-slate-50 dark:bg-slate-950/40 p-2 border-b border-slate-100 dark:border-slate-800">
                      <img 
                        src={item.image_url || item.image || getFallbackImage(item.category)}
                        alt={item.title} 
                        onError={(e) => handleImageError(e, item.category)}
                        style={{ width: '120px', height: '90px', objectFit: 'cover' }}
                        className="rounded-lg shadow-sm group-hover:scale-105 transition-all duration-300"
                      />
                      {item.is_verified && (
                        <span className="absolute top-3 right-3 bg-emerald-600 text-white px-2 py-0.5 rounded text-[10px] font-black uppercase tracking-wider shadow-md">
                          Verified
                        </span>
                      )}
                      
                      {/* Availability status overlay */}
                      <span className={`absolute bottom-3 left-3 px-2 py-0.5 rounded text-[9px] font-extrabold uppercase shadow-sm ${
                        (hasSchedule && item.availability_status ? item.availability_status : item.current_availability_status) === 'Available'
                          ? 'bg-emerald-100 text-emerald-800 dark:bg-emerald-950/80 dark:text-emerald-400'
                          : 'bg-amber-100 text-amber-800 dark:bg-amber-950/80 dark:text-amber-450'
                      }`}>
                        {displayAvailability(hasSchedule && item.availability_status ? item.availability_status : item.current_availability_status)}
                      </span>
                    </div>

                    <div className="p-5 space-y-2">
                      <div className="flex justify-between items-start">
                        <span className="text-[10px] font-extrabold uppercase tracking-wider text-slate-400">{item.category}</span>

                      </div>
                      <h3 className="font-bold text-sm sm:text-base text-slate-800 dark:text-slate-100 leading-tight">{item.title}</h3>
                      <p className="text-xs text-slate-400 line-clamp-2">{item.description}</p>
                      
                      <div className="flex items-center justify-between text-[11px] text-slate-400 pt-1">
                        <div className="flex items-center gap-1">
                          <MapPin className="w-3.5 h-3.5 text-slate-350" />
                          <span>{item.address}</span>
                        </div>
                        <span className="text-[10px] text-slate-450 font-medium flex items-center gap-1.5">
                          Owner: <strong>{item.owner_name}</strong>
                          <span className="text-amber-500 font-extrabold flex items-center">★ 4.8</span>
                          <span className="text-[8px] bg-blue-50 dark:bg-slate-800 text-blue-600 dark:text-blue-400 px-1 py-0.2 rounded font-black">KYC</span>
                        </span>
                      </div>
                    </div>
                  </div>

                  <div className="px-5 pb-5 pt-3 border-t border-slate-50 dark:border-slate-850 flex items-center justify-between">
                    <div>
                      <span className="block text-[9px] text-slate-450 leading-none">Hourly Rate</span>
                      <span className="text-base sm:text-lg font-black text-emerald-600 dark:text-emerald-400">
                        ₹{item.rental_price_per_hour}
                        <span className="text-xs font-semibold text-slate-400">/hour</span>
                      </span>
                    </div>
                    
                    <div className="flex gap-1.5">
                      <button
                        onClick={(e) => {
                          e.stopPropagation();
                          setDrawerEquipment(item);
                        }}
                        className="px-2.5 py-2 border border-slate-200 dark:border-slate-800 hover:bg-slate-50 dark:hover:bg-slate-800 text-slate-600 dark:text-slate-300 rounded-xl text-xs font-bold transition-all"
                      >
                        Details & Rates
                      </button>
                      <button
                        onClick={(e) => {
                          e.stopPropagation();
                          setDrawerEquipment(item);
                        }}
                        className={`px-3 py-2 rounded-xl text-xs font-bold transition-all shadow-sm flex items-center gap-1 ${
                          item.is_available !== false
                            ? 'bg-emerald-600 dark:bg-emerald-500 hover:bg-emerald-700 text-white hover:scale-105'
                            : 'bg-amber-100 dark:bg-amber-950 text-amber-800 dark:text-amber-300'
                        }`}
                      >
                        <ShoppingBag className="w-3.5 h-3.5" />
                        <span>Book Machine</span>
                      </button>
                    </div>
                  </div>
                </div>
              )))}

              {!loading && filteredListings.length === 0 && (
                <div className="col-span-full py-12 text-center text-slate-400">
                  No listings found matching the filters.
                </div>
              )}
            </div>
          </div>
        </div>
      )}

      {/* 3. Equipment Details Page View */}
      {selectedDetailListing && (
        <div className="space-y-6 animate-fade-in">
          
          {/* Back Button */}
          <button
            onClick={() => setSelectedDetailListing(null)}
            className="text-xs font-bold text-slate-450 hover:text-emerald-600 flex items-center gap-1.5 transition-colors"
          >
            ← Back to Machinery Directory
          </button>

          <div className="grid grid-cols-1 lg:grid-cols-12 gap-8">
            
            {/* Left Side: Images & Descriptions */}
            <div className="lg:col-span-8 bg-white dark:bg-slate-900 border border-slate-100 dark:border-slate-800 rounded-2xl overflow-hidden shadow-sm p-6 space-y-6">
              
              <div className="relative h-64 sm:h-96 rounded-xl overflow-hidden bg-slate-100 dark:bg-slate-800">
                <img 
                  src={selectedDetailListing.image_url || selectedDetailListing.image || getFallbackImage(selectedDetailListing.category)}
                  alt={selectedDetailListing.title} 
                  onError={(e) => handleImageError(e, selectedDetailListing.category)}
                  className="w-full h-full object-cover" 
                />
                {selectedDetailListing.is_verified && (
                  <span className="absolute top-4 right-4 bg-emerald-600 text-white px-3 py-1 rounded-lg text-xs font-black uppercase tracking-widest shadow-md">
                    Verified
                  </span>
                )}
              </div>

              <div className="space-y-3">
                <span className="text-[10px] font-black uppercase tracking-widest text-emerald-600 bg-emerald-50 dark:bg-emerald-950/20 px-2.5 py-1 rounded border border-emerald-100 dark:border-slate-800">{selectedDetailListing.category}</span>
                <h2 className="text-xl sm:text-2xl font-black text-slate-800 dark:text-white leading-tight">{selectedDetailListing.title}</h2>
                
                <div className="flex flex-wrap items-center gap-4 text-xs text-slate-400 border-b border-slate-100 dark:border-slate-800/80 pb-4">
                  <div className="flex items-center gap-1.5">
                    <MapPin className="w-4 h-4 text-emerald-600" />
                    <span>{selectedDetailListing.address}</span>
                  </div>
                  <div>•</div>
                  <div>Listed on: {new Date(selectedDetailListing.created_at).toLocaleDateString()}</div>
                </div>
              </div>

              <div className="space-y-2.5 text-xs sm:text-sm">
                <h3 className="font-extrabold text-slate-850 dark:text-slate-100 text-sm">Description</h3>
                <p className="text-slate-500 leading-relaxed">{selectedDetailListing.description}</p>
              </div>

              {/* Reviews Section */}
              <div className="space-y-4 border-t border-slate-100 dark:border-slate-800/80 pt-6">
                <h3 className="font-extrabold text-slate-850 dark:text-slate-100 text-sm">Customer Reviews ({selectedDetailListing.reviews?.length || 0})</h3>
                <div className="space-y-3.5">
                  {selectedDetailListing.reviews?.map((r, idx) => (
                    <div key={idx} className="p-4 bg-slate-50 dark:bg-slate-950/30 rounded-xl border border-slate-100 dark:border-slate-800/80 space-y-1.5 text-xs">
                      <div className="flex justify-between items-center">
                        <strong className="text-slate-700 dark:text-slate-350">{r.author_name}</strong>
                        <div className="flex gap-0.5 text-amber-500">
                          {[...Array(r.rating)].map((_, i) => <Star key={i} className="w-3 h-3 fill-amber-500" />)}
                        </div>
                      </div>
                      <p className="text-slate-450 italic leading-relaxed">"{r.comment}"</p>
                    </div>
                  ))}

                  {(!selectedDetailListing.reviews || selectedDetailListing.reviews.length === 0) && (
                    <p className="text-xs text-slate-400 italic">No reviews submitted yet for this machinery.</p>
                  )}
                </div>
              </div>

              {/* Nearby Alternatives Section */}
              <div className="space-y-4 border-t border-slate-100 dark:border-slate-800/80 pt-6">
                <h3 className="font-extrabold text-slate-850 dark:text-slate-100 text-sm">Nearby Alternative Machinery</h3>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                  {listings
                    .filter(l => l.category === selectedDetailListing.category && l.id !== selectedDetailListing.id && l.is_available)
                    .slice(0, 2)
                    .map(alt => (
                      <div 
                        key={alt.id} 
                        onClick={() => setSelectedDetailListing(alt)}
                        className="p-3 bg-slate-50 dark:bg-slate-950/20 border border-slate-150 dark:border-slate-800/80 rounded-xl cursor-pointer hover:shadow transition-all flex gap-3 text-xs"
                      >
                        <div className="w-[80px] h-[60px] rounded overflow-hidden bg-slate-100 dark:bg-slate-850 flex-shrink-0">
                          <img src={alt.image_url || alt.image || getFallbackImage(alt.category)} onError={(e) => handleImageError(e, alt.category)} alt={alt.title} className="w-full h-full object-cover" />
                        </div>
                        <div className="space-y-0.5 flex-1 min-w-0">
                          <h4 className="font-bold text-slate-800 dark:text-slate-200 truncate">{alt.title}</h4>
                          <p className="text-emerald-600 dark:text-emerald-450 font-extrabold">₹{alt.rental_price_per_hour}/day</p>
                          <p className="text-[10px] text-slate-400 truncate">{alt.address}</p>
                        </div>
                      </div>
                  ))}
                  {listings.filter(l => l.category === selectedDetailListing.category && l.id !== selectedDetailListing.id && l.is_available).length === 0 && (
                    <p className="text-xs text-slate-400 italic">No alternative available listings nearby currently.</p>
                  )}
                </div>
              </div>

            </div>

            {/* Right Side: Owner details, availability calendar & Booking button */}
            <div className="lg:col-span-4 space-y-6">
              
              {/* Action Box */}
              <div className="bg-white dark:bg-slate-900 border border-slate-100 dark:border-slate-800 rounded-2xl p-6 shadow-sm space-y-5">
                <div>
                  <span className="text-xs text-slate-400 block mb-0.5">Rental Cost</span>
                  <span className="text-2xl font-black text-emerald-600 dark:text-emerald-400">
                    ₹{selectedDetailListing.rental_price_per_hour}
                    <span className="text-sm font-semibold text-slate-400"> /hour</span>
                  </span>
                  <p className="text-[10px] text-slate-400">Final rental total is confirmed by the server quote.</p>
                </div>

                <div className="border-t border-b border-slate-100 dark:border-slate-800/80 py-3.5 space-y-2 text-xs text-slate-500">
                  <div className="flex justify-between">
                    <span>{hasSchedule ? "Selected period:" : "Current status:"}</span>
                    <strong className={(selectedAvailability?.status || selectedDetailListing.current_availability_status) === "Available" ? "text-emerald-600" : "text-amber-500"}>
                      {displayAvailability(selectedAvailability?.status || selectedDetailListing.current_availability_status)}
                    </strong>
                  </div>
                  <div className="flex justify-between">
                    <span>Listed by Owner:</span>
                    <strong className="text-slate-700 dark:text-slate-300">{selectedDetailListing.owner_name}</strong>
                  </div>
                </div>

                <button
                  onClick={() => setBookingListing(selectedDetailListing)}
                  className={`w-full py-3 bg-emerald-600 dark:bg-emerald-500 hover:bg-emerald-700 text-white rounded-xl font-bold shadow-md text-xs transition-all hover:scale-[1.02] ${
                    !selectedDetailListing.is_available ? 'opacity-50 cursor-not-allowed' : ''
                  }`}
                >
                  {selectedDetailListing.is_available ? 'Book This Equipment' : 'Currently Booked'}
                </button>
              </div>

              {/* Visual Availability Calendar */}
              <div className="bg-white dark:bg-slate-900 border border-slate-100 dark:border-slate-800 rounded-2xl p-6 shadow-sm space-y-4">
                <h3 className="text-xs font-black uppercase text-slate-400 tracking-wider flex items-center gap-1.5">
                  <CalendarDays className="w-4 h-4 text-emerald-600" />
                  Availability Calendar (Hourly Starts)
                </h3>
                
                <label className="text-xs font-bold">Choose date <input type="date" value={startDate} onChange={e => setStartDate(e.target.value)} className="ml-2 p-2 border rounded-lg" /></label>
                {!startDate && <p className="text-xs text-slate-500">Choose a date to view hourly start slots for the selected duration.</p>}
                {calendarError && <p role="alert" className="text-xs text-red-600">{calendarError}</p>}
                {startDate && !calendar && !calendarError && <p className="text-xs">Loading availability…</p>}
                {calendar && <>
                  <p className="text-xs text-slate-500">{usageHours} hour booking · {calendar.transport_buffer_minutes} minute turnaround. Availability is rechecked when booking.</p>
                  <div className="grid grid-cols-3 gap-2 text-[10px] font-bold max-h-64 overflow-y-auto">
                    {calendar.slots.map(slot => <button type="button" key={slot.start} disabled={!slot.available} onClick={() => setBookingTime(new Date(slot.start).toLocaleTimeString('en-GB', {hour:'2-digit', minute:'2-digit'}))} className={`p-2 rounded-lg border ${slot.available ? 'bg-emerald-50 text-emerald-700' : 'bg-red-50 text-red-700 opacity-60'}`}>
                      {new Date(slot.start).toLocaleTimeString([], {hour:'2-digit', minute:'2-digit'})} · {slot.status}
                    </button>)}
                  </div>
                  {selectedAvailability?.next_available_start ? <p className="text-xs">Next available for selected time: {new Date(selectedAvailability.next_available_start).toLocaleString()}</p> : selectedAvailability && !selectedAvailability.available ? <p className="text-xs text-amber-700">No reliable next time until return or maintenance is resolved.</p> : null}
                </>}

              </div>

              {/* Machine Health Passport & IoT Predictive Maintenance */}
              <div className="bg-white dark:bg-slate-900 border border-slate-100 dark:border-slate-800 rounded-2xl p-6 shadow-sm space-y-4 text-xs">
                <h3 className="text-xs font-black uppercase text-slate-400 tracking-wider flex items-center gap-1.5 border-b border-slate-100 dark:border-slate-800 pb-2">
                  🛡️ Machine Health Passport
                </h3>
                
                <div className="space-y-2 text-slate-605 dark:text-slate-400">
                  <div className="flex justify-between">
                    <span>Fuel Efficiency:</span>
                    <strong className="text-slate-805 dark:text-slate-200">{selectedDetailListing.fuel_efficiency || '4.5 Litres/Hour'}</strong>
                  </div>
                  <div className="flex justify-between">
                    <span>Purchase Details:</span>
                    <strong className="text-slate-805 dark:text-slate-200">2024 (Warranty Active)</strong>
                  </div>
                  <div className="flex flex-col gap-1 border-t border-slate-100 dark:border-slate-800 pt-2">
                    <span className="font-bold">Service Log:</span>
                    <ul className="list-disc list-inside text-[10px] text-slate-450 space-y-0.5">
                      <li>Engine Oil Checked & Replaced (12 hours ago)</li>
                      <li>Belt tension calibrated (1 week ago)</li>
                      <li>Hydraulics top-up (June 10, 2026)</li>
                    </ul>
                  </div>
                </div>

                {/* IoT Live Sensor Simulation */}
                <div className="border-t border-slate-100 dark:border-slate-800 pt-3 space-y-2">
                  <h4 className="text-[10px] font-black uppercase text-emerald-650 tracking-wider flex items-center gap-1">
                    📟 IoT Real-Time Telemetry
                  </h4>
                  <div className="grid grid-cols-3 gap-2 text-center text-[9px] font-bold">
                    <div className="p-1.5 bg-slate-50 dark:bg-slate-950 rounded border border-slate-150 dark:border-slate-800">
                      <span className="block text-slate-400">Core Temp</span>
                      <strong className="text-slate-705 dark:text-slate-200">{selectedDetailListing.sensor_temperature || '78.5'}°C</strong>
                    </div>
                    <div className="p-1.5 bg-slate-50 dark:bg-slate-950 rounded border border-slate-150 dark:border-slate-800">
                      <span className="block text-slate-400">Vibration</span>
                      <strong className="text-emerald-605 dark:text-emerald-400">{selectedDetailListing.sensor_vibration || 'Normal'}</strong>
                    </div>
                    <div className="p-1.5 bg-slate-50 dark:bg-slate-950 rounded border border-slate-150 dark:border-slate-800">
                      <span className="block text-slate-400">Hydraulics</span>
                      <strong className="text-emerald-605 dark:text-emerald-400">{selectedDetailListing.sensor_oil_level || 'Optimal'}</strong>
                    </div>
                  </div>
                  <div className="p-2 bg-emerald-50 dark:bg-emerald-950/20 border border-emerald-100 dark:border-emerald-900/40 rounded text-[9px] text-emerald-700 dark:text-emerald-400 leading-tight">
                    <strong>Sensor Diagnostics:</strong> No anomalies detected. Alternate bearing wear within standard variance. Next service in 40 hours.
                  </div>
                </div>

                {/* Machine QR Code Verification */}
                <div className="border-t border-slate-100 dark:border-slate-800 pt-3 flex items-center justify-between gap-3">
                  <div>
                    <span className="block font-bold">Health QR Passport</span>
                    <span className="text-[9px] text-slate-400">Scan to verify state in ledger</span>
                  </div>
                  {/* Visual mockup of a QR code */}
                  <div className="w-10 h-10 bg-white p-1 rounded border border-slate-200 dark:border-slate-700 flex flex-wrap gap-0.5 justify-center items-center">
                    {Array.from({length: 16}).map((_, i) => (
                      <div key={i} className={`w-1.5 h-1.5 ${Math.random() > 0.4 ? 'bg-black' : 'bg-white'}`}></div>
                    ))}
                  </div>
                </div>

              </div>

            </div>

          </div>

        </div>
      )}

      {/* 4. My Bookings Tab View */}
      {activeSubTab === 'my-bookings' && (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-8 animate-fade-in">
          
          {workflowError && <p role="alert" className="lg:col-span-12 p-3 rounded-xl bg-red-50 text-red-700 text-xs">{workflowError} <button className="underline" onClick={() => setWorkflowError('')}>Dismiss</button></p>}
          {/* Bookings log */}
          <div className="lg:col-span-8 bg-white dark:bg-slate-900 border border-slate-100 dark:border-slate-800 rounded-2xl p-6 shadow-sm space-y-6">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 border-b border-slate-100 dark:border-slate-800 pb-4">
              <h3 className="text-md font-bold text-slate-850 dark:text-slate-105">My Rental Requests</h3>
              <div className="flex flex-wrap gap-1.5">
                {['All', 'Pending', 'Approved', 'In Transit', 'In Progress', 'Completed', 'Closed', 'Rejected'].map(status => (
                  <button
                    key={status}
                    onClick={() => setBookingStatusFilter(status)}
                    className={`px-2.5 py-1.5 rounded-lg text-[10px] font-black uppercase transition-all border ${
                      bookingStatusFilter === status
                        ? 'bg-emerald-600 border-emerald-600 text-white'
                        : 'bg-slate-50 dark:bg-slate-850 border-slate-205 dark:border-slate-750 text-slate-600 dark:text-slate-350 hover:bg-slate-100'
                    }`}
                  >
                    {status === 'In Progress' ? 'Active' : status}
                  </button>
                ))}
              </div>
            </div>

            <div className="space-y-6">
              {loading ? (
                // Booking Skeleton loader
                [1, 2].map(i => (
                  <div key={i} className="p-5 bg-slate-50 dark:bg-slate-950/30 border border-slate-150 dark:border-slate-850 rounded-xl space-y-4 animate-pulse">
                    <div className="flex gap-4">
                      <div className="w-[120px] h-[90px] bg-slate-200 dark:bg-slate-800 rounded-lg"></div>
                      <div className="space-y-2 flex-1">
                        <div className="h-4 bg-slate-250 dark:bg-slate-800 rounded w-1/3"></div>
                        <div className="h-3 bg-slate-250 dark:bg-slate-800 rounded w-2/3"></div>
                        <div className="h-3 bg-slate-250 dark:bg-slate-800 rounded w-1/2"></div>
                      </div>
                    </div>
                  </div>
                ))
              ) : (
                bookings.filter(b => {
                  if (bookingStatusFilter === 'All') return true;
                  return b.status === bookingStatusFilter;
                }).map(b => (
                <div key={b.id} className="p-5 bg-slate-50 dark:bg-slate-950/30 border border-slate-100 dark:border-slate-800 rounded-xl space-y-4">
                  
                  {/* Summary card top row */}
                  <div className="flex flex-col sm:flex-row justify-between items-start gap-4">
                    <div className="flex gap-4 items-start">
                      <div className="w-[120px] h-[90px] rounded-lg overflow-hidden bg-slate-100 dark:bg-slate-800 flex-shrink-0 border border-slate-200 dark:border-slate-700">
                        <img 
                          src={b.equipment_details?.image || b.equipment_details?.image_url || getFallbackImage(b.equipment_details?.category)}
                          alt={b.equipment_details?.title} 
                          onError={(e) => handleImageError(e, b.equipment_details?.category)}
                          style={{ width: '120px', height: '90px', objectFit: 'cover' }}
                          className="w-full h-full object-cover" 
                        />
                      </div>
                      <div className="space-y-1 text-xs">
                        <h4 className="font-extrabold text-sm text-slate-805 dark:text-slate-105">{b.equipment_details?.title}</h4>
                        <p className="text-slate-450">Hourly Rate: ₹{b.equipment_details?.rental_price_per_hour}/hour • Option: <strong>{b.delivery_option}</strong></p>
                        {b.work_duration_seconds != null && <p className="text-slate-450">Recorded work: {(b.work_duration_seconds / 3600).toFixed(2)} hours</p>}
                        {b.actions?.pay?.reason && b.payment_status === 'Pending' && <p className="text-slate-455">Payment: {b.actions.pay.reason}</p>}
                        
                        <OperatorAssignmentDetails booking={b} />

                        <div className="flex flex-wrap gap-1.5 py-1">
                          <span className="px-2 py-0.5 rounded text-[8px] font-black uppercase bg-slate-100 text-slate-600 dark:bg-slate-800 dark:text-slate-300">
                            Payment: {b.payment_status || 'Pending'}
                          </span>
                          
                          {b.micro_rental_shared && (
                            <span className="px-2 py-0.5 rounded bg-emerald-100 text-emerald-805 dark:bg-emerald-950/40 dark:text-emerald-400 text-[8px] font-black uppercase">
                              Cooperative Rent Split
                            </span>
                          )}

                          {b.insurance_opt_in && (
                            <span className="px-2 py-0.5 rounded bg-indigo-100 text-indigo-850 dark:bg-indigo-950/40 dark:text-indigo-400 text-[8px] font-black uppercase">
                              Insurance Requested
                            </span>
                          )}

                          {(b.requires_operator || b.operator_assigned) && (
                            <span className="px-2 py-0.5 rounded bg-blue-100 text-blue-800 dark:bg-blue-950/40 dark:text-blue-300 text-[8px] font-black uppercase flex items-center gap-1.5">
                              <span>🚜 Operator: {b.operator_assignment_details?.status === 'Accepted' ? b.operator_assignment_details.operator_name : b.operator_assignment_details?.status === 'Request Sent' && b.operator_assignment_details?.operator_name ? `Request sent to ${b.operator_assignment_details.operator_name}` : (b.operator_assignment_details?.status || 'Searching for Operator...')}</span>
                              {b.operator_assignment_details?.status === 'Accepted' && b.latest_assignment && (
                                <button
                                  type="button"
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    handleOpenLiveTracking(b);
                                  }}
                                  className="ml-1 px-1.5 py-0.2 bg-blue-600 hover:bg-blue-700 text-white rounded font-bold text-[8px] uppercase tracking-wider"
                                >
                                  Live Mission GPS 📍
                                </button>
                              )}
                            </span>
                          )}

                          {Number(b.carbon_saved_kg) > 0 && (
                            <span className="px-2 py-0.5 rounded bg-teal-50 dark:bg-slate-800 text-teal-700 dark:text-teal-400 text-[8px] font-bold">
                              Estimated carbon savings: {Number(b.carbon_saved_kg).toFixed(1)} kg CO₂
                            </span>
                          )}
                        </div>

                        <div className="flex items-center gap-2 text-[10px] text-slate-450 pt-1">
                          <span>Booking ID: <strong className="text-slate-705 dark:text-slate-350">#AGR-{b.id}</strong></span>
                          <span>•</span>
                          <button
                            onClick={() => setShowLedgerBooking(b)}
                            className="text-emerald-600 hover:text-emerald-700 dark:text-emerald-400 font-extrabold flex items-center gap-0.5 underline"
                          >
                            View Booking Record
                          </button>
                        </div>
                      </div>
                    </div>

                    <div className="flex flex-col items-end gap-2 text-xs">
                      <span className="text-base font-black text-emerald-600">₹{b.total_cost}</span>
                      {paymentErrors[b.id] && b.actions?.pay?.allowed && (
                        <p role="alert" className="max-w-sm rounded-lg border border-amber-200 bg-amber-50 p-2 text-right text-[10px] font-medium text-amber-900 dark:border-amber-900/60 dark:bg-amber-950/30 dark:text-amber-200">
                          {paymentErrors[b.id].message}
                        </p>
                      )}
                      
                      <div className="flex gap-2">
                        {b.actions?.pay?.allowed && (
                          <button
                            type="button"
                            onClick={() => {
                              if (paymentErrors[b.id]?.retryable === false) {
                                loadDashboardData();
                                loadPayments();
                                return;
                              }
                              void handlePayWithRazorpay(b);
                            }}
                            disabled={paymentLoadingId !== null}
                            aria-label={paymentLoadingId === b.id ? paymentLoadingPhase || 'Preparing secure checkout' : paymentErrors[b.id] ? paymentErrors[b.id].retryable ? `Retry payment for booking ${b.id}` : `Refresh payment status for booking ${b.id}` : `Pay ₹${b.total_cost}`}
                            title={paymentLoadingId === b.id ? paymentLoadingPhase : undefined}
                            className="px-3 py-1 bg-emerald-600 hover:bg-emerald-700 text-white rounded-lg text-[10px] font-black flex items-center gap-1 shadow-sm transition-all disabled:cursor-wait disabled:opacity-60"
                          >
                            {paymentLoadingId === b.id ? (
                              <><RefreshCw className="w-3 h-3 animate-spin" /><span>{paymentLoadingPhase || 'Preparing checkout…'}</span></>
                            ) : (
                              <span>{paymentErrors[b.id] ? paymentErrors[b.id].retryable ? 'Retry Payment' : 'Refresh Status' : `💳 Pay ₹${b.total_cost}`}</span>
                            )}
                          </button>
                        )}
                        {b.payment_status === 'Captured' && (
                          <span className="px-2.5 py-1 bg-emerald-100 text-emerald-800 dark:bg-emerald-950/40 dark:text-emerald-300 rounded-lg text-[10px] font-black uppercase">
                            ✓ Paid
                          </span>
                        )}
                        {(b.actions?.cancel?.allowed || (b.equipment_returned_at && ['Awaiting Dispatch', 'In Transit', 'Arrived'].includes(b.status))) && (
                          <button
                            onClick={() => handleCancelBooking(b.id)}
                            className="px-2.5 py-1 border border-red-200 text-red-600 dark:text-red-400 hover:bg-red-50 dark:hover:bg-red-950/20 rounded-lg text-[10px] font-bold"
                          >
                            Cancel Rent
                          </button>
                        )}
                        {b.operator_matching_status === 'Searching for Operator...' && <span className="text-amber-700 text-[10px]">Searching for Operator... Matching will retry automatically; no action is needed.</span>}
                        {b.status === 'Completed' && b.requires_return_confirmation && !b.equipment_returned_at && (
                          <span className="text-amber-600 text-[10px] font-bold">Awaiting owner return confirmation</span>
                        )}
                        {b.actions?.verify_service?.allowed && <button onClick={() => handleVerifyService(b.id)} className="px-2.5 py-1 bg-emerald-600 text-white rounded-lg text-[10px] font-bold">Verify completed service</button>}
                        {b.actions?.close?.allowed && (
                          <button
                            onClick={() => handleCloseBooking(b.id)}
                            className="px-2.5 py-1 bg-emerald-600 hover:bg-emerald-700 text-white rounded-lg text-[10px] font-bold shadow-xs"
                          >
                            ✓ Acknowledge & Close
                          </button>
                        )}
                        <button
                          onClick={() => openChat(b)}
                          className="px-2.5 py-1 bg-emerald-50 dark:bg-slate-800 hover:bg-emerald-600 hover:text-white text-emerald-600 dark:text-emerald-400 rounded-lg text-[10px] font-bold flex items-center gap-1"
                        >
                          <MessageCircle className="w-3.5 h-3.5" /> Chat
                        </button>
                      </div>
                    </div>
                  </div>

                  {/* 12-Step Booking Lifecycle Stepper Tracking */}
                  <div className="border-t border-slate-200/50 dark:border-slate-800/80 pt-4 overflow-x-auto no-scrollbar">
                    <div className="flex items-center justify-between text-[9px] font-bold text-slate-400 min-w-[500px]">
                      
                      {/* Step 1: Requested */}
                      <div className="flex flex-col items-center flex-1 relative">
                        <div className="w-5 h-5 rounded-full bg-emerald-600 text-white flex items-center justify-center font-bold z-10">1</div>
                        <span className="mt-1 text-emerald-600 font-extrabold">Requested</span>
                        <div className="absolute top-2.5 left-1/2 w-full h-0.5 bg-slate-200 dark:bg-slate-800 -z-0"></div>
                      </div>

                      {/* Step 2: Approved / Declined */}
                      <div className="flex flex-col items-center flex-1 relative">
                        <div className={`w-5 h-5 rounded-full flex items-center justify-center font-bold z-10 ${
                          b.status === 'Rejected' || b.status === 'Cancelled' ? 'bg-red-500 text-white' :
                          ['Approved', 'Awaiting Dispatch', 'In Transit', 'Arrived', 'In Progress', 'Completed', 'Closed'].includes(b.status) ? 'bg-emerald-600 text-white' : 'bg-slate-200 dark:bg-slate-800 text-slate-400'
                        }`}>2</div>
                        <span className={b.status === 'Rejected' || b.status === 'Cancelled' ? 'mt-1 text-red-500 font-bold' : ['Approved', 'Awaiting Dispatch', 'In Transit', 'Arrived', 'In Progress', 'Completed', 'Closed'].includes(b.status) ? 'mt-1 text-emerald-600 font-bold' : 'mt-1'}>
                          {b.status === 'Cancelled' ? 'Cancelled' : b.status === 'Rejected' ? 'Rejected' : 'Approved'}
                        </span>
                        <div className="absolute top-2.5 left-1/2 w-full h-0.5 bg-slate-200 dark:bg-slate-800 -z-0"></div>
                      </div>

                      {/* Step 3: Logistics (Transit / Arrived) */}
                      <div className="flex flex-col items-center flex-1 relative">
                        <div className={`w-5 h-5 rounded-full flex items-center justify-center font-bold z-10 ${
                          ['In Transit', 'Arrived', 'In Progress', 'Completed', 'Closed'].includes(b.status) ? 'bg-emerald-600 text-white' :
                          b.status === 'Awaiting Dispatch' ? 'bg-blue-600 text-white animate-pulse' : 'bg-slate-200 dark:bg-slate-800 text-slate-400'
                        }`}>3</div>
                        <span className={['In Transit', 'Arrived', 'In Progress', 'Completed', 'Closed'].includes(b.status) ? 'mt-1 text-emerald-600 font-bold' : b.status === 'Awaiting Dispatch' ? 'mt-1 text-blue-600 font-bold' : 'mt-1'}>
                          {b.status === 'In Transit' ? 'In Transit 🚚' : b.status === 'Arrived' ? 'Arrived 📍' : b.status === 'Awaiting Dispatch' ? 'Dispatching' : 'Transit'}
                        </span>
                        <div className="absolute top-2.5 left-1/2 w-full h-0.5 bg-slate-200 dark:bg-slate-800 -z-0"></div>
                      </div>

                      {/* Step 4: In Progress */}
                      <div className="flex flex-col items-center flex-1 relative">
                        <div className={`w-5 h-5 rounded-full flex items-center justify-center font-bold z-10 ${
                          ['In Progress', 'Completed', 'Closed'].includes(b.status) ? 'bg-emerald-600 text-white' : 'bg-slate-200 dark:bg-slate-800 text-slate-400'
                        }`}>4</div>
                        <span className={['In Progress', 'Completed', 'Closed'].includes(b.status) ? 'mt-1 text-emerald-600 font-bold' : 'mt-1'}>In Progress</span>
                        <div className="absolute top-2.5 left-1/2 w-full h-0.5 bg-slate-200 dark:bg-slate-800 -z-0"></div>
                      </div>

                      {/* Step 5: Completed & Closed */}
                      <div className="flex flex-col items-center flex-1">
                        <div className={`w-5 h-5 rounded-full flex items-center justify-center font-bold z-10 ${
                          ['Completed', 'Closed'].includes(b.status) ? 'bg-emerald-600 text-white' : 'bg-slate-200 dark:bg-slate-800 text-slate-400'
                        }`}>5</div>
                        <span className={['Completed', 'Closed'].includes(b.status) ? 'mt-1 text-emerald-600 font-bold' : 'mt-1'}>
                          {b.status === 'Closed' ? 'Closed' : 'Completed'}
                        </span>
                      </div>

                    </div>
                  </div>

                  <BookingTimeline booking={b} />
                  {/* Booking damage evidence and insurance selection */}
                  {['Approved', 'In Progress', 'Completed'].includes(b.status) && (
                    <div className="border-t border-slate-200/50 dark:border-slate-800/80 pt-4 mt-4 grid grid-cols-1 md:grid-cols-2 gap-4 text-xs">
                      
                      <div className="p-3 bg-white dark:bg-slate-900 border border-slate-150 dark:border-slate-805 rounded-xl space-y-2">
                        <h5 className="font-extrabold text-[10px] text-slate-600 dark:text-slate-300 uppercase tracking-wider">Damage evidence record</h5>
                        <p className="text-[9px] text-slate-500 leading-tight">Photo upload and automated image-based damage assessment are not implemented in this booking screen. No damage or repair-cost conclusion is generated here.</p>
                        {(b.before_rental_image || b.after_rental_image) && (
                          <p className="text-[9px] text-slate-500">Stored image references are present on this booking; this screen does not validate the files or their provenance.</p>
                        )}
                        {b.damage_severity && b.damage_severity !== 'N/A' && (
                          <div className="p-2 bg-slate-50 dark:bg-slate-950 rounded border border-slate-150 dark:border-slate-850 space-y-1 text-[9px]">
                            <div>Stored severity label (unverified): <strong>{b.damage_severity}</strong></div>
                            {b.damage_dispute_report && <p className="text-slate-500">Stored report text (not an independent assessment): “{b.damage_dispute_report}”</p>}
                          </div>
                        )}
                      </div>

                      {/* Insurance selection is not proof of an insurer policy or claim. */}
                      <div className="p-3 bg-white dark:bg-slate-900 border border-slate-150 dark:border-slate-805 rounded-xl space-y-2">
                        <h5 className="font-extrabold text-[10px] text-indigo-650 dark:text-indigo-400 uppercase tracking-wider flex items-center gap-1">
                          🛡️ Insurance Add-on
                        </h5>
                        <p className="text-slate-500 text-[9px] leading-tight">
                          {b.insurance_opt_in
                            ? 'Insurance was selected during booking. No insurer policy, coverage, or claim-processing integration is connected here.'
                            : 'No insurance add-on was selected for this booking.'}
                        </p>
                        {b.insurance_claim_status && b.insurance_claim_status !== 'N/A' && (
                          <p className="text-slate-500 text-[9px]">
                            Stored claim label: {b.insurance_claim_status}. This is not insurer confirmation or a payout status.
                          </p>
                        )}
                      </div>

                    </div>
                  )}

                </div>
              )))}

              {!loading && bookings.filter(b => {
                if (bookingStatusFilter === 'All') return true;
                if (bookingStatusFilter === 'In Progress') return b.status === 'In Progress';
                return b.status === bookingStatusFilter;
              }).length === 0 && (
                <p className="text-xs text-slate-405 italic text-center py-10">
                  {bookingStatusFilter === 'All' 
                    ? t('noBookings') 
                    : `No bookings found for "${bookingStatusFilter === 'In Progress' ? 'Active' : bookingStatusFilter}".`}
                </p>
              )}
            </div>
          </div>

          {/* Right Side: Chat Window */}
          <div className="lg:col-span-4 bg-white dark:bg-slate-900 rounded-3xl border border-slate-200 dark:border-slate-800 shadow-md flex flex-col justify-between h-[480px] overflow-hidden">
            <div className="p-4 border-b border-slate-100 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-850/60">
              <div className="flex items-center justify-between mb-2">
                <h3 className="text-sm font-bold text-slate-850 dark:text-slate-100 flex items-center gap-1.5">
                  <MessageCircle className="w-4 h-4 text-emerald-600" />
                  Equipment & Driver Messaging
                </h3>
                {activeChatBooking && (
                  <button 
                    onClick={() => setActiveChatBooking(null)}
                    className="text-slate-400 hover:text-slate-600 dark:hover:text-slate-200 p-1"
                  >
                    <X className="w-4 h-4" />
                  </button>
                )}
              </div>
              
              {activeChatBooking ? (
                <div className="text-xs space-y-0.5">
                  <div className="flex justify-between items-center">
                    <span className="font-bold text-slate-800 dark:text-slate-200">{activeChatBooking.equipment_details?.title}</span>
                    <span className="px-1.5 py-0.5 rounded text-[9px] font-black uppercase bg-emerald-50 text-emerald-700 dark:bg-emerald-950/40 dark:text-emerald-300">
                      #{activeChatBooking.id}
                    </span>
                  </div>
                  <p className="text-[11px] text-slate-500">
                    Owner: {activeChatBooking.equipment_details?.owner_name || 'Owner'}
                    {activeChatBooking.operator_assigned && " • Driver assigned"}
                  </p>
                </div>
              ) : (
                <p className="text-xs text-slate-400 italic">Select 'Chat' on any booking card to coordinate with the machine owner or field operator.</p>
              )}
            </div>

            {activeChatBooking ? (
              <>
                <div className="flex-1 p-4 overflow-y-auto space-y-3 bg-slate-50/40 dark:bg-slate-950/40 no-scrollbar">
                  {chatMessages.length === 0 ? (
                    <div className="h-full flex flex-col items-center justify-center text-center p-4">
                      <p className="text-xs text-slate-400">No messages yet. Send a message to coordinate timing or field directions.</p>
                    </div>
                  ) : (
                    chatMessages.map(msg => {
                      const isMe = (msg.sender_name === user?.username || msg.sender === user?.id);
                      return (
                        <div key={msg.id} className={`flex flex-col ${isMe ? 'items-end' : 'items-start'}`}>
                          <span className="text-[9px] font-bold text-slate-400 mb-0.5 px-1">
                            {isMe ? 'You (Farmer)' : msg.sender_name}
                          </span>
                          <div className={`max-w-[85%] px-3.5 py-2 rounded-2xl text-xs leading-relaxed shadow-xs ${
                            isMe 
                              ? 'bg-emerald-600 text-white rounded-tr-xs' 
                              : 'bg-white dark:bg-slate-800 text-slate-800 dark:text-slate-100 border border-slate-200/70 dark:border-slate-700/70 rounded-tl-xs'
                          }`}>
                            <p>{msg.content}</p>
                          </div>
                          <span className="text-[8px] text-slate-400 mt-0.5 px-1">
                            {msg.timestamp ? new Date(msg.timestamp).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) : 'Just now'}
                          </span>
                        </div>
                      );
                    })
                  )}
                </div>

                <form onSubmit={handleSendMessage} className="p-3 border-t border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 flex items-center gap-2">
                  <input
                    type="text"
                    value={newMessage}
                    onChange={(e) => setNewMessage(e.target.value)}
                    placeholder="Type message to owner / operator..."
                    className="flex-1 px-3.5 py-2 text-xs rounded-xl bg-slate-100 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-slate-800 dark:text-slate-100 focus:outline-none focus:ring-1 focus:ring-emerald-500"
                  />
                  <button type="submit" disabled={!newMessage.trim()} className="p-2 bg-emerald-600 hover:bg-emerald-700 text-white rounded-xl disabled:opacity-40 transition-colors">
                    <Send className="w-3.5 h-3.5" />
                  </button>
                </form>
              </>
            ) : (
              <div className="flex-1 flex flex-col items-center justify-center p-6 text-center text-slate-400 text-xs">
                <MessageCircle className="w-8 h-8 text-slate-300 dark:text-slate-600 mb-2" />
                Select any active booking to open chat
              </div>
            )}
          </div>
        </div>
      )}

      {/* 4.5 Government Schemes & Subsidies Tab View */}
      {activeSubTab === 'govt-schemes' && (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-8 animate-fade-in text-xs">
          
          {/* Subsidies lists */}
          <div className="lg:col-span-8 bg-white dark:bg-slate-900 border border-slate-100 dark:border-slate-800 rounded-2xl p-6 shadow-sm space-y-6">
            <div className="flex justify-between items-center border-b border-slate-100 dark:border-slate-800 pb-3">
              <h3 className="text-base font-bold text-slate-850 dark:text-slate-100">National Machinery Subsidies & Benefits</h3>
              {govtSchemes && (
                <div className="px-3 py-1 bg-emerald-50 dark:bg-emerald-950/20 text-emerald-600 dark:text-emerald-400 rounded-lg font-bold">
                  Tier: {govtSchemes.farmer_benefits?.benefit_tier}
                </div>
              )}
            </div>

            <div className="space-y-4">
              {govtSchemes?.schemes?.map(s => (
                <div key={s.id} className="p-4 bg-slate-50 dark:bg-slate-950/30 border border-slate-100 dark:border-slate-800/80 rounded-xl space-y-2">
                  <div className="flex justify-between items-center">
                    <h4 className="font-extrabold text-sm text-slate-800 dark:text-slate-100">{s.title}</h4>
                    <span className="px-2 py-0.5 rounded bg-emerald-100 dark:bg-emerald-950/40 text-emerald-700 dark:text-emerald-400 font-bold uppercase text-[9px]">
                      {s.status}
                    </span>
                  </div>
                  <p className="text-slate-655 dark:text-slate-400 font-medium">Subsidy Value: <strong className="text-emerald-600">{s.subsidy}</strong></p>
                  <p className="text-slate-450 italic">Eligibility: {s.eligibility}</p>
                  <button 
                    onClick={() => alert(`Submitting application for "${s.title}" through AgriRent AI partner gateway...`)}
                    className="mt-1 px-3 py-1.5 bg-emerald-600 hover:bg-emerald-700 text-white rounded font-bold text-[10px] uppercase shadow-sm"
                  >
                    Apply for Subsidy
                  </button>
                </div>
              ))}
            </div>

            {govtSchemes?.farmer_benefits && (
              <div className="p-4.5 bg-emerald-50/50 dark:bg-slate-850/40 border border-emerald-105 dark:border-slate-800 rounded-xl grid grid-cols-2 gap-4">
                <div>
                  <span className="block text-[10px] text-slate-400 uppercase tracking-wider font-extrabold">Subsidy Availed YTD</span>
                  <strong className="text-base text-emerald-600 dark:text-emerald-400 font-black">₹{govtSchemes.farmer_benefits.subsidy_availed_ytd}</strong>
                </div>
                <div>
                  <span className="block text-[10px] text-slate-400 uppercase tracking-wider font-extrabold">Active Applications</span>
                  <strong className="text-base text-slate-700 dark:text-slate-350">{govtSchemes.farmer_benefits.active_applications} Pending</strong>
                </div>
              </div>
            )}
          </div>

          {/* Loan Eligibility Checker */}
          <div className="lg:col-span-4 bg-white dark:bg-slate-900 border border-slate-100 dark:border-slate-800 rounded-2xl p-6 shadow-sm space-y-4">
            <h3 className="text-sm font-extrabold text-slate-850 dark:text-slate-100">Agricultural Loan Checker</h3>
            <p className="text-[10px] text-slate-450">Check credit eligibility and interest subsidies under central KCC schemes.</p>
            
            <div className="space-y-3.5 mt-2">
              <div>
                <label className="block font-bold text-slate-400 mb-1">Annual Farmer Income (₹)</label>
                <input 
                  type="number" 
                  value={loanIncome}
                  onChange={(e) => setLoanIncome(e.target.value)}
                  placeholder="e.g. 150000"
                  className="w-full p-2.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-slate-800 dark:text-slate-100 focus:outline-none"
                />
              </div>

              <div>
                <label className="block font-bold text-slate-400 mb-1">Cultivated Land Size (Acres)</label>
                <input 
                  type="number" 
                  value={loanLand}
                  onChange={(e) => setLoanLand(e.target.value)}
                  placeholder="e.g. 3.5"
                  className="w-full p-2.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-slate-800 dark:text-slate-100 focus:outline-none"
                />
              </div>

              <div>
                <label className="block font-bold text-slate-400 mb-1">Target Machinery Cost (₹)</label>
                <input 
                  type="number" 
                  value={loanCost}
                  onChange={(e) => setLoanCost(e.target.value)}
                  placeholder="e.g. 750000"
                  className="w-full p-2.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-slate-800 dark:text-slate-100 focus:outline-none"
                />
              </div>
            </div>

            <button
              onClick={async () => {
                if(!loanIncome || !loanLand || !loanCost) {
                  alert("Please enter income, land size, and machinery cost first.");
                  return;
                }
                setLoanLoading(true);
                try {
                  const res = await apiFetch('/api/govt-schemes/', {
                    method: 'POST',
                    body: JSON.stringify({
                      annual_income: parseFloat(loanIncome),
                      land_size: parseFloat(loanLand),
                      machinery_cost: parseFloat(loanCost)
                    })
                  });
                  setLoanResult(res);
                } catch(e) {
                  alert(e.message);
                } finally {
                  setLoanLoading(false);
                }
              }}
              disabled={loanLoading}
              className="w-full py-2.5 bg-emerald-600 hover:bg-emerald-700 text-white rounded-xl font-bold shadow-md text-xs flex items-center justify-center gap-1.5"
            >
              {loanLoading && <RefreshCw className="w-4 h-4 animate-spin" />}
              Verify Loan Eligibility
            </button>

            {loanResult && (
              <div className="p-3 bg-emerald-50 dark:bg-slate-850 rounded-xl border border-emerald-100 dark:border-slate-800 text-[10px] space-y-2 animate-fade-in text-slate-700 dark:text-slate-350">
                <div className="font-extrabold uppercase tracking-wider text-emerald-700 dark:text-emerald-400 border-b border-slate-200 dark:border-slate-800 pb-1">
                  Advisory Report: {loanResult.eligible ? "✓ Credit Approved" : "✗ Credit Denied"}
                </div>
                {loanResult.eligible ? (
                  <>
                    <div className="flex justify-between">
                      <span>Max Loan Approved:</span>
                      <strong>₹{loanResult.max_loan_amount}</strong>
                    </div>
                    <div className="flex justify-between">
                      <span>Subsidized Interest:</span>
                      <strong>{loanResult.interest_rate_percent}% / year</strong>
                    </div>
                    <div className="flex justify-between">
                      <span>Repayment Term:</span>
                      <strong>{loanResult.repayment_years} Years</strong>
                    </div>
                    <div className="flex justify-between">
                      <span>SMAM Subsidy Value:</span>
                      <strong className="text-emerald-600 dark:text-emerald-400">₹{loanResult.subsidy_eligible_amount}</strong>
                    </div>
                    <p className="text-[9px] text-slate-400 leading-tight mt-1">{loanResult.message}</p>
                    <button 
                      onClick={() => alert("Initiating Kisan Credit Card scheme loan application...")}
                      className="w-full mt-2 py-1.5 bg-emerald-600 hover:bg-emerald-700 text-white rounded font-bold uppercase tracking-wider text-[9px] shadow-sm"
                    >
                      Apply Loan Now
                    </button>
                  </>
                ) : (
                  <p className="text-slate-400">Annual income must be ≥ ₹1,00,000 and cultivated land size ≥ 1.0 acres to qualify for agricultural machinery loans.</p>
                )}
              </div>
            )}
          </div>
        </div>
      )}

      {/* 4.6 Payment Transactions & Receipts Tab */}
      {activeSubTab === 'payments' && (
        <div className="space-y-6 animate-fade-in text-xs">
          <div className="bg-white dark:bg-slate-900 border border-slate-100 dark:border-slate-800 rounded-2xl p-6 shadow-sm space-y-6">
            <div className="flex flex-col md:flex-row justify-between items-start md:items-center gap-4 border-b border-slate-100 dark:border-slate-800 pb-4">
              <div>
                <h3 className="text-base font-bold text-slate-850 dark:text-slate-100 flex items-center gap-2">
                  <span>💳</span> Payment Transactions & Receipts
                </h3>
                <p className="text-[11px] text-slate-400 mt-0.5">
                  {token?.startsWith('mock-')
                    ? 'Browser-local demo only: simulated rows are not provider transactions; no real charge or refund occurs.'
                    : 'Razorpay payment and refund states are recorded by the backend. AgriRent does not hold funds in escrow or process owner payouts.'}
                </p>
              </div>
              <div className="flex items-center gap-2">
                <span className="px-3 py-1 bg-emerald-50 dark:bg-emerald-950/20 text-emerald-600 dark:text-emerald-400 rounded-lg font-bold text-[10px]">
                  Mode: Test Gateway Active
                </span>
                <button
                  onClick={loadPayments}
                  className="px-3 py-1.5 border border-slate-200 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-800 rounded-lg text-slate-700 dark:text-slate-300 font-semibold text-xs flex items-center gap-1"
                >
                  <RefreshCw className="w-3 h-3" /> Refresh
                </button>
              </div>
            </div>

            {paymentsList.length === 0 ? (
              <div className="py-12 text-center text-slate-400 space-y-3">
                <Receipt className="w-12 h-12 mx-auto text-slate-300 dark:text-slate-600" />
                <p className="text-sm font-medium">No payment transactions recorded yet.</p>
                <p className="text-xs max-w-md mx-auto">
                  If a payment or refund is processed by the configured provider, its transaction identifiers and recorded status appear here. No escrow balance is shown.
                </p>
              </div>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-left border-collapse">
                  <thead>
                    <tr className="border-b border-slate-200 dark:border-slate-800 text-[11px] text-slate-400 uppercase tracking-wider">
                      <th className="py-3 px-4 font-semibold">Tx ID / Receipt</th>
                      <th className="py-3 px-4 font-semibold">Equipment & Booking</th>
                      <th className="py-3 px-4 font-semibold">Provider Order / Payment ID</th>
                      <th className="py-3 px-4 font-semibold">Amount</th>
                      <th className="py-3 px-4 font-semibold">Status</th>
                      <th className="py-3 px-4 font-semibold">Date</th>
                      <th className="py-3 px-4 font-semibold text-right">Invoice</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 dark:divide-slate-800/60 text-slate-700 dark:text-slate-300">
                    {paymentsList.map((tx) => (
                      <tr key={tx.id} className="hover:bg-slate-50/50 dark:hover:bg-slate-850/50 transition-colors">
                        <td className="py-3.5 px-4 font-mono font-medium text-slate-900 dark:text-white">
                          #{tx.id}
                          <span className="block text-[10px] text-slate-400 font-sans">{tx.receipt_number || 'AgriRent Direct'}</span>
                        </td>
                        <td className="py-3.5 px-4 font-medium">
                          {tx.equipment_title || 'Equipment Rental'}
                          <span className="block text-[10px] text-emerald-600 dark:text-emerald-400 font-semibold">
                            Booking #{tx.booking}
                          </span>
                        </td>
                        <td className="py-3.5 px-4 font-mono text-[11px]">
                          <span className="text-slate-600 dark:text-slate-400 block">{tx.razorpay_order_id}</span>
                          <span className="text-emerald-600 dark:text-emerald-400 block">{tx.provider === 'Mock' ? 'Demo only — no provider payment ID' : (tx.razorpay_payment_id || 'Awaiting Authorization')}</span>
                        </td>
                        <td className="py-3.5 px-4 font-bold text-slate-900 dark:text-white">
                          ₹{tx.amount}
                        </td>
                        <td className="py-3.5 px-4">
                          <span className={`inline-block px-2.5 py-0.5 rounded-full text-[10px] font-black uppercase tracking-wider ${
                            tx.status === 'Captured'
                              ? 'bg-emerald-100 dark:bg-emerald-950/40 text-emerald-700 dark:text-emerald-400 border border-emerald-200 dark:border-emerald-800'
                              : tx.status === 'Refunded'
                              ? 'bg-amber-100 dark:bg-amber-950/40 text-amber-700 dark:text-amber-400 border border-amber-200 dark:border-amber-800'
                              : 'bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-300'
                          }`}>
                            {tx.status}
                          </span>
                        </td>
                        <td className="py-3.5 px-4 text-slate-400 text-[11px]">
                          {new Date(tx.created_at).toLocaleDateString()} {new Date(tx.created_at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
                        </td>
                        <td className="py-3.5 px-4 text-right">
                          <button
                            onClick={() => setPaymentReceiptModal(tx)}
                            className="px-2.5 py-1 bg-slate-100 hover:bg-slate-200 dark:bg-slate-800 dark:hover:bg-slate-700 text-slate-700 dark:text-slate-200 rounded-lg text-[10px] font-bold inline-flex items-center gap-1 shadow-xs"
                          >
                            <FileText className="w-3 h-3" /> View Receipt
                          </button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        </div>
      )}

      {/* Equipment Detail & Smart Configurator Drawer */}
      {drawerEquipment && (
        <EquipmentDetailDrawer
          equipment={drawerEquipment}
          initialStart={hasSchedule ? `${startDate}T${bookingTime}` : ''}
          initialHours={hasSchedule ? Number(usageHours) : 4}
          userLocation={farmerLocation}
          onLocationSelect={selectFarmPoint}
          onLocationGps={requestBrowserGps}
          onLocationAddressChange={(address) => { cancelLocationLookup(); setFarmerLocation(prev => ({ ...prev, address })); }}
          locationLoading={gpsLoading || geocodeLoading}
          locationError={gpsError || geocodeError}
          onClose={() => setDrawerEquipment(null)}
          onAddToCart={handleAddToCart}
          apiFetch={apiFetch}
        />
      )}

      {/* Smart Agricultural Booking Cart Slide-Over / Modal */}
      {isCartOpen && (
        <div className="fixed inset-0 z-50 flex justify-end bg-black/60 backdrop-blur-xs p-0 sm:p-4 animate-fade-in">
          <div className="w-full max-w-2xl h-full flex flex-col relative animate-slide-left">
            <button
              onClick={() => setIsCartOpen(false)}
              className="absolute top-4 right-4 z-10 p-2 text-white/80 hover:text-white bg-black/20 hover:bg-black/40 rounded-full"
            >
              <X className="w-5 h-5" />
            </button>
            <SmartBookingCart
              cartItems={cartItems}
              onUpdateItem={handleUpdateCartItem}
              onRemoveItem={handleRemoveCartItem}
              onClearCart={handleClearCart}
              onProceedToCheckout={handleProceedCartCheckout}
              onValidateCart={() => handleValidateCart()}
              onUseSuggestion={handleUseCartSuggestion}
              notice={cartNotice}
              validating={validatingCart}
            />
          </div>
        </div>
      )}

      {/* Payment Receipt / Invoice Modal */}
      {paymentReceiptModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 backdrop-blur-xs p-4 animate-fade-in">
          <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl max-w-lg w-full p-6 shadow-2xl relative space-y-4">
            <button
              onClick={() => setPaymentReceiptModal(null)}
              className="absolute top-4 right-4 text-slate-400 hover:text-slate-600 dark:hover:text-white"
            >
              <X className="w-5 h-5" />
            </button>

            <div className="text-center border-b border-slate-100 dark:border-slate-800 pb-4">
              <div className={`w-12 h-12 rounded-2xl mx-auto flex items-center justify-center mb-2 ${paymentReceiptModal.status === 'Captured' ? 'bg-emerald-100 dark:bg-emerald-950/50 text-emerald-600' : 'bg-slate-100 dark:bg-slate-800 text-slate-500'}`}>
                <CheckCircle2 className="w-7 h-7" />
              </div>
              <h3 className="text-lg font-black text-slate-900 dark:text-white">Payment Transaction Record</h3>
              <p className="text-xs text-slate-400">Recorded payment transaction details</p>
            </div>

            <div className="bg-slate-50 dark:bg-slate-950/40 rounded-xl p-4 space-y-2.5 text-xs text-slate-700 dark:text-slate-350 border border-slate-100 dark:border-slate-800/80">
              <div className="flex justify-between">
                <span className="text-slate-400">Transaction ID:</span>
                <span className="font-mono font-bold text-slate-900 dark:text-white">#{paymentReceiptModal.id || 'TX-NEW'}</span>
              </div>
              <div className="flex justify-between">
                <span className="text-slate-400">Razorpay Payment ID:</span>
                <span className="font-mono text-emerald-600 dark:text-emerald-400 font-bold">{paymentReceiptModal.razorpay_payment_id || 'Awaiting Capture'}</span>
              </div>
              <div className="flex justify-between">
                <span className="text-slate-400">Razorpay Order ID:</span>
                <span className="font-mono">{paymentReceiptModal.razorpay_order_id || 'order_direct'}</span>
              </div>
              <div className="flex justify-between">
                <span className="text-slate-400">Booking Reference:</span>
                <span className="font-bold">Booking #{paymentReceiptModal.booking}</span>
              </div>
              <div className="flex justify-between">
                <span className="text-slate-400">Date & Time:</span>
                <span>{new Date(paymentReceiptModal.created_at || Date.now()).toLocaleString()}</span>
              </div>
              <div className="flex justify-between border-t border-slate-200 dark:border-slate-800 pt-2 font-bold text-sm text-slate-900 dark:text-white">
                <span>Transaction Amount:</span>
                <span className="text-emerald-600 dark:text-emerald-400">₹{paymentReceiptModal.amount}</span>
              </div>
              <div className="flex justify-between text-[11px] text-slate-500">
                <span>Payment Status:</span>
                <span className="font-bold uppercase">{paymentReceiptModal.status || 'Pending provider confirmation'}</span>
              </div>
              <p className="text-[10px] text-slate-500">
                {paymentReceiptModal.provider === 'Mock'
                  ? 'Browser-local demo only; no payment-provider capture or refund occurred.'
                  : 'AgriRent records the payment provider status; this receipt does not represent escrow custody or an owner payout.'}
              </p>
            </div>

            <div className="flex justify-end gap-2 pt-2">
              <button
                onClick={() => window.print()}
                className="px-4 py-2 border border-slate-200 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-800 text-slate-700 dark:text-slate-200 rounded-xl font-bold text-xs"
              >
                Print Receipt
              </button>
              <button
                onClick={() => setPaymentReceiptModal(null)}
                className="px-5 py-2 bg-emerald-600 hover:bg-emerald-700 text-white rounded-xl font-bold text-xs shadow-sm"
              >
                Done
              </button>
            </div>
          </div>
        </div>
      )}

      {/* 4.7 Live Mission GPS Tracking Subtab */}
      {activeSubTab === 'live-mission' && (
        <div className="space-y-6 animate-fade-in text-xs">
          <div className="flex flex-col sm:flex-row justify-between items-start sm:items-center gap-4 bg-white dark:bg-slate-900 p-6 rounded-2xl border border-slate-200 dark:border-slate-800 shadow-sm">
            <div>
              <h2 className="text-xl sm:text-2xl font-black text-slate-850 dark:text-slate-105 flex items-center gap-2">
                <span>📍</span> Live Mission & Field Telemetry Tracking
              </h2>
              <p className="text-xs text-slate-450 mt-1">
                Latest server-reported location and route details for operator assignments shared with your account. Refresh requests current server data; no continuous background feed is implied.
              </p>
            </div>

            <button
              onClick={loadDashboardData}
              className="px-4 py-2 bg-blue-600 hover:bg-blue-700 text-white rounded-xl font-bold flex items-center gap-2 shadow-xs transition-all text-xs"
            >
              <RefreshCw className="w-3.5 h-3.5" /> Refresh Mission Data
            </button>
          </div>

          {/* Active Operator Missions List */}
          {bookings.filter(b => b.latest_assignment || b.operator_assigned).length === 0 ? (
            <div className="bg-white dark:bg-slate-900 p-12 rounded-2xl border border-slate-200 dark:border-slate-800 text-center space-y-3">
              <Tractor className="w-12 h-12 mx-auto text-slate-300 dark:text-slate-700 animate-pulse" />
              <h3 className="text-base font-bold text-slate-700 dark:text-slate-300">No Active Operator Missions</h3>
              <p className="text-xs text-slate-400 max-w-md mx-auto">
                For bookings with an operator assignment, authorized route and last-reported location details appear here when returned by the server. Refresh to request current data; continuous GPS updates are not guaranteed.
              </p>
              <button
                onClick={() => { setActiveSubTab('listings'); setSelectedDetailListing(null); }}
                className="mt-2 px-4 py-2 bg-emerald-600 hover:bg-emerald-700 text-white font-bold rounded-xl text-xs"
              >
                Explore Nearby Equipment
              </button>
            </div>
          ) : (
            <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
              {bookings.filter(b => b.latest_assignment || b.operator_assigned).map(b => (
                <div key={b.id} className="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 p-5 space-y-4 shadow-sm">
                  <div className="flex items-start justify-between">
                    <div>
                      <span className="text-[10px] font-black uppercase px-2 py-0.5 rounded bg-blue-100 text-blue-800 dark:bg-blue-950/60 dark:text-blue-300">
                        {b.latest_assignment?.status || 'OPERATOR DISPATCHED'}
                      </span>
                      <h4 className="font-bold text-base text-slate-900 dark:text-white mt-1">
                        {b.equipment_details?.title}
                      </h4>
                      <p className="text-xs text-slate-500">
                        Booking #AGR-{b.id} • Operator: <strong className="text-slate-700 dark:text-slate-300">{b.latest_assignment?.operator_name || b.operator_assigned_name}</strong>
                      </p>
                    </div>

                    <button
                      onClick={() => handleOpenLiveTracking(b)}
                      className="px-3 py-1.5 bg-blue-600 hover:bg-blue-700 text-white rounded-xl font-bold text-xs flex items-center gap-1.5 shadow-sm"
                    >
                      <span>Open Full Map 📍</span>
                    </button>
                  </div>

                  <div className="h-48 rounded-xl overflow-hidden border border-slate-200 dark:border-slate-800">
                    <OperatorRouteMap
                      operatorLocation={{
                        latitude: b.latest_assignment?.current_operator_lat,
                        longitude: b.latest_assignment?.current_operator_lng
                      }}
                      pickupLocation={{
                        latitude: b.equipment_details?.location_latitude,
                        longitude: b.equipment_details?.location_longitude,
                        address: b.equipment_details?.address,
                        owner_name: b.equipment_details?.owner_name
                      }}
                      destinationLocation={{
                        latitude: b.farm_latitude,
                        longitude: b.farm_longitude,
                        address: b.farm_address,
                        farmer_name: user?.username
                      }}
                      status={b.latest_assignment?.status || 'EN_ROUTE'}
                      isOnline={true}
                    />
                  </div>

                  <div className="flex items-center justify-between text-xs text-slate-500 pt-1 border-t border-slate-100 dark:border-slate-800">
                    <span>ETA: <strong>~{b.latest_assignment?.estimated_arrival_minutes || 20} mins</strong></span>
                    <span>Distance: <strong>{b.latest_assignment?.estimated_travel_distance_km || 8.5} km</strong></span>
                    <span>📞 {b.latest_assignment?.operator_phone || '+919822011005'}</span>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {/* 4.8 Farmer Notifications Subtab */}
      {activeSubTab === 'notifications' && (
        <div className="space-y-6 animate-fade-in text-xs">
          <div className="flex flex-col sm:flex-row justify-between items-start sm:items-center gap-4 bg-white dark:bg-slate-900 p-6 rounded-2xl border border-slate-200 dark:border-slate-800 shadow-sm">
            <div>
              <h2 className="text-xl sm:text-2xl font-black text-slate-850 dark:text-slate-105 flex items-center gap-2">
                <span>🔔</span> Notifications & Real-Time Alerts
              </h2>
              <p className="text-xs text-slate-450 mt-1">
                Booking updates, owner approvals, payment verification notices, and mission dispatch alerts.
              </p>
            </div>

            <button
              onClick={async () => {
                try {
                  await apiFetch('/api/notifications/', { method: 'PATCH' });
                  setFarmerNotifications(prev => prev.map(n => ({ ...n, is_read: true })));
                } catch (e) {
                  console.warn("Could not mark notifications read:", e);
                }
              }}
              className="px-4 py-2 bg-slate-100 hover:bg-slate-200 dark:bg-slate-800 dark:hover:bg-slate-700 text-slate-700 dark:text-slate-200 rounded-xl font-bold text-xs"
            >
              Mark All as Read
            </button>
          </div>

          {farmerNotifications.length === 0 ? (
            <div className="bg-white dark:bg-slate-900 p-12 rounded-2xl border border-slate-200 dark:border-slate-800 text-center text-slate-400 space-y-2">
              <span className="text-3xl block">📭</span>
              <p className="text-sm font-bold">No Notifications Yet</p>
              <p className="text-xs">You are all caught up! New booking alerts and payment receipts will appear here.</p>
            </div>
          ) : (
            <div className="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 divide-y divide-slate-100 dark:divide-slate-800 overflow-hidden shadow-sm">
              {farmerNotifications.map((notif) => (
                <div
                  key={notif.id}
                  className={`p-4 flex items-start gap-3 transition-colors ${
                    notif.is_read ? 'bg-transparent' : 'bg-emerald-50/50 dark:bg-emerald-950/20'
                  }`}
                >
                  <div className="w-8 h-8 rounded-full bg-emerald-100 dark:bg-emerald-900/40 text-emerald-600 dark:text-emerald-300 flex items-center justify-center font-bold text-sm shrink-0">
                    🌾
                  </div>
                  <div className="flex-1">
                    <p className="text-xs text-slate-800 dark:text-slate-200 font-medium leading-relaxed">
                      {notif.content}
                    </p>
                    <span className="text-[10px] text-slate-400 mt-1 block">
                      {new Date(notif.created_at).toLocaleString()}
                    </span>
                  </div>
                  {!notif.is_read && (
                    <span className="w-2 h-2 rounded-full bg-emerald-500 mt-2 shrink-0"></span>
                  )}
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {/* 4.9 Farmer Farm & Profile Subtab */}
      {activeSubTab === 'profile' && (
        <div className="space-y-6 animate-fade-in text-xs">
          <div className="bg-white dark:bg-slate-900 p-6 rounded-2xl border border-slate-200 dark:border-slate-800 shadow-sm space-y-6">
            <div className="flex items-center gap-4">
              <div className="w-16 h-16 rounded-2xl bg-emerald-600 text-white font-black text-2xl flex items-center justify-center shadow-md">
                {user?.username?.charAt(0).toUpperCase() || 'F'}
              </div>
              <div>
                <h2 className="text-xl font-black text-slate-900 dark:text-white">
                  {user?.first_name ? `${user.first_name} ${user.last_name}` : user?.username}
                </h2>
                <p className="text-xs text-slate-500">
                  Role: <strong className="text-emerald-600 uppercase font-black">{user?.role || 'Farmer'}</strong> • KYC Aadhaar Status: <strong className="text-slate-600 dark:text-slate-300 font-bold">{user?.aadhaar_kyc_status || 'Not recorded'}</strong>
                </p>
                <p className="text-xs text-slate-400 mt-0.5">
                  Email: {user?.email || 'Not provided'} • Phone: {user?.phone_number || 'Not provided'}
                </p>
              </div>
            </div>

            <div className="border-t border-slate-100 dark:border-slate-800 pt-5 space-y-4">
              <h3 className="font-extrabold text-sm text-slate-900 dark:text-white">
                Farm Service Point (current session)
              </h3>
              <p className="text-[10px] text-slate-500">Location is not saved to your profile. It is sent when you request a quote or AI match; a submitted booking stores it on that booking for authorized participants.</p>

              <p className="text-xs text-slate-500">GPS or map selection sends the selected point to OpenStreetMap Nominatim for an approximate address. Search sends your query to that provider. Review the result and add directions; no address is guaranteed. Map tiles are provided by OpenStreetMap contributors.</p>
              <form onSubmit={searchFarmAddress} className="flex gap-2">
                <input value={addressQuery} onChange={e => { cancelLocationLookup(); setAddressResults([]); setAddressQuery(e.target.value); }} maxLength={200} placeholder="Search a farm address" aria-label="Search a farm address" className="flex-1 p-3 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800" />
                <button type="submit" disabled={geocodeLoading} className="px-4 rounded-xl bg-emerald-600 text-white font-bold disabled:opacity-50">Search</button>
              </form>
              {addressResults.length > 0 && <ul className="space-y-1" aria-label="Address search results">{addressResults.map((result, index) => <li key={`${result.latitude}-${result.longitude}-${index}`}><button type="button" className="w-full text-left p-2 rounded-lg hover:bg-slate-100 dark:hover:bg-slate-800" onClick={() => selectFarmPoint(result, result.address)}>{result.address}</button></li>)}</ul>}
              {geocodeLoading && <p role="status" className="text-xs text-slate-500">Looking up address…</p>}
              {geocodeError && <p role="alert" className="text-xs text-amber-700">{geocodeError}</p>}
              {gpsError && <p role="alert" className="text-xs text-amber-700">{gpsError}</p>}
              <div className="h-[420px] rounded-xl overflow-hidden"><MapComponent userLocation={farmerLocation} onLocationChange={selectFarmPoint} radiusKm={searchRadiusKm} /></div>
              <p className="text-xs text-slate-500">Click the map or drag the marker to adjust your farm point.</p>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div>
                  <label htmlFor="farm-address" className="text-[10px] font-bold text-slate-400 uppercase">Farm Address or Service Directions</label>
                  <input
                    id="farm-address"
                    type="text"
                    maxLength={255}
                    value={farmerLocation?.address ?? ''}
                    onChange={(e) => { cancelLocationLookup(); setFarmerLocation(prev => ({ ...prev, address: e.target.value })); }}
                    className="w-full mt-1 p-3 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-slate-900 dark:text-white text-xs font-semibold"
                  />
                </div>

                <div className="grid grid-cols-2 gap-2">
                  <div>
                    <label htmlFor="farm-latitude" className="text-[10px] font-bold text-slate-400 uppercase">Latitude</label>
                    <input
                      id="farm-latitude"
                      type="number"
                      step="0.000001"
                      min="-90"
                      max="90"
                      value={farmerLocation?.latitude ?? ''}
                      onChange={(e) => { cancelLocationLookup(); setFarmerLocation(prev => ({ ...prev, latitude: e.target.value, address: '' })); }}
                      className="w-full mt-1 p-3 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-slate-900 dark:text-white text-xs font-mono font-bold"
                    />
                  </div>
                  <div>
                    <label htmlFor="farm-longitude" className="text-[10px] font-bold text-slate-400 uppercase">Longitude</label>
                    <input
                      id="farm-longitude"
                      type="number"
                      step="0.000001"
                      min="-180"
                      max="180"
                      value={farmerLocation?.longitude ?? ''}
                      onChange={(e) => { cancelLocationLookup(); setFarmerLocation(prev => ({ ...prev, longitude: e.target.value, address: '' })); }}
                      className="w-full mt-1 p-3 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-slate-900 dark:text-white text-xs font-mono font-bold"
                    />
                  </div>
                </div>
              </div>

              <div className="pt-2 flex gap-2 flex-wrap">
                <button type="button" disabled={!hasFarmCoordinates || geocodeLoading} onClick={() => selectFarmPoint({ latitude: farmerLatitude, longitude: farmerLongitude })} className="px-4 py-2 rounded-xl border border-slate-300 disabled:opacity-50">Look up entered coordinates</button>
                <button
                  onClick={requestBrowserGps}
                  disabled={gpsLoading}
                  className="px-4 py-2 bg-blue-600 hover:bg-blue-700 disabled:opacity-50 text-white font-bold rounded-xl text-xs flex items-center gap-1.5 shadow-sm"
                >
                  <MapPin className="w-3.5 h-3.5" />
                  <span>{gpsLoading ? 'Getting browser location...' : 'Use Browser GPS for this session'}</span>
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* AI Recommendation History Tab View */}
      {activeSubTab === 'ai-recs-history' && (
        <div className="space-y-6 animate-fade-in text-xs">
          {/* Back Button */}
          <button
            onClick={() => navigate('/dashboard')}
            className="text-xs font-bold text-slate-450 hover:text-emerald-600 flex items-center gap-1.5 transition-colors"
          >
            <ArrowLeft className="w-4 h-4" /> Back to Machinery Directory
          </button>

          <div className="bg-white dark:bg-slate-900 border border-slate-100 dark:border-slate-800 rounded-2xl p-6 shadow-sm space-y-6">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 border-b border-slate-100 dark:border-slate-800 pb-4">
              <div>
                <h3 className="text-base font-black text-slate-850 dark:text-white flex items-center gap-2">
                  <Sparkles className="w-5 h-5 text-purple-500 animate-pulse" /> AI Recommendation History
                </h3>
                <p className="text-[11px] text-slate-400 mt-1">Review past crop suitability and machine allocation insights recommended by the AI Engine.</p>
              </div>
              <div className="flex items-center gap-2">
                <span className="px-3 py-1 bg-purple-50 dark:bg-purple-950/20 text-purple-600 dark:text-purple-400 rounded-xl font-bold border border-purple-100 dark:border-purple-900/40 text-[10px] uppercase">
                  {aiRecHistory.length} Total Suggestions
                </span>
              </div>
            </div>

            {/* Sub-tabs for All vs Saved */}
            <div className="flex border-b border-slate-100 dark:border-slate-800 pb-px gap-4">
              <button 
                onClick={() => setRecFilterTab('All')}
                className={`px-4 py-2 text-xs font-bold border-b-2 transition-all ${
                  recFilterTab === 'All' 
                    ? 'border-emerald-600 text-emerald-600 dark:text-emerald-400 font-extrabold' 
                    : 'border-transparent text-slate-500 hover:text-slate-700'
                }`}
              >
                All Recommendations
              </button>
              <button 
                onClick={() => setRecFilterTab('Saved')}
                className={`px-4 py-2 text-xs font-bold border-b-2 transition-all ${
                  recFilterTab === 'Saved' 
                    ? 'border-emerald-600 text-emerald-600 dark:text-emerald-400 font-extrabold' 
                    : 'border-transparent text-slate-500 hover:text-slate-750'
                }`}
              >
                Saved Recommendations ({aiRecHistory.filter(r => r.saved).length})
              </button>
            </div>

            {aiRecHistory.filter(r => recFilterTab === 'Saved' ? r.saved : true).length === 0 ? (
              <div className="py-16 text-center space-y-3">
                <div className="w-12 h-12 rounded-full bg-slate-50 dark:bg-slate-800 flex items-center justify-center mx-auto text-slate-450">
                  <Sparkles className="w-6 h-6 text-slate-350" />
                </div>
                <div>
                  <h4 className="font-extrabold text-slate-705 dark:text-slate-300 text-sm">
                    {recFilterTab === 'Saved' ? 'No saved recommendations' : 'No recommendation history found'}
                  </h4>
                  <p className="text-[11px] text-slate-455 mt-1">
                    {recFilterTab === 'Saved' 
                      ? 'Bookmark recommendations from the list to save them here for quick access.' 
                      : 'Use the AI Suitability Advisor widget on the main directory page to generate suggestions.'}
                  </p>
                </div>
              </div>
            ) : (
              <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                {aiRecHistory
                  .filter(r => recFilterTab === 'Saved' ? r.saved : true)
                  .map((rec) => (
                    <div 
                      key={rec.id} 
                      className="p-4 bg-slate-50 dark:bg-slate-950/30 border border-slate-150 dark:border-slate-800/80 rounded-xl flex flex-col justify-between space-y-4 hover:shadow-md transition-all hover:scale-[1.01]"
                    >
                      <div className="space-y-3">
                        <div className="flex justify-between items-start">
                          <div className="flex items-center gap-2">
                            <span className="px-2 py-0.5 bg-emerald-100 dark:bg-emerald-950/40 text-emerald-705 dark:text-emerald-450 rounded font-black text-[9px] uppercase">
                              {rec.crop} Crop
                            </span>
                            <span className="px-2 py-0.5 bg-slate-200 dark:bg-slate-800 text-slate-600 dark:text-slate-300 rounded font-bold text-[9px] uppercase">
                              {rec.task}
                            </span>
                          </div>
                          <span className="text-[10px] text-slate-400 font-mono">
                            {new Date(rec.timestamp).toLocaleDateString()}
                          </span>
                        </div>

                        <div className="space-y-1">
                          <div className="text-[10px] text-slate-400 uppercase font-extrabold tracking-wider">Recommended Equipment</div>
                          <h4 className="font-extrabold text-slate-800 dark:text-slate-100 text-sm flex items-center gap-1.5">
                            <Tractor className="w-4 h-4 text-emerald-600" /> {rec.recommendation}
                          </h4>
                          <p className="text-slate-500 dark:text-slate-400 leading-normal font-medium mt-1">
                            {rec.reason}
                          </p>
                        </div>
                      </div>

                      <div className="border-t border-slate-200/50 dark:border-slate-800/60 pt-3 flex items-center justify-between">
                        <span className="text-[10px] text-purple-650 dark:text-purple-400 font-extrabold flex items-center gap-1">
                          Confidence: <strong>{rec.confidence}%</strong>
                        </span>
                        <div className="flex gap-2">
                          <button
                            onClick={() => toggleSaveAiRec(rec.id)}
                            className={`p-2 rounded-lg border flex items-center justify-center transition-all ${
                              rec.saved 
                                ? 'bg-purple-50 border-purple-300 text-purple-600 dark:bg-purple-950/30 dark:border-purple-900/60' 
                                : 'bg-white dark:bg-slate-900 border-slate-200 dark:border-slate-800 text-slate-450 hover:bg-slate-100 dark:hover:bg-slate-800'
                            }`}
                            title={rec.saved ? "Saved" : "Save Recommendation"}
                          >
                            <Bookmark className={`w-3.5 h-3.5 ${rec.saved ? 'fill-purple-650 text-purple-650' : ''}`} />
                          </button>
                          <button
                            onClick={() => applyAiRecFilter(rec)}
                            className="px-3 py-1.5 bg-emerald-600 hover:bg-emerald-700 text-white rounded-lg font-bold text-[10px] uppercase shadow-sm flex items-center gap-1"
                          >
                            <Filter className="w-3.5 h-3.5" /> Apply Filter
                          </button>
                          <button
                            onClick={() => deleteAiRec(rec.id)}
                            className="p-2 border border-red-200 dark:border-red-950/40 text-red-500 bg-red-50/50 dark:bg-red-950/10 hover:bg-red-100 dark:hover:bg-red-950/30 rounded-lg text-xs font-bold transition-all"
                            title="Delete Record"
                          >
                            ✕
                          </button>
                        </div>
                      </div>
                    </div>
                ))}
              </div>
            )}
          </div>
        </div>
      )}

      {/* Voice Query History Tab View */}
      {activeSubTab === 'voice-queries-history' && (
        <div className="space-y-6 animate-fade-in text-xs">
          {/* Back Button */}
          <button
            onClick={() => navigate('/dashboard')}
            className="text-xs font-bold text-slate-450 hover:text-emerald-600 flex items-center gap-1.5 transition-colors"
          >
            <ArrowLeft className="w-4 h-4" /> Back to Machinery Directory
          </button>

          <div className="bg-white dark:bg-slate-900 border border-slate-100 dark:border-slate-800 rounded-2xl p-6 shadow-sm space-y-6">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 border-b border-slate-100 dark:border-slate-800 pb-4">
              <div>
                <h3 className="text-base font-black text-slate-850 dark:text-white flex items-center gap-2">
                  <Mic className="w-5 h-5 text-amber-500 animate-pulse" /> Voice Query History
                </h3>
                <p className="text-[11px] text-slate-400 mt-1">Review natural language commands processed by the AI voice assistant and their triggered booking actions.</p>
              </div>
              <div className="flex items-center gap-2">
                <span className="px-3 py-1 bg-amber-50 dark:bg-amber-950/20 text-amber-600 dark:text-amber-400 rounded-xl font-bold border border-amber-100 dark:border-amber-900/40 text-[10px] uppercase">
                  {voiceHistory.length} Processed Queries
                </span>
              </div>
            </div>

            {voiceHistory.length === 0 ? (
              <div className="py-16 text-center space-y-3">
                <div className="w-12 h-12 rounded-full bg-slate-50 dark:bg-slate-800 flex items-center justify-center mx-auto text-slate-400">
                  <Mic className="w-6 h-6 text-slate-350" />
                </div>
                <div>
                  <h4 className="font-extrabold text-slate-705 dark:text-slate-300 text-sm">No voice history logs found</h4>
                  <p className="text-[11px] text-slate-455 mt-1">Click the 'Voice Book' button in the navbar to perform searches or book machines with voice commands.</p>
                </div>
              </div>
            ) : (
              <div className="space-y-4">
                {voiceHistory.map((vq) => (
                  <div 
                    key={vq.id} 
                    className="p-4 bg-slate-50 dark:bg-slate-950/30 border border-slate-150 dark:border-slate-800/80 rounded-xl space-y-3 hover:shadow-sm transition-all"
                  >
                    <div className="flex justify-between items-start gap-4 flex-wrap sm:flex-nowrap">
                      <div className="flex items-start gap-3">
                        <div className="w-8 h-8 rounded-full bg-amber-500/10 flex items-center justify-center text-amber-605 dark:text-amber-450 mt-0.5 flex-shrink-0">
                          <Mic className="w-4 h-4" />
                        </div>
                        <div>
                          <div className="text-[10px] text-slate-400 uppercase font-extrabold tracking-wider">User Voice Command</div>
                          <p className="text-slate-805 dark:text-slate-100 font-bold text-sm mt-0.5">
                            "{vq.query}"
                          </p>
                        </div>
                      </div>
                      <div className="text-left sm:text-right flex-shrink-0 w-full sm:w-auto mt-2 sm:mt-0 pl-11 sm:pl-0">
                        <div className="text-[10px] text-slate-400 font-mono">
                          {new Date(vq.timestamp).toLocaleString()}
                        </div>
                        <span className={`inline-block px-2 py-0.5 rounded text-[8px] font-black uppercase mt-1.5 ${
                          vq.status === 'Booking Drafted' 
                            ? 'bg-emerald-100 text-emerald-800 dark:bg-emerald-950/80 dark:text-emerald-400' 
                            : vq.status === 'Filter Applied' 
                            ? 'bg-blue-100 text-blue-800 dark:bg-blue-950/80 dark:text-blue-400' 
                            : 'bg-slate-200 text-slate-700 dark:bg-slate-800 dark:text-slate-300'
                        }`}>
                          {vq.status}
                        </span>
                      </div>
                    </div>

                    <div className="grid grid-cols-1 md:grid-cols-2 gap-4 bg-white dark:bg-slate-900 border border-slate-150 dark:border-slate-800 p-3.5 rounded-lg text-xs leading-normal">
                      <div>
                        <div className="text-[9px] text-slate-400 uppercase font-extrabold tracking-wider">System Parse & Response</div>
                        <p className="text-slate-600 dark:text-slate-300 font-medium mt-1">
                          {vq.response}
                        </p>
                      </div>
                      <div>
                        <div className="text-[9px] text-slate-405 uppercase font-extrabold tracking-wider">Booking Action Triggered</div>
                        <div className="flex items-center gap-1.5 mt-1 font-bold text-slate-700 dark:text-slate-200">
                          <span className="w-2 h-2 rounded-full bg-emerald-500"></span>
                          <span>{vq.actionTriggered}</span>
                        </div>
                      </div>
                    </div>

                    <div className="flex justify-end pt-1">
                      <button
                        onClick={() => deleteVoiceQuery(vq.id)}
                        className="px-2.5 py-1 text-slate-450 hover:text-red-500 rounded border border-transparent hover:border-red-200 dark:hover:border-red-950/40 hover:bg-red-50/50 dark:hover:bg-red-950/10 text-[10px] font-bold transition-all uppercase tracking-wider"
                      >
                        Delete Log
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      )}

      {/* Configure Rental Booking Modal */}
      {bookingListing && (
        <div className="fixed inset-0 bg-slate-900/60 backdrop-blur-sm z-[500] flex items-center justify-center p-4">
          <div className="w-full max-w-lg bg-white dark:bg-slate-900 rounded-2xl shadow-2xl overflow-hidden border border-emerald-100 dark:border-slate-800/80 animate-scale-up">
            <div className="px-5 py-4 border-b border-slate-100 dark:border-slate-800 flex items-center justify-between">
              <h3 className="font-bold text-slate-850 dark:text-slate-100">Configure Rental Booking</h3>
              <button onClick={closeBookingModal} className="text-slate-400 hover:text-slate-650">
                <X className="w-5 h-5" />
              </button>
            </div>

            <form onSubmit={handleConfirmBooking} className="p-6 space-y-4 max-h-[500px] overflow-y-auto no-scrollbar">
              <div className="flex gap-4 items-center border-b border-slate-150 dark:border-slate-800 pb-3">
                <div className="w-[120px] h-[90px] rounded-lg overflow-hidden bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 flex-shrink-0">
                  <img 
                    src={bookingListing.image_url || bookingListing.image || getFallbackImage(bookingListing.category)}
                    alt={bookingListing.title} 
                    onError={(e) => handleImageError(e, bookingListing.category)}
                    style={{ width: '120px', height: '90px', objectFit: 'cover' }}
                    className="w-full h-full object-cover" 
                  />
                </div>
                <div className="space-y-1 text-xs">
                  <h4 className="font-extrabold text-slate-800 dark:text-slate-100">{bookingListing.title}</h4>
                  <p className="text-slate-400">Listed rate: <strong>₹{bookingListing.rental_price_per_hour}/hour</strong>. Final total comes from the server quote.</p>
                  <p className="text-[10px] text-emerald-600 dark:text-emerald-400 uppercase font-black">{bookingListing.category}</p>
                </div>
              </div>

              <FarmLocationPicker location={farmerLocation} onSelect={selectFarmPoint} onGps={requestBrowserGps}
                onAddressChange={(address) => { cancelLocationLookup(); setFarmerLocation(prev => ({ ...prev, address })); }}
                busy={gpsLoading || geocodeLoading} error={gpsError || geocodeError} />

              <div className="grid grid-cols-2 gap-3 text-xs">
                <label className="font-bold">Start Date<input type="date" required value={startDate} onChange={e => setStartDate(e.target.value)} className="w-full p-2.5 rounded-xl border" /></label>
                <label className="font-bold">Start Time<input type="time" step="60" required value={bookingTime} onChange={e => setBookingTime(e.target.value)} className="w-full p-2.5 rounded-xl border" /></label>
              </div>
              {selectedAvailability && <p className="text-xs text-slate-500">{selectedAvailability.available ? 'Selected period is available.' : selectedAvailability.next_available_start ? `${selectedAvailability.status}. Next available: ${new Date(selectedAvailability.next_available_start).toLocaleString()}` : (selectedAvailability.message || 'No reliable next time until return or maintenance is resolved.')}</p>}
              {selectedAvailability && !selectedAvailability.available && selectedAvailability.next_available_start && <button type="button" className="text-xs font-bold underline text-blue-700" onClick={() => {
                const local = localMinuteAtOrAfter(selectedAvailability.next_available_start);
                setStartDate(local.slice(0, 10)); setBookingTime(local.slice(11, 16));
              }}>Use suggested time</button>}
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs">
                <div>
                  <label className="block font-bold text-slate-450 mb-1.5">Farm acreage (acres)</label>
                  <input
                    type="number"
                    min="0.01"
                    max="10000"
                    step="0.01"
                    required
                    value={bookingAcreage}
                    onChange={(e) => setBookingAcreage(e.target.value)}
                    className="w-full p-2.5 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-slate-800 dark:text-slate-100 focus:outline-none"
                  />
                </div>
                <div>
                  <label className="block font-bold text-slate-450 mb-1.5">Farming operation</label>
                  <select
                    value={bookingOperation}
                    onChange={(e) => setBookingOperation(e.target.value)}
                    className="w-full p-2.5 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-slate-800 dark:text-slate-100 focus:outline-none"
                  >
                    <option>Land Preparation</option>
                    <option>Plowing</option>
                    <option>Sowing</option>
                    <option>Harvesting</option>
                    <option>Spraying</option>
                    <option>Soil Preparation</option>
                  </select>
                </div>
              </div>

              <div className="p-3 rounded-xl border border-blue-200 dark:border-blue-900/50 bg-blue-50/60 dark:bg-blue-950/20 text-[10px]">
                <div className="font-bold text-blue-800 dark:text-blue-300">Farm service point used for this quote</div>
                <p className="mt-1 text-slate-600 dark:text-slate-400">{farmerLocation?.address || 'No farm address entered'}</p>
                <p className="mt-1 text-slate-500">{hasFarmCoordinates ? `${farmerLatitude}, ${farmerLongitude}` : 'Coordinates not set'} · This location is sent with the quote and, if submitted, saved on the booking. It is not saved as a Farmer profile location.</p>
              </div>

              {/* Usage Hours Selector */}
              <div className="text-xs">
                <label className="block font-bold text-slate-450 mb-1.5">Booking duration</label>
                <p className="text-[10px] text-slate-400 mb-1">The machine is reserved for this many hours; the server quote determines the amount.</p>
                <input type="number" min="1" max="2160" step="1" required value={usageHours}
                  onChange={(e) => setUsageHours(e.target.value)}
                  className="w-full p-2.5 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-slate-800 dark:text-slate-100 focus:outline-none" />
              </div>

              {/* Delivery Option */}
              <div className="text-xs">
                <label className="block font-bold text-slate-455 mb-2">Delivery Option</label>
                <div className="grid grid-cols-2 gap-3">
                  <button
                    type="button"
                    onClick={() => setDeliveryOption('Pickup')}
                    className={`py-2 rounded-xl font-bold border flex items-center justify-center gap-1.5 transition-all ${
                      deliveryOption === 'Pickup'
                        ? 'bg-emerald-50 border-emerald-500 text-emerald-600 dark:bg-emerald-950/20'
                        : 'bg-white dark:bg-slate-800 border-slate-200 dark:border-slate-700 text-slate-500'
                    }`}
                  >
                    <ShoppingBag className="w-3.5 h-3.5" /> Self-Pickup
                  </button>
                  <button
                    type="button"
                    onClick={() => setDeliveryOption('Delivery')}
                    className={`py-2 rounded-xl font-bold border flex items-center justify-center gap-1.5 transition-all ${
                      deliveryOption === 'Delivery'
                        ? 'bg-emerald-50 border-emerald-500 text-emerald-600 dark:bg-emerald-950/20'
                        : 'bg-white dark:bg-slate-800 border-slate-200 dark:border-slate-700 text-slate-500'
                    }`}
                  >
                    <Truck className="w-3.5 h-3.5" /> Delivery (price in quote)
                  </button>
                </div>
              </div>
              {/* Optional quote discounts, insurance request, and operator assistance */}
              <div className="space-y-3 pt-2 text-xs border-t border-slate-100 dark:border-slate-800">
                <div className="flex items-start gap-2">
                  <input
                    type="checkbox"
                    id="microRentalShared"
                    checked={microRentalShared}
                    onChange={(e) => setMicroRentalShared(e.target.checked)}
                    className="mt-1 accent-emerald-600 rounded"
                  />
                  <div className="flex-1">
                    <label htmlFor="microRentalShared" className="font-bold text-slate-700 dark:text-slate-200 block">
                      Apply cooperative sharing discount
                    </label>
                    <span className="text-[10px] text-slate-450 block leading-tight">The quote applies a 40% rental discount. This does not create a shared booking or split payment with another farmer.</span>
                  </div>
                </div>

                <div className="flex items-start gap-2">
                  <input
                    type="checkbox"
                    id="insuranceOptIn"
                    checked={insuranceOptIn}
                    onChange={(e) => setInsuranceOptIn(e.target.checked)}
                    className="mt-1 accent-emerald-600 rounded"
                  />
                  <div className="flex-1">
                    <label htmlFor="insuranceOptIn" className="font-bold text-slate-700 dark:text-slate-200 block">
                      Request insurance add-on (priced in quote)
                    </label>
                    <span className="text-[10px] text-slate-450 block leading-tight">The quoted insurance fee is not confirmation of a policy or coverage; no insurer/claim integration is connected.</span>
                  </div>
                </div>

                <div className="flex items-start gap-2">
                  <input
                    type="checkbox"
                    id="requiresOperator"
                    checked={requiresOperator}
                    onChange={(e) => setRequiresOperator(e.target.checked)}
                    className="mt-1 accent-emerald-600 rounded"
                  />
                  <div className="flex-1">
                    <label htmlFor="requiresOperator" className="font-bold text-slate-700 dark:text-slate-200 block">
                      Request operator assistance (priced in quote)
                    </label>
                    <span className="text-[10px] text-slate-450 block leading-tight">Operator availability and assignment are subject to the dispatch workflow; this request does not guarantee an operator.</span>
                  </div>
                </div>
              </div>

              {/* Notes */}
              <div className="text-xs">
                <label className="block font-bold text-slate-455 mb-1.5">Special Instructions (Notes)</label>
                <textarea
                  rows={2}
                  value={notes}
                  onChange={(e) => setNotes(e.target.value)}
                  placeholder="Ask for driver details or give field delivery directions..."
                  className="w-full p-2.5 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-slate-800 dark:text-slate-100 focus:outline-none"
                />
              </div>

              <div className="p-4 bg-emerald-50 dark:bg-slate-850 rounded-xl border border-emerald-100 dark:border-slate-800 text-xs space-y-2 text-slate-650 dark:text-slate-300">
                <h4 className="font-extrabold uppercase tracking-wider text-[10px] text-emerald-700 dark:text-emerald-400">Server Price Quote</h4>
                {currentBookingQuoteError && (
                  <p className="text-rose-600 dark:text-rose-400">{currentBookingQuoteError}</p>
                )}
                {!currentBookingQuote && !currentBookingQuoteError && (
                  <p className="text-slate-500">Set the schedule and request a server quote to see the current itemized total.</p>
                )}
                {currentBookingQuote && (
                  <>
                    {!currentBookingQuote.is_available && (
                      <p className="text-amber-700 dark:text-amber-400">{currentBookingQuote.conflict_message || 'This equipment is unavailable for the selected slot.'}</p>
                    )}
                    <div className="flex justify-between"><span>Rental, before adjustments</span><strong>₹{currentBookingQuote.pricing_breakdown?.raw_base_rental}</strong></div>
                    <div className="flex justify-between"><span>Adjusted rental</span><strong>₹{currentBookingQuote.pricing_breakdown?.adjusted_rental}</strong></div>
                    {Number(currentBookingQuote.pricing_breakdown?.operator_charges) > 0 && (
                      <div className="flex justify-between"><span>Operator charge</span><strong>₹{currentBookingQuote.pricing_breakdown.operator_charges}</strong></div>
                    )}
                    {Number(currentBookingQuote.pricing_breakdown?.transport_charges) > 0 && (
                      <div className="flex justify-between"><span>Delivery charge</span><strong>₹{currentBookingQuote.pricing_breakdown.transport_charges}</strong></div>
                    )}
                    {Number(currentBookingQuote.pricing_breakdown?.insurance_charges) > 0 && (
                      <div className="flex justify-between"><span>Insurance add-on fee (coverage unconfirmed)</span><strong>₹{currentBookingQuote.pricing_breakdown.insurance_charges}</strong></div>
                    )}
                    {Number(currentBookingQuote.pricing_breakdown?.total_discounts) > 0 && (
                      <div className="flex justify-between text-emerald-700 dark:text-emerald-400"><span>Discounts</span><strong>-₹{currentBookingQuote.pricing_breakdown.total_discounts}</strong></div>
                    )}
                    <div className="flex justify-between"><span>GST</span><strong>₹{currentBookingQuote.pricing_breakdown?.taxes_amount}</strong></div>
                    <div className="flex justify-between border-t border-slate-200 dark:border-slate-700 pt-2 text-sm font-black">
                      <span>Server-calculated total</span><strong className="text-emerald-700 dark:text-emerald-400">₹{currentBookingQuote.pricing_breakdown?.estimated_total}</strong>
                    </div>
                    <p className="text-[10px] text-slate-500">Quote expires {currentBookingQuote.quote_expires_at ? new Date(currentBookingQuote.quote_expires_at).toLocaleString() : 'soon'}. Changes require a fresh quote.</p>
                    {currentBookingQuote.is_available && (
                      <label className="flex items-start gap-2 border-t border-slate-200 dark:border-slate-700 pt-2 cursor-pointer">
                        <input
                          type="checkbox"
                          checked={acceptedBookingQuoteId === currentBookingQuote.quote_id}
                          onChange={(event) => setAcceptedBookingQuoteId(event.target.checked ? currentBookingQuote.quote_id : '')}
                          className="mt-0.5 accent-emerald-600"
                        />
                        <span>I reviewed and accept this exact server-calculated total. If it changes or expires, I will review it again.</span>
                      </label>
                    )}
                  </>
                )}
                <p className="text-[10px] text-slate-500">Submitting holds the slot for checkout. Full verified payment is required before the owner can review the request; insurance coverage is not guaranteed.</p>
              </div>

              <div className="flex gap-3 pt-2">
                <button
                  type="button"
                  onClick={closeBookingModal}
                  className="flex-1 py-2.5 bg-slate-200 dark:bg-slate-800 text-slate-700 dark:text-slate-200 rounded-xl font-bold text-xs"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={bookingLoading || bookingQuoteLoading || bookingDays <= 0 || !selectedAvailability?.available ||
                    Boolean(currentBookingQuote && !currentBookingQuote.is_available) ||
                    Boolean(currentBookingQuote?.is_available && acceptedBookingQuoteId !== currentBookingQuote.quote_id)}
                  className="flex-1 py-2.5 bg-emerald-600 hover:bg-emerald-700 text-white rounded-xl font-bold text-xs shadow-md disabled:opacity-50"
                >
                  {bookingLoading ? 'Submitting request...' : bookingQuoteLoading ? 'Requesting quote...' : currentBookingQuote?.is_available ? 'Submit booking request' : 'Get server quote'}
                </button>
              </div>
            </form>

          </div>
        </div>
      )}

      {/* 5. Booking Confirmation Receipt Modal */}
      {receiptData && (
        <div className="fixed inset-0 bg-slate-900/60 backdrop-blur-sm z-[600] flex items-center justify-center p-4">
          <div className="w-full max-w-sm bg-white dark:bg-slate-900 rounded-2xl shadow-2xl overflow-hidden border border-emerald-100 dark:border-slate-800/80 animate-scale-up p-6 text-center space-y-4">
            <div className="w-12 h-12 rounded-full bg-emerald-100 dark:bg-emerald-950/20 text-emerald-650 flex items-center justify-center mx-auto shadow-sm animate-pulse-subtle">
              <Check className="w-6 h-6 text-emerald-600" />
            </div>
            
            <div className="space-y-1">
              <h3 className="font-black text-lg text-slate-850 dark:text-white">Booking Confirmation</h3>
              <p className="text-xs text-slate-400">Your rental request has been successfully submitted!</p>
            </div>

            <div className="bg-slate-50 dark:bg-slate-950/40 p-4 rounded-xl border border-slate-100 dark:border-slate-800 text-left text-xs space-y-2 text-slate-500">
              <div className="flex justify-center mb-3">
                <div className="w-[120px] h-[90px] rounded-lg overflow-hidden bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700">
                  <img 
                    src={receiptData.image || receiptData.image_url || getFallbackImage(receiptData.equipmentCategory)}
                    alt={receiptData.equipmentTitle} 
                    onError={(e) => handleImageError(e, receiptData.equipmentCategory)}
                    style={{ width: '120px', height: '90px', objectFit: 'cover' }}
                    className="w-full h-full object-cover" 
                  />
                </div>
              </div>
              <div className="flex justify-between">
                <span>Booking ID:</span>
                <strong className="text-slate-700 dark:text-slate-200">#AGR-{receiptData.bookingId}</strong>
              </div>
              <div className="flex justify-between">
                <span>Equipment ID:</span>
                <strong className="text-slate-700 dark:text-slate-200">#EQ-{receiptData.equipmentId}</strong>
              </div>
              <div className="flex justify-between">
                <span>Equipment:</span>
                <strong className="text-slate-700 dark:text-slate-200">{receiptData.equipmentTitle}</strong>
              </div>
              <div className="flex justify-between">
                <span>Renter (Farmer):</span>
                <strong className="text-slate-700 dark:text-slate-200">{receiptData.farmer}</strong>
              </div>
              <div className="flex justify-between">
                <span>Total Days:</span>
                <strong className="text-slate-700 dark:text-slate-200">{receiptData.days} days</strong>
              </div>
              <div className="flex justify-between">
                <span>Usage Hours:</span>
                <strong className="text-slate-700 dark:text-slate-200">{receiptData.hours} hrs/day</strong>
              </div>
              <div className="flex justify-between">
                <span>Server-quoted total:</span>
                <strong className="text-slate-700 dark:text-slate-200">₹{receiptData.cost}</strong>
              </div>
              <p className="text-[10px] text-slate-500">No payment was collected by submitting this booking request.</p>
              <div className="flex justify-between">
                <span>Booking Status:</span>
                <span className="px-2 py-0.5 rounded bg-amber-50 text-amber-600 dark:bg-amber-950/40 font-bold uppercase tracking-wider text-[9px] border border-amber-100">
                  {receiptData.status}
                </span>
              </div>
            </div>

            <button
              onClick={() => { setReceiptData(null); setActiveSubTab('my-bookings'); }}
              className="w-full py-2.5 bg-emerald-600 hover:bg-emerald-700 text-white rounded-xl font-bold text-xs shadow-md transition-all"
            >
              Track Booking Status
            </button>
          </div>
        </div>
      )}

      {/* Booking summary; this app does not store a blockchain/IPFS audit trail. */}
      {showLedgerBooking && (
        <div className="fixed inset-0 bg-slate-950/70 backdrop-blur-sm z-[600] flex items-center justify-center p-4">
          <div className="w-full max-w-lg bg-slate-900 border border-slate-700 rounded-2xl shadow-2xl overflow-hidden animate-scale-up text-white p-6 space-y-6">
            <div className="flex justify-between items-center border-b border-slate-800 pb-3">
              <div>
                <h3 className="font-bold text-sm text-white uppercase tracking-widest">Booking Record</h3>
                <p className="text-[10px] text-slate-400 font-sans">Booking #{showLedgerBooking.id}</p>
              </div>
              <button
                onClick={() => setShowLedgerBooking(null)}
                className="text-slate-400 hover:text-white text-lg font-bold"
                aria-label="Close booking record"
              >
                ✕
              </button>
            </div>

            <div className="bg-slate-950/60 p-4 rounded-xl border border-slate-800 space-y-2 text-xs">
              <div className="flex justify-between gap-4">
                <span className="text-slate-400">Equipment</span>
                <span className="text-right font-semibold">{showLedgerBooking.equipment_details?.title || 'Equipment'}</span>
              </div>
              <div className="flex justify-between gap-4">
                <span className="text-slate-400">Rental period</span>
                <span className="text-right font-mono">{showLedgerBooking.start_date?.split('T')[0]} to {showLedgerBooking.end_date?.split('T')[0]}</span>
              </div>
              <div className="flex justify-between gap-4">
                <span className="text-slate-400">Booking status</span>
                <span className="text-right font-semibold">{showLedgerBooking.status || 'N/A'}</span>
              </div>
              <div className="flex justify-between gap-4">
                <span className="text-slate-400">Payment status</span>
                <span className="text-right font-semibold">{showLedgerBooking.payment_status || 'Pending'}</span>
              </div>
              <div className="flex justify-between gap-4">
                <span className="text-slate-400">Transaction amount</span>
                <span className="text-right font-semibold">₹{showLedgerBooking.total_cost ?? 'N/A'}</span>
              </div>
              <div className="flex justify-between gap-4">
                <span className="text-slate-400">Insurance add-on</span>
                <span className="text-right font-semibold">{showLedgerBooking.insurance_opt_in ? 'Selected; coverage unconfirmed' : 'Not selected'}</span>
              </div>
              {Number(showLedgerBooking.carbon_saved_kg) > 0 && (
                <div className="flex justify-between gap-4">
                  <span className="text-slate-400">Estimated carbon savings</span>
                  <span className="text-right font-semibold">{Number(showLedgerBooking.carbon_saved_kg).toFixed(1)} kg CO₂</span>
                </div>
              )}
            </div>

            <div className="bg-amber-950/20 border border-amber-500/20 rounded-xl p-3 text-slate-300 text-[10px] font-sans">
              This is an application booking record, not a cryptographically signed agreement. No blockchain, IPFS, escrow custody, or owner payout integration is configured.
            </div>

            <button
              onClick={() => setShowLedgerBooking(null)}
              className="w-full py-2.5 bg-emerald-600 hover:bg-emerald-700 text-white rounded-xl font-bold text-xs shadow-md transition-all uppercase tracking-wider"
            >
              Close Booking Record
            </button>
          </div>
        </div>
      )}

      {/* Live Operator GPS Mission Tracking Modal */}
      {trackingAssignment && (
        <div className="fixed inset-0 bg-slate-950/75 backdrop-blur-sm z-[650] flex items-center justify-center p-3 sm:p-6 animate-fade-in">
          <div className="w-full max-w-4xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-3xl shadow-2xl overflow-hidden flex flex-col max-h-[90vh] animate-scale-up">
            
            {/* Modal Header */}
            <div className="p-4 sm:p-5 bg-gradient-to-r from-blue-700 via-blue-800 to-indigo-900 text-white flex items-center justify-between">
              <div className="flex items-center gap-3">
                <div className="w-10 h-10 rounded-2xl bg-white/15 backdrop-blur-xs flex items-center justify-center text-xl">
                  🚜
                </div>
                <div>
                  <div className="flex items-center gap-2">
                    <span className="text-xs font-black uppercase tracking-wider bg-white/20 px-2.5 py-0.5 rounded-full text-white">
                      Mission Status: {trackingAssignment.status}
                    </span>
                    <span className="text-xs text-blue-200">
                      ETA: ~{trackingAssignment.estimated_arrival_minutes || 20} mins
                    </span>
                  </div>
                  <h3 className="text-base sm:text-lg font-black text-white mt-0.5">
                    Assignment Location Record: {trackingAssignment.machine_title}
                  </h3>
                </div>
              </div>
              <button
                onClick={() => setTrackingAssignment(null)}
                className="w-8 h-8 rounded-xl bg-white/10 hover:bg-white/20 flex items-center justify-center text-white text-base font-bold transition-all"
              >
                ✕
              </button>
            </div>

            {/* Modal Body with OperatorRouteMap */}
            <div className="flex-1 p-4 sm:p-5 overflow-y-auto space-y-4">
              {/* Operator & Waypoints Card */}
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 text-xs">
                <div className="p-3 bg-blue-50/60 dark:bg-blue-950/30 rounded-2xl border border-blue-100 dark:border-blue-900/40">
                  <span className="text-[10px] text-blue-600 dark:text-blue-400 block font-bold uppercase">Assigned Operator</span>
                  <strong className="text-sm text-slate-800 dark:text-white block mt-0.5">{trackingAssignment.operator?.name}</strong>
                  <span className="text-[11px] text-slate-500 block">📞 {trackingAssignment.operator?.phone}</span>
                  <span className="text-[10px] text-amber-500 font-bold block mt-1">★ {trackingAssignment.operator?.rating || 4.8} Certified</span>
                </div>

                <div className="p-3 bg-amber-50/60 dark:bg-amber-950/30 rounded-2xl border border-amber-100 dark:border-amber-900/40">
                  <span className="text-[10px] text-amber-600 dark:text-amber-400 block font-bold uppercase">Machine Pickup Yard</span>
                  <strong className="text-xs text-slate-800 dark:text-white block mt-0.5 truncate">{trackingAssignment.pickup?.owner_name || 'Machine Owner'}</strong>
                  <span className="text-[11px] text-slate-500 block truncate">{trackingAssignment.pickup?.address || 'Owner Farm Location'}</span>
                </div>

                <div className="p-3 bg-emerald-50/60 dark:bg-emerald-950/30 rounded-2xl border border-emerald-100 dark:border-emerald-900/40">
                  <span className="text-[10px] text-emerald-600 dark:text-emerald-400 block font-bold uppercase">Destination Farm Field</span>
                  <strong className="text-xs text-slate-800 dark:text-white block mt-0.5 truncate">{trackingAssignment.destination?.farmer_name || user?.username}</strong>
                  <span className="text-[11px] text-slate-500 block truncate">{trackingAssignment.destination?.address || 'Destination address is not available in this tracking response.'}</span>
                </div>
              </div>

              {/* Map view */}
              <div className="h-[360px] sm:h-[420px] rounded-2xl overflow-hidden border border-slate-200 dark:border-slate-800">
                <OperatorRouteMap
                  operatorLocation={{
                    latitude: trackingAssignment.operator?.current_latitude,
                    longitude: trackingAssignment.operator?.current_longitude
                  }}
                  pickupLocation={trackingAssignment.pickup}
                  destinationLocation={trackingAssignment.destination}
                  status={trackingAssignment.status}
                  isOnline={true}
                />
              </div>

              <div className="p-3 bg-slate-50 dark:bg-slate-800/60 rounded-xl text-xs flex items-center justify-between text-slate-600 dark:text-slate-300">
                <div className="flex items-center gap-2">
                  <span className="w-2.5 h-2.5 rounded-full bg-emerald-500 animate-pulse"></span>
                  <span>Showing the last location reported for this assignment. Use Refresh to request the latest server record; no continuous handset feed is implied.</span>
                </div>
                <button
                  onClick={() => handleOpenLiveTracking({ latest_assignment: { id: trackingAssignment.assignment_id } })}
                  className="px-2.5 py-1 bg-white dark:bg-slate-700 hover:bg-slate-100 border border-slate-200 dark:border-slate-600 rounded-lg text-[10px] font-bold"
                >
                  Refresh GPS
                </button>
              </div>
            </div>

            <div className="p-4 border-t border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950/60 flex justify-end">
              <button
                onClick={() => setTrackingAssignment(null)}
                className="px-5 py-2.5 bg-blue-600 hover:bg-blue-700 text-white rounded-xl font-bold text-xs shadow-md transition-all"
              >
                Close Tracking
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Step 8: Booking Review & Pre-Authorization Modal */}
      <BookingReviewModal
        isOpen={reviewModalOpen}
        onClose={() => setReviewModalOpen(false)}
        matchData={selectedReviewMatch}
        onConfirmBooking={handleConfirmDirectBooking}
        loading={validatingCart}
        apiFetch={apiFetch}
        farmLocation={farmerLocation}
        submissionError={reviewBookingError}
        onClearSubmissionError={() => setReviewBookingError(null)}
      />

      {/* Voice Booking launcher */}
      <VoiceBookingModal
        isOpen={isVoiceOpen}
        onClose={() => setIsVoiceOpen(false)}
        onBookingCreated={loadDashboardData}
        onVoiceParse={(parsedData) => {
          setIsVoiceOpen(false);
          const match = listings.find(l => machineryCategoryMatches(l.category, parsedData.equipment_type) && l.is_available) ||
                        listings.find(l => machineryCategoryMatches(l.category, parsedData.equipment_type)) ||
                        listings[0];
          
          if (match) {
            const requestedStart = new Date(parsedData.booking_date || '');
            const validStart = Number.isFinite(requestedStart.getTime()) ? requestedStart : new Date(Date.now() + 24 * 3600000);
            validStart.setHours(8, 0, 0, 0);
            const toDateInput = (value) => `${value.getFullYear()}-${String(value.getMonth() + 1).padStart(2, '0')}-${String(value.getDate()).padStart(2, '0')}`;
            setStartDate(toDateInput(validStart));
            setBookingAcreage(Number(landSize) > 0 ? Number(landSize) : 2);
            setBookingOperation(taskType || 'Land Preparation');
            setBookingQuoteState({ requestKey: '', data: null, error: '' });
            setAcceptedBookingQuoteId('');
            setNotes(`[Voice Booking Input] Location requested: ${parsedData.location || 'not specified'}.`);
            setBookingListing(match);
          } else {
            alert(`No equipment listed under category: ${parsedData.equipment_type}`);
          }
        }}
      />

    </div>
  );
}
