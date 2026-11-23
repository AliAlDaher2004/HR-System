'use client';

import React, { useEffect, useState } from 'react';
import { useRouter } from 'next/navigation';
import { parseLeaveNumber } from '@/lib/utils/leave';

export interface LeaveBalanceRow {
  id: string; name: string; employeeNo: string; department: string;
  annual: { id?: string | null; remainingDays: string; usedDays: string };
  sick: { id?: string | null; remainingDays: string; usedDays: string };
}

export function LeaveBalancesEditor({ rows, year, saveAction }: {
  rows: LeaveBalanceRow[]; year: number; saveAction: (form: FormData) => Promise<void>;
}) {
  const router = useRouter();
  const [search, setSearch] = useState('');
  const [edits, setEdits] = useState<Record<string, { annual?: string; sick?: string }>>({});
  const [paste, setPaste] = useState('');
  const [showPaste, setShowPaste] = useState(false);
  const [pending, setPending] = useState(false);
  const [message, setMessage] = useState<{ error?: boolean; text: string } | null>(null);
  useEffect(() => { setEdits({}); }, [rows, year]);

  function applyPaste() {
    try {
      const updates: typeof edits = {};
      const lines = paste.trim().split(/\r?\n/).filter(line => line.trim());
      if (!lines.length) throw new Error('ألصق قائمة الأرصدة أولًا.');
      for (const [index, line] of lines.entries()) {
        const columns = line.split('\t').map(value => value.trim());
        if (columns.length !== 3) throw new Error(`السطر ${index + 1}: المطلوب ثلاثة أعمدة مفصولة بزر Tab.`);
        const employee = rows.find(row => row.employeeNo === columns[0]);
        if (!employee) throw new Error(`السطر ${index + 1}: الرقم الوظيفي ${columns[0]} غير موجود.`);
        if (updates[employee.id]) throw new Error(`الرقم الوظيفي ${columns[0]} مكرر.`);
        const annual = parseLeaveNumber(columns[1]), sick = parseLeaveNumber(columns[2]);
        if (![annual, sick].every(value => Number.isFinite(value) && value >= 0 && value <= 999)) throw new Error(`السطر ${index + 1}: الرصيد غير صالح.`);
        updates[employee.id] = { annual: String(annual), sick: String(sick) };
      }
      setEdits(current => ({ ...current, ...updates }));
      setMessage({ text: `تمت مراجعة ${lines.length} موظف. راجع الأرقام في الجدول ثم اضغط حفظ الأرصدة.` });
      setShowPaste(false);
    } catch (error: any) { setMessage({ error: true, text: error.message }); }
  }

  async function save() {
    setMessage(null);
    try {
      const items = Object.entries(edits).map(([employeeId, values]) => {
        const item: { employeeId: string; annual?: number; sick?: number } = { employeeId };
        for (const key of ['annual', 'sick'] as const) if (values[key] !== undefined) {
          const value = parseLeaveNumber(values[key]!);
          if (!Number.isFinite(value) || value < 0 || value > 999) throw new Error('أدخل رصيدًا صحيحًا في جميع الخانات المعدلة؛ الصفر يعني نفاد الرصيد.');
          item[key] = value;
        }
        return item;
      });
      if (!items.length) return;
      setPending(true);
      const form = new FormData(); form.set('year', String(year)); form.set('balances', JSON.stringify(items));
      await saveAction(form);
      setEdits({}); router.refresh();
      setMessage({ text: `تم حفظ الأرصدة المتبقية لـ ${items.length} موظف بنجاح.` });
    } catch (error: any) { setMessage({ error: true, text: error.message || 'تعذر حفظ الأرصدة.' }); }
    finally { setPending(false); }
  }

  return <section className="win-raised bg-white p-3 space-y-3" aria-label="أرصدة الإجازات">
    <div className="flex flex-wrap justify-between gap-3 items-center">
      <div><h2 className="font-bold text-[#15324F]">أرصدة الإجازات المتبقية — {year}</h2>
        <p className="text-xs text-slate-600 mt-1">أدخل الرصيد المتبقي الحالي لكل موظف. تُراعى الإجازات المسجلة سابقًا حتى لا تُخصم مرتين. لا تُمنح أرصدة افتراضية.</p></div>
      <form action="/leave" method="get" className="flex gap-2 items-center">
        <label htmlFor="balance-year" className="text-sm">السنة</label>
        <input id="balance-year" name="year" type="number" min="2000" max="2100" defaultValue={year} className="border p-1 w-24" />
        <button className="win-btn px-3 py-1" disabled={pending || Object.keys(edits).length > 0}>عرض</button>
      </form>
    </div>
    <div className="flex flex-wrap gap-2 justify-between">
      <input aria-label="البحث في أرصدة الموظفين" value={search} onChange={event => setSearch(event.target.value)} placeholder="بحث بالاسم أو الرقم الوظيفي" className="border rounded px-3 py-2 text-sm w-72" />
      <div className="flex gap-2"><button type="button" className="win-btn px-3 py-1" disabled={pending} onClick={() => setShowPaste(!showPaste)}>لصق أرصدة من جدول</button>
        <button type="button" className="win-btn px-3 py-1 font-bold text-emerald-900" disabled={pending || !Object.keys(edits).length} onClick={save}>
          {pending ? 'جارٍ الحفظ...' : `حفظ الأرصدة${Object.keys(edits).length ? ` (${Object.keys(edits).length})` : ''}`}</button></div>
    </div>
    {message && <p role={message.error ? 'alert' : 'status'} className={`p-2 text-sm rounded ${message.error ? 'bg-rose-50 text-rose-800' : 'bg-emerald-50 text-emerald-800'}`}>{message.text}</p>}
    {showPaste && <div className="bg-slate-50 border p-3 space-y-2 text-sm">
      <p>انسخ الأعمدة بهذا الترتيب وبدون سطر العناوين: <strong>الرقم الوظيفي، الرصيد السنوي المتبقي، الرصيد المرضي المتبقي</strong>. تبقى الأرقام للمراجعة قبل الحفظ.</p>
      <textarea aria-label="الأرصدة المنسوخة" value={paste} onChange={event => setPaste(event.target.value)} rows={5} className="w-full border p-2 font-mono" placeholder={'2026001\t8\t5\n2026002\t12\t3'} />
      <button type="button" className="win-btn px-3 py-1" onClick={applyPaste}>عرض الأرصدة للمراجعة</button>
    </div>}
    <div className="overflow-auto max-h-[480px]"><table className="w-full text-sm text-right">
      <thead className="bg-slate-100 sticky top-0"><tr><th className="p-2">الرقم</th><th>الموظف</th><th>القسم</th><th>المتبقي السنوي (يوم)</th><th>المتبقي المرضي (يوم)</th><th>المستهلك المسجل سنوي / مرضي</th></tr></thead>
      <tbody>{rows.filter(row => !search || `${row.name} ${row.employeeNo}`.includes(search)).map(row => <tr key={row.id} className="border-b">
        <td className="p-2 font-mono">{row.employeeNo}</td><td className="font-semibold">{row.name}</td><td>{row.department}</td>
        {(['annual', 'sick'] as const).map(key => <td key={key} className="p-2"><input type="text" inputMode="decimal" disabled={pending}
          aria-label={`${key === 'annual' ? 'الرصيد السنوي' : 'الرصيد المرضي'} ${row.employeeNo}`}
          value={edits[row.id]?.[key] ?? (row[key].id ? row[key].remainingDays : '')} placeholder="لم يُدخل"
          onChange={event => setEdits(current => ({ ...current, [row.id]: { ...current[row.id], [key]: event.target.value } }))}
          className={`border rounded px-2 py-1 w-28 font-mono ${edits[row.id]?.[key] !== undefined ? 'bg-amber-50 border-amber-400' : ''}`} /></td>)}
        <td className="font-mono text-slate-500">{row.annual.usedDays} / {row.sick.usedDays}</td>
      </tr>)}</tbody>
    </table>{!rows.length && <p className="text-center p-5 text-slate-500">لا يوجد موظفون نشطون.</p>}</div>
    <p className="text-xs text-slate-500">الرصيد المرضي المتاح يُخصم تلقائيًا عند تسجيل الإجازة؛ الجزء الزائد يُسجّل بدون أجر. الإلغاء قبل إقفال الراتب يعيد الرصيد.</p>
  </section>;
}
