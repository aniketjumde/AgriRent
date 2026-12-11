import { useState } from 'react';
import { UserRound } from 'lucide-react';

const formatTime = value => {
  if (!value) return 'Not yet';
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? 'Unavailable' : date.toLocaleString();
};

function ProfilePhoto({ url, name }) {
  const [failed, setFailed] = useState(false);
  return url && !failed
    ? <img src={url} alt={`${name} profile`} onError={() => setFailed(true)} className="h-12 w-12 rounded-full object-cover" referrerPolicy="no-referrer" />
    : <span aria-label="Profile photo unavailable" className="flex h-12 w-12 items-center justify-center rounded-full bg-slate-100 text-slate-400 dark:bg-slate-800"><UserRound className="h-6 w-6" /></span>;
}

export default function OperatorAssignmentDetails({ booking }) {
  const details = booking.operator_assignment_details;
  if (!booking.requires_operator || !details) return null;
  const isAccepted = details.status === 'Accepted';
  const isSearching = details.status === 'Searching for Operator...';
  const prior = ['Rejected', 'Expired', 'No active operator request'].includes(details.status);
  return <section aria-label="Operator Assignment Details" className="mt-3 rounded-xl border border-slate-200 bg-slate-50 p-3 text-xs text-slate-600 dark:border-slate-700 dark:bg-slate-800/40 dark:text-slate-300">
    <div className="flex flex-wrap items-center justify-between gap-2"><h4 className="font-bold text-slate-800 dark:text-slate-100">Operator Assignment Details</h4><strong className={isAccepted ? 'text-emerald-700' : 'text-amber-700'}>{details.status}</strong></div>
    {details.operator_name ? <div className="mt-3 flex items-start gap-3">
      <ProfilePhoto key={details.photo_url || 'empty'} url={details.photo_url} name={details.operator_name} />
      <div className="space-y-1 min-w-0"><p className="font-bold text-slate-800 dark:text-slate-100">{details.operator_name}</p>
        {prior && <p>Previous request recipient; this operator is not currently assigned.</p>}
        {details.status === 'Request Sent' && <p>This is the current operator request; awaiting acceptance.</p>}
        <p>Verification: {details.verification_status || 'Unavailable'}</p>
        <p>Supported machinery: {Array.isArray(details.supported_machinery) && details.supported_machinery.length ? details.supported_machinery.join(', ') : 'Not specified'}</p>
        <p>Request sent: {formatTime(details.requested_at)}</p><p>Accepted: {formatTime(details.accepted_at)}</p>
        {isAccepted ? <p>Contact: {details.phone || 'Phone unavailable'}{details.email ? ` · ${details.email}` : ''}</p> : <p>Contact details available after acceptance.</p>}
      </div>
    </div> : <p className="mt-2">{isSearching ? 'Matching will retry automatically; the requested operator will appear here when an offer is sent.' : details.status === 'Awaiting Owner Approval' ? 'Operator matching starts after the booking is approved.' : 'No active operator request.'}</p>}
  </section>;
}
