import React, { useEffect, useState } from 'react';
import { localMinuteAtOrAfter } from './bookingTime';
import {
  X, ShieldCheck, UserCheck, Calendar, Clock, MapPin, Sparkles, CreditCard, RefreshCw
} from 'lucide-react';

export default function BookingReviewModal({
  isOpen,
  onClose,
  matchData,
  onConfirmBooking,
  loading,
  apiFetch,
  farmLocation, submissionError, onClearSubmissionError
}) {
  const equipment = matchData?.equipment;
  const match_metrics = matchData?.match_metrics;
  const estimated_costs = matchData?.estimated_costs;
  const distance_km = matchData?.distance_km;
  const [suggestedWindow, setSuggestedWindow] = useState(null);
  useEffect(() => { setSuggestedWindow(null); }, [isOpen, matchData]);
  const start_date = suggestedWindow?.start || matchData?.start_date;
  const end_date = suggestedWindow?.end || matchData?.end_date;
  const farming_operation = matchData?.farming_operation;
  const duration_hours = matchData?.duration_hours;
  const acreage = matchData?.acreage;
  const [requiresOperator, setRequiresOperator] = useState(false);
  useEffect(() => { if (isOpen) setRequiresOperator(Boolean(matchData?.requires_operator)); }, [isOpen, matchData]);

  const [deliveryOption, setDeliveryOption] = useState('Pickup');
  const [insuranceOptIn, setInsuranceOptIn] = useState(false);
  const [acceptedQuoteId, setAcceptedQuoteId] = useState('');
  const [quoteState, setQuoteState] = useState({ requestKey: '', data: null, error: '' });
  const [quoteVersion, setQuoteVersion] = useState(0);
  const [expiredQuoteNotice, setExpiredQuoteNotice] = useState('');

  const farmerLat = Number(farmLocation?.latitude);
  const farmerLng = Number(farmLocation?.longitude);
  const farmAddress = String(farmLocation?.address || '').trim();
  const hasFarmCoordinates = farmLocation?.latitude !== null && farmLocation?.latitude !== undefined && String(farmLocation.latitude).trim() !== '' &&
    farmLocation?.longitude !== null && farmLocation?.longitude !== undefined && String(farmLocation.longitude).trim() !== '';
  const start = new Date(start_date);
  const end = new Date(end_date);
  let quoteInputError = '';
  let quoteRequestBody = null;

  if (isOpen && matchData && equipment?.id && apiFetch) {
    if (!hasFarmCoordinates || !Number.isFinite(farmerLat) || farmerLat < -90 || farmerLat > 90 ||
        !Number.isFinite(farmerLng) || farmerLng < -180 || farmerLng > 180) {
      quoteInputError = 'Set a valid farm location before requesting a booking quote.';
    } else if ((deliveryOption === 'Delivery' || requiresOperator) && !farmAddress) {
      quoteInputError = 'Add your farm address before requesting delivery or an operator.';
    } else if (!Number.isFinite(start.getTime()) || !Number.isFinite(end.getTime()) || end <= start) {
      quoteInputError = 'Choose a valid future booking schedule before requesting a quote.';
    } else {
      const actualDuration = Math.round(((end.getTime() - start.getTime()) / 3600000) * 100) / 100;
      quoteRequestBody = {
        equipment_id: equipment.id,
        start_date: start.toISOString(),
        end_date: end.toISOString(),
        rental_type: 'hourly',
        duration: actualDuration,
        acreage: acreage || 2,
        farming_operation: farming_operation || 'Land Preparation',
        requires_operator: requiresOperator,
        delivery_option: deliveryOption,
        insurance_opt_in: insuranceOptIn,
        micro_rental_shared: false,
        farmer_lat: farmerLat,
        farmer_lng: farmerLng,
        farm_address: farmAddress
      };
    }
  }

  const quoteRequestKey = quoteRequestBody
    ? JSON.stringify({ requestBody: quoteRequestBody, version: quoteVersion })
    : '';
  const currentQuoteState = quoteState.requestKey === quoteRequestKey ? quoteState : null;
  const quoteData = currentQuoteState?.data || null;
  const quoteLoading = Boolean(quoteRequestKey && !currentQuoteState);
  const quoteError = submissionError?.message || quoteInputError || currentQuoteState?.error || expiredQuoteNotice;
  const suggestedStart = submissionError ? submissionError.next_available_start : (!quoteData?.is_available ? quoteData?.next_available_start : null);
  const useSuggestedTime = () => {
    const next = new Date(localMinuteAtOrAfter(suggestedStart));
    const duration = end.getTime() - start.getTime();
    setSuggestedWindow({ start: next.toISOString(), end: new Date(next.getTime() + duration).toISOString() });
    setAcceptedQuoteId('');
    onClearSubmissionError?.();
  };

  useEffect(() => {
    if (!quoteRequestKey || !apiFetch) return undefined;
    let active = true;
    const { requestBody } = JSON.parse(quoteRequestKey);
    apiFetch('/api/pricing/quote/', {
      method: 'POST',
      body: JSON.stringify(requestBody)
    }).then((quote) => {
      if (!active) return;
      setQuoteState({
        requestKey: quoteRequestKey,
        data: quote,
        error: quote?.is_available ? '' : quote?.conflict_message || 'This equipment is unavailable for the selected dates.'
      });
      setExpiredQuoteNotice('');
    }).catch((error) => {
      if (active) setQuoteState({ requestKey: quoteRequestKey, data: null, error: error.message || 'The server could not validate this quote.' });
    });

    return () => { active = false; };
  }, [apiFetch, quoteRequestKey]);

  const breakdown = quoteData?.pricing_breakdown || {};
  const baseRate = Number(breakdown.raw_base_rental ?? estimated_costs?.base_rental ?? 0);
  const opCharge = Number(breakdown.operator_charges ?? (requiresOperator ? estimated_costs?.operator_charges ?? 0 : 0));
  const transportCharge = Number(breakdown.transport_charges ?? (deliveryOption === 'Delivery' ? estimated_costs?.transport_charges ?? 0 : 0));
  const insuranceCharge = Number(breakdown.insurance_charges ?? (insuranceOptIn ? 150 : 0));
  const tax = Number(breakdown.taxes_amount ?? Math.round((baseRate + opCharge + transportCharge + insuranceCharge) * 0.05));
  const finalTotal = Number(breakdown.estimated_total ?? (baseRate + opCharge + transportCharge + insuranceCharge + tax));
  const handleClose = () => {
    setAcceptedQuoteId('');
    onClose();
  };

  const handleProceed = () => {
    if (!quoteData?.quote_id || !quoteData.is_available || acceptedQuoteId !== quoteData.quote_id) return;
    const quoteExpired = Boolean(quoteData?.quote_expires_at && new Date(quoteData.quote_expires_at).getTime() <= Date.now());
    if (quoteExpired) {
      setExpiredQuoteNotice('Quote expired. Requesting a fresh quote; review the updated price before confirming.');
      setQuoteVersion(version => version + 1);
      return;
    }
    setAcceptedQuoteId('');
    onConfirmBooking({
      quote_id: quoteData.quote_id,
      equipment_id: equipment.id,
      start_date: quoteData.start_date || start_date,
      end_date: quoteData.end_date || end_date,
      rental_type: quoteData.rental_type || 'hourly',
      duration: Number(quoteData.duration || duration_hours || 4),
      acreage: quoteData.acreage ?? acreage ?? 2,
      farming_operation: quoteData.farming_operation || farming_operation || 'Land Preparation',
      delivery_option: deliveryOption,
      requires_operator: requiresOperator,
      selected_operator_profile: null,
      operator_id: null,
      insurance_opt_in: insuranceOptIn,
      micro_rental_shared: false,
      farmer_lat: Number(quoteData.farmer_location?.latitude ?? farmLocation?.latitude),
      farmer_lng: Number(quoteData.farmer_location?.longitude ?? farmLocation?.longitude),
      farm_address: String(farmLocation?.address || '').trim(),
      item_total: finalTotal,
      notes: `AI Match Score: ${match_metrics?.overall_score || 85}% | Operation: ${farming_operation || 'Fieldwork'}`
    });
  };

  if (!isOpen || !matchData) return null;

  return (
    <div className="fixed inset-0 z-[150] flex items-center justify-center p-4 bg-slate-950/70 backdrop-blur-sm animate-fade-in">
      <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-3xl max-w-2xl w-full max-h-[92vh] flex flex-col shadow-2xl overflow-hidden">
        
        {/* Modal Header */}
        <div className="p-5 border-b border-slate-100 dark:border-slate-800 flex items-center justify-between bg-emerald-50/50 dark:bg-emerald-950/20">
          <div className="flex items-center gap-3">
            <div className="w-10 h-10 rounded-2xl bg-emerald-600 text-white flex items-center justify-center shadow-md">
              <Sparkles className="w-5 h-5 text-amber-300" />
            </div>
            <div>
              <span className="text-[10px] uppercase tracking-wider font-extrabold text-emerald-700 dark:text-emerald-400">
                Step 8: Booking Review & Pre-Authorization
              </span>
              <h2 className="text-base font-black text-slate-800 dark:text-white">
                Review Equipment, Operator Request & Quote
              </h2>
            </div>
          </div>
          <button
            onClick={handleClose}
            className="p-2 rounded-xl text-slate-400 hover:text-slate-600 dark:hover:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 transition-all"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Scrollable Body */}
        <div className="p-6 overflow-y-auto space-y-6 text-xs text-slate-700 dark:text-slate-300">
          
          {/* Match Score & Suitability Ribbon */}
          <div className="p-4 rounded-2xl bg-emerald-50 dark:bg-slate-850 border border-emerald-200 dark:border-emerald-900/40 flex items-center justify-between">
            <div>
              <span className="text-[10px] font-extrabold text-slate-400 uppercase tracking-wider">AI Suitability Score</span>
              <div className="text-xl font-black text-emerald-600 dark:text-emerald-400 flex items-center gap-2">
                <span>{match_metrics?.overall_score || 88}%</span>
                <span className="text-xs px-2.5 py-0.5 rounded-full bg-emerald-200 dark:bg-emerald-900 text-emerald-800 dark:text-emerald-200 font-bold">
                  {match_metrics?.suitability_label || 'High Match'}
                </span>
              </div>
            </div>
            <div className="text-right">
              <span className="text-[10px] text-slate-400 block font-bold">Proximity to Farm</span>
              <strong className="text-sm text-slate-800 dark:text-white">{distance_km} km</strong>
            </div>
          </div>

          {/* Selected Equipment Card */}
          <div className="p-4 rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900/60 space-y-3">
            <h3 className="font-extrabold text-slate-900 dark:text-white text-sm flex items-center gap-2">
              <ShieldCheck className="w-4 h-4 text-emerald-600" />
              Machine & Owner Verification
            </h3>
            <div className="flex gap-4 items-center">
              <img 
                src={equipment.image_url || "https://images.unsplash.com/photo-1592878904946-b3cd8ae243d0?auto=format&fit=crop&q=80&w=600"} 
                alt={equipment.title}
                className="w-20 h-20 rounded-xl object-cover border border-slate-200 dark:border-slate-800"
              />
              <div className="space-y-1 flex-1">
                <div className="font-bold text-sm text-slate-900 dark:text-white">{equipment.title}</div>
                <div className="text-slate-500">Category: <strong className="text-slate-700 dark:text-slate-300">{equipment.category}</strong></div>
                <div className="text-slate-500">Rate: <strong className="text-emerald-600 font-bold">₹{equipment.rental_price_per_hour}/hr</strong></div>
                <div className="text-slate-400 text-[11px]">Owner: {equipment.owner?.username} (Trust Score: {equipment.owner?.reliability_score || 4.8}★)</div>
              </div>
            </div>
          </div>

          {/* Proposed Operator Card */}
          <div className="p-4 rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900/60 space-y-2">
            <h3 className="font-extrabold text-slate-900 dark:text-white text-sm flex items-center gap-2">
              <UserCheck className="w-4 h-4 text-blue-600" />
              Operator dispatch
            </h3>
            <label className="flex items-center gap-2 text-xs">
              <input type="checkbox" checked={requiresOperator} onChange={e => setRequiresOperator(e.target.checked)} />
              Request a trained operator
            </label>
            <p className="text-xs text-slate-500">{requiresOperator ? 'After full payment and Owner approval, the nearest eligible operator is offered the job automatically and must accept. Dispatch retries if none is available.' : 'Self-drive reservation.'}</p>
          </div>

          {/* Schedule & Fulfillment Preferences */}
          <div className="grid grid-cols-2 gap-4">
            <div className="p-3.5 rounded-xl border border-slate-200 dark:border-slate-800 space-y-1">
              <span className="text-slate-400 block font-bold text-[10px]">SCHEDULE WINDOW</span>
              <div className="font-bold text-slate-800 dark:text-white flex items-center gap-1.5">
                <Calendar className="w-3.5 h-3.5 text-emerald-600" />
                {start_date ? new Date(start_date).toLocaleString() : 'Not selected'}
              </div>
              <div className="text-slate-500 text-[11px] flex items-center gap-1.5">
                <Clock className="w-3.5 h-3.5 text-slate-400" />
                Duration: {duration_hours || 4.0} Hours
              </div>
            </div>

            <div className="p-3.5 rounded-xl border border-slate-200 dark:border-slate-800 space-y-2">
              <span className="text-slate-400 block font-bold text-[10px]">DELIVERY MODE</span>
              <div className="flex gap-2">
                <button
                  type="button"
                  onClick={() => setDeliveryOption('Pickup')}
                  className={`flex-1 py-1.5 px-2 rounded-lg font-bold text-center border transition-all ${deliveryOption === 'Pickup' ? 'bg-emerald-600 text-white border-emerald-600' : 'bg-slate-100 dark:bg-slate-800 border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-300'}`}
                >
                  Pickup
                </button>
                <button
                  type="button"
                  onClick={() => setDeliveryOption('Delivery')}
                  className={`flex-1 py-1.5 px-2 rounded-lg font-bold text-center border transition-all ${deliveryOption === 'Delivery' ? 'bg-emerald-600 text-white border-emerald-600' : 'bg-slate-100 dark:bg-slate-800 border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-300'}`}
                >
                  Delivery
                </button>
              </div>
            </div>
          </div>

          <div className="p-3 rounded-xl border border-blue-200 dark:border-blue-900/50 bg-blue-50/60 dark:bg-blue-950/20">
            <div className="font-bold text-blue-800 dark:text-blue-300 flex items-center gap-1.5"><MapPin className="w-3.5 h-3.5" /> Farm service location</div>
            <p className="mt-1 text-slate-600 dark:text-slate-400">{farmLocation?.address || 'Farm address not set'}</p>
            <p className="mt-1 text-[10px] text-slate-500">{farmLocation?.latitude ?? '—'}, {farmLocation?.longitude ?? '—'} · Used for the validated delivery route and operator match.</p>
          </div>

          {quoteError && (
            <div className="p-3 rounded-xl bg-amber-50 dark:bg-amber-950/30 border border-amber-200 dark:border-amber-900 text-xs text-amber-800 dark:text-amber-300">
              {quoteError}
              {suggestedStart && <div className="mt-1">Next available: {new Date(suggestedStart).toLocaleString()}{' '}
                <button type="button" className="underline font-bold" onClick={useSuggestedTime}>Use suggested time</button>
              </div>}
              {!suggestedStart && (submissionError || (quoteData && !quoteData.is_available)) && <p className="mt-1">No reliable next time is available yet. Please choose another machine or check again later.</p>}
              {submissionError && !suggestedStart && <button type="button" className="block mt-1 underline font-bold" onClick={() => { onClearSubmissionError?.(); setQuoteVersion(v => v + 1); }}>Refresh availability</button>}
            </div>
          )}
          {quoteData?.quote_expires_at && (
            <p className="text-[10px] text-slate-500">
              Server quote expires {new Date(quoteData.quote_expires_at).toLocaleTimeString()}.
              {quoteLoading ? ' Refreshing price…' : ' Booking submission revalidates this quote.'}
            </p>
          )}

          {/* Insurance Protection Toggle */}
          <label className="flex items-center justify-between p-3.5 rounded-xl border border-purple-200 dark:border-purple-900/40 bg-purple-50/40 dark:bg-purple-950/20 cursor-pointer">
            <div>
              <span className="font-bold text-slate-800 dark:text-white block">Optional Equipment Insurance</span>
              <span className="text-slate-500 text-[11px]">Insurance fee; coverage is subject to a separate policy confirmation.</span>
            </div>
            <input 
              type="checkbox"
              checked={insuranceOptIn}
              onChange={(e) => setInsuranceOptIn(e.target.checked)}
              className="w-4 h-4 text-purple-600 rounded"
            />
          </label>

          {/* Itemized Price Breakdown Card */}
          <div className="p-4 rounded-2xl bg-slate-50 dark:bg-slate-950/60 border border-slate-200 dark:border-slate-800 space-y-2">
            <div className="flex justify-between text-slate-500">
              <span>Machinery Base Rental:</span>
              <span className="font-semibold">₹{baseRate}</span>
            </div>
            {opCharge > 0 && (
              <div className="flex justify-between text-slate-500">
                <span>Operator Wages:</span>
                <span className="font-semibold">₹{opCharge}</span>
              </div>
            )}
            {transportCharge > 0 && (
              <div className="flex justify-between text-slate-500">
                <span>Distance Logistics Fee:</span>
                <span className="font-semibold">₹{transportCharge}</span>
              </div>
            )}
            {insuranceCharge > 0 && (
              <div className="flex justify-between text-slate-500">
                <span>Protection Insurance:</span>
                <span className="font-semibold">₹{insuranceCharge}</span>
              </div>
            )}
            <div className="flex justify-between text-slate-500">
              <span>GST Tax (5%):</span>
              <span className="font-semibold">₹{tax}</span>
            </div>
            <div className="flex justify-between items-center text-sm font-black text-slate-900 dark:text-white pt-2 border-t border-slate-200 dark:border-slate-800">
              <span>{quoteData ? 'Server-quoted total:' : 'Estimated total:'}</span>
              <span className="text-base text-emerald-600 dark:text-emerald-400">₹{finalTotal}</span>
            </div>
          </div>

          {/* Explicit consent to this exact, current quote */}
          <label className="flex items-start gap-2.5 cursor-pointer pt-1">
            <input
              type="checkbox"
              checked={Boolean(quoteData?.quote_id && acceptedQuoteId === quoteData.quote_id)}
              onChange={(event) => setAcceptedQuoteId(event.target.checked ? quoteData?.quote_id || '' : '')}
              disabled={Boolean(submissionError) || !quoteData?.quote_id || !quoteData?.is_available || quoteLoading}
              className="w-4 h-4 mt-0.5 text-emerald-600 rounded"
            />
            <span className="text-[11px] text-slate-500 leading-tight">
              I reviewed and accept this exact server-calculated total of ₹{finalTotal} for the displayed schedule. A changed or expired quote requires my review again. This temporarily reserves the slot; full payment is required before Owner approval. It does not collect payment or confirm insurance coverage, and operator assignment depends on dispatch availability.
            </span>
          </label>
        </div>

        {/* Modal Footer Actions */}
        <div className="p-5 border-t border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 flex items-center gap-3">
          <button
            onClick={handleClose}
            className="px-5 py-3 rounded-xl border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-300 font-bold hover:bg-slate-100 dark:hover:bg-slate-800 transition-all text-xs"
          >
            Back & Edit
          </button>
          <button
            onClick={handleProceed}
            disabled={loading || Boolean(submissionError) || quoteLoading || !quoteData?.quote_id || !quoteData?.is_available || acceptedQuoteId !== quoteData?.quote_id}
            className="flex-1 py-3 px-6 bg-emerald-600 hover:bg-emerald-700 disabled:bg-slate-400 text-white rounded-xl font-black text-xs sm:text-sm flex items-center justify-center gap-2 shadow-lg transition-all"
          >
            {loading || quoteLoading ? <RefreshCw className="w-4 h-4 animate-spin" /> : <CreditCard className="w-4 h-4" />}
            <span>Confirm & Submit Booking Request</span>
          </button>
        </div>

      </div>
    </div>
  );
}
