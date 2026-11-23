'use client';
import { useState } from 'react';
import { useRouter } from 'next/navigation';

export function LeaveRequestActions({ id, status, action }: {
  id: string; status: string; action: (id: string, operation: 'approve' | 'reject' | 'cancel') => Promise<void>;
}) {
  const [pending, setPending] = useState(false), [error, setError] = useState('');
  const router = useRouter();
  async function run(operation: 'approve' | 'reject' | 'cancel') {
    setPending(true); setError('');
    try { await action(id, operation); router.refresh(); }
    catch (err: any) { setError(err.message || 'تعذر تنفيذ العملية.'); }
    finally { setPending(false); }
  }
  return <div className="space-y-1"><div className="flex flex-wrap gap-1">
    {status === 'PENDING' && <><button disabled={pending} className="win-btn px-2 py-1 text-emerald-800" onClick={() => run('approve')}>اعتماد</button>
      <button disabled={pending} className="win-btn px-2 py-1 text-rose-800" onClick={() => run('reject')}>رفض</button></>}
    {['PENDING', 'APPROVED'].includes(status) && <button disabled={pending} className="win-btn px-2 py-1 text-slate-700" onClick={() => run('cancel')}>إلغاء وإعادة الرصيد</button>}
  </div>{error && <p role="alert" className="text-xs text-rose-700 max-w-xs">{error}</p>}</div>;
}
