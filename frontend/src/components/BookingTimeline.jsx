import React from 'react';

// Events are server-recorded facts; never infer missing historical milestones.
export default function BookingTimeline({ booking, assignment }) {
  const job = assignment || booking?.latest_assignment;
  const events = [
    ...(booking?.status_events || []).map(e => ({ time: e.recorded_at, label: `Booking: ${e.new_status}`, actor: e.actor_name || e.actor_role })),
    ...(job?.status_history || []).map(e => ({ time: e.recorded_at, label: `Operator: ${e.to_status.replaceAll('_', ' ').toLowerCase()}`, actor: e.actor_name || e.actor_role })),
    ...(booking?.service_verified_at ? [{ time: booking.service_verified_at, label: 'Farmer verified service' }] : []),
    ...(booking?.equipment_returned_at ? [{ time: booking.equipment_returned_at, label: 'Owner confirmed machinery return' }] : []),
  ].filter(e => e.time).sort((a, b) => new Date(a.time) - new Date(b.time));
  if (!events.length) return null;
  return <details className="text-xs text-slate-600 dark:text-slate-300 mt-2">
    <summary className="cursor-pointer font-bold">Recorded timeline</summary>
    <ol className="space-y-1 mt-2">{events.map((event, i) => <li key={`${event.time}-${i}`}>
      <time>{new Date(event.time).toLocaleString()}</time> · {event.label}{event.actor ? ` · ${event.actor}` : ''}
    </li>)}</ol>
  </details>;
}
