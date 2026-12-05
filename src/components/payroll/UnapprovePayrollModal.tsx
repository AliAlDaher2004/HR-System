'use client';

import { useState } from 'react';
import { Undo2 } from 'lucide-react';
import { Modal } from '@/components/ui/Modal';

export function UnapprovePayrollModal({ payrollId, employeeName, monthPeriod, unapproveAction }: {
  payrollId: string; employeeName: string; monthPeriod: string;
  unapproveAction: (formData: FormData) => Promise<void>;
}) {
  const [open, setOpen] = useState(false);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  async function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (pending) return;
    const data = new FormData(event.currentTarget);
    data.set('payrollId', payrollId);
    setPending(true); setError(null);
    try { await unapproveAction(data); setOpen(false); }
    catch (error: any) { setError(error.message || 'تعذر فك الاعتماد.'); }
    finally { setPending(false); }
  }
  return <>
    <button type="button" onClick={() => { setError(null); setOpen(true); }}
      className="win-btn gap-1 whitespace-nowrap px-2 py-1 text-xs font-semibold text-amber-800 hover:bg-amber-50">
      <Undo2 size={14} />فك الاعتماد
    </button>
    <Modal isOpen={open} onClose={() => { if (!pending) setOpen(false); }} title="فك اعتماد مسير الراتب" maxWidth="sm">
      <div className="whitespace-normal text-sm font-normal">
      <div className="mb-4 rounded-lg border border-amber-200 bg-amber-50 p-3 text-sm text-amber-900">
        <p className="font-semibold">{employeeName} · {monthPeriod}</p>
        <p className="mt-2">سيعود الكشف إلى مسودة لتصحيح الراتب أو الحضور. يجب إعادة اعتماده قبل تأكيد الدفع.</p>
      </div>
      <form onSubmit={submit} className="space-y-4">
        {error && <div role="alert" className="rounded-lg bg-rose-50 p-3 text-sm text-rose-800">{error}</div>}
        <div>
          <label htmlFor={`unapprove-reason-${payrollId}`} className="mb-2 block text-sm font-semibold">سبب فك الاعتماد</label>
          <textarea id={`unapprove-reason-${payrollId}`} name="reason" required minLength={3} maxLength={1000}
            rows={3} disabled={pending} className="win-input w-full" placeholder="وضّح الخطأ المطلوب تصحيحه" />
        </div>
        <div className="flex justify-end gap-2 border-t border-slate-100 pt-4">
          <button type="button" disabled={pending} onClick={() => setOpen(false)} className="win-btn">إلغاء</button>
          <button type="submit" disabled={pending} className="win-btn border-amber-300 bg-amber-50 font-semibold text-amber-900">
            {pending ? 'جارٍ فك الاعتماد...' : 'تأكيد فك الاعتماد'}
          </button>
        </div>
      </form>
      </div>
    </Modal>
  </>;
}
