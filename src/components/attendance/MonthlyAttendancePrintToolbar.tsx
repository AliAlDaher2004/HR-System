'use client';

import { useEffect, useRef } from 'react';
import Link from 'next/link';
import { Printer } from 'lucide-react';

export function MonthlyAttendancePrintToolbar({ month, shift, department, departments, autoPrint }: {
  month: string; shift: string; department: string; departments: string[]; autoPrint: boolean;
}) {
  const printed = useRef(false);
  useEffect(() => {
    if (!autoPrint || printed.current) return;
    let cancelled = false, firstFrame = 0, secondFrame = 0;
    const printWhenReady = () => {
      void document.fonts.ready.then(() => {
        if (cancelled) return;
        firstFrame = requestAnimationFrame(() => {
          secondFrame = requestAnimationFrame(() => {
            if (!cancelled && !printed.current) { printed.current = true; window.print(); }
          });
        });
      });
    };
    // A streamed monthly response can hydrate this toolbar before the last day
    // arrives. Wait for the whole document as well as its fonts before printing.
    if (document.readyState === 'complete') printWhenReady();
    else window.addEventListener('load', printWhenReady, { once: true });
    return () => {
      cancelled = true;
      window.removeEventListener('load', printWhenReady);
      cancelAnimationFrame(firstFrame); cancelAnimationFrame(secondFrame);
    };
  }, [autoPrint]);
  return <div className="no-print mb-5 space-y-3 rounded-xl border border-slate-200 bg-white p-4">
    <div className="flex flex-wrap items-center justify-between gap-3">
      <div><h1 className="text-lg font-bold">كشوف الحضور والغياب للشهر كاملًا</h1>
        <p className="text-sm text-slate-500">كل الأيام بالترتيب في عملية طباعة واحدة. غير المسجل يظل موضحًا دون احتسابه غيابًا.</p></div>
      <Link href={`/attendance?date=${month}-01`} className="win-btn">العودة للحضور</Link>
    </div>
    <form action="/attendance/print/month" className="flex flex-wrap items-end gap-3">
      <label className="text-xs font-semibold">الشهر<input type="month" name="month" defaultValue={month} required min="1900-01" max="2199-12" className="win-input mt-1 block" /></label>
      <label className="text-xs font-semibold">الوردية<select name="shift" defaultValue={shift} className="win-input mt-1 block">
        <option value="ALL">جميع الورديات</option><option value="MORNING">الصباحية</option><option value="EVENING">المسائية</option>
      </select></label>
      <label className="text-xs font-semibold">القسم<select name="department" defaultValue={department} className="win-input mt-1 block">
        <option value="">جميع الأقسام</option>{departments.map(name => <option key={name} value={name}>{name}</option>)}
      </select></label>
      <button className="win-btn" type="submit">عرض الكشوف</button>
      <button className="win-btn" type="submit" name="autoprint" value="1"><Printer size={16} />طباعة الشهر دفعة واحدة</button>
      <button className="win-btn" type="button" onClick={() => window.print()}>إعادة الطباعة</button>
    </form>
  </div>;
}
