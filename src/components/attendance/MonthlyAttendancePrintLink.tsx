'use client';

import { useState } from 'react';
import { Printer } from 'lucide-react';

export function MonthlyAttendancePrintLink({ defaultMonth }: { defaultMonth: string }) {
  const [month, setMonth] = useState(defaultMonth);
  return <form action="/attendance/print/month" method="get" target="_blank" className="flex flex-wrap items-end gap-2">
    <input type="hidden" name="autoprint" value="1" />
    <label className="flex flex-col gap-1 text-xs font-semibold text-slate-600">
      شهر كشف الحضور
      <input type="month" name="month" value={month} required min="1900-01" max="2199-12"
        onChange={event => setMonth(event.target.value)} className="win-input w-40" />
    </label>
    <button type="submit" disabled={!month} className="win-btn"><Printer size={16} />طباعة الشهر كاملًا</button>
  </form>;
}
