import React from 'react';
import { getCurrentUser } from '@/lib/auth/session';
import { redirect } from 'next/navigation';
import { getLeaveRequests, createLeaveRequest, approveLeaveRequest, rejectLeaveRequest,
  cancelLeaveRequest, getYearLeaveBalances, saveRemainingLeaveBalances } from '@/lib/services/leave-service';
import { getEmployees } from '@/lib/services/employee-service';
import { Card, Badge } from '@/components/ui';
import { revalidatePath } from 'next/cache';
import { CreateLeaveModal } from '@/components/leave/CreateLeaveModal';
import { LeaveBalancesEditor } from '@/components/leave/LeaveBalancesEditor';
import { LeaveRequestActions } from '@/components/leave/LeaveRequestActions';

function refreshViews() {
  revalidatePath('/leave'); revalidatePath('/attendance'); revalidatePath('/payroll');
  revalidatePath('/employees', 'layout');
}

export default async function LeavePage({ searchParams }: { searchParams: Promise<{ year?: string }> }) {
  const user = await getCurrentUser();
  if (!user) redirect('/login');
  if (user.role === 'SUPERVISOR') redirect('/');
  const params = await searchParams;
  const requestedYear = Number(params.year || new Date().getFullYear());
  const year = Number.isInteger(requestedYear) && requestedYear >= 2000 && requestedYear <= 2100 ? requestedYear : new Date().getFullYear();
  const canManage = ['ADMIN', 'HR'].includes(user.role);
  const [employees, allRequests, balances] = await Promise.all([
    getEmployees(user), getLeaveRequests(user), canManage ? getYearLeaveBalances(user, year) : Promise.resolve([]),
  ]);
  const requests = allRequests.filter((r: any) => r.startDate.slice(0, 4) === String(year));

  async function handleCreate(form: FormData) {
    'use server';
    const actor = await getCurrentUser(); if (!actor) throw new Error('غير مصرح');
    const type = String(form.get('leaveType'));
    if (!['ANNUAL', 'SICK', 'UNPAID'].includes(type)) throw new Error('نوع الإجازة غير صالح.');
    await createLeaveRequest(actor, { employeeId: String(form.get('employeeId')),
      leaveType: type === 'UNPAID' ? undefined : type as 'ANNUAL' | 'SICK', paid: type !== 'UNPAID',
      startDate: String(form.get('startDate')), endDate: String(form.get('endDate')),
      chargeDays: Number(form.get('chargeDays')), reason: String(form.get('reason') || '') });
    await refreshViews();
  }
  async function handleSaveBalances(form: FormData) {
    'use server';
    const actor = await getCurrentUser(); if (!actor) throw new Error('غير مصرح');
    const items = JSON.parse(String(form.get('balances')));
    if (!Array.isArray(items)) throw new Error('قائمة الأرصدة غير صالحة.');
    await saveRemainingLeaveBalances(actor, Number(form.get('year')), items);
    await refreshViews();
  }
  async function handleRequest(id: string, operation: 'approve' | 'reject' | 'cancel') {
    'use server';
    const actor = await getCurrentUser(); if (!actor) throw new Error('غير مصرح');
    if (operation === 'approve') await approveLeaveRequest(actor, id);
    else if (operation === 'reject') await rejectLeaveRequest(actor, id);
    else if (operation === 'cancel') await cancelLeaveRequest(actor, id);
    else throw new Error('العملية غير صالحة.');
    await refreshViews();
  }
  return <div className="space-y-5">
    <div className="flex flex-wrap justify-between items-center gap-3">
      <div><h1 className="text-2xl font-bold text-[#15324F]">إدارة الإجازات والأرصدة</h1>
        <p className="text-slate-600 text-sm mt-1">ترصيد الإجازات السنوية والمرضية وربطها تلقائيًا بالحضور والرواتب</p></div>
      {canManage && <CreateLeaveModal employees={employees} balances={balances} year={year} createLeaveAction={handleCreate} />}
    </div>
    {canManage && <LeaveBalancesEditor rows={balances} year={year} saveAction={handleSaveBalances} />}
    <Card className="p-0 overflow-hidden"><h2 className="px-4 py-3 font-bold">سجل الإجازات — {year}</h2>
      <div className="overflow-x-auto"><table className="w-full text-right text-sm">
        <thead className="bg-slate-50 border-b text-slate-600"><tr>
          {['الموظف', 'من', 'إلى', 'الأيام', 'نوع الإجازة', 'مدفوع / بدون أجر', 'السبب', 'الحالة', 'الإجراءات'].map(label => <th key={label} className="py-3 px-3">{label}</th>)}
        </tr></thead><tbody className="divide-y divide-slate-100">
          {!requests.length && <tr><td colSpan={9} className="p-8 text-center text-slate-400">لا توجد طلبات إجازة لهذه السنة</td></tr>}
          {requests.map((r: any) => <tr key={r.id} className="hover:bg-slate-50">
            <td className="p-3 font-semibold">{r.employeeName}<span className="block text-xs text-slate-400">{r.employeeNo}</span></td>
            <td className="px-3 font-mono">{r.startDate}</td><td className="px-3 font-mono">{r.endDate}</td>
            <td className="px-3 font-mono">{r.chargeDays}</td><td className="px-3">{r.leaveTypeLabel}</td>
            <td className="px-3"><span className="block text-emerald-700">{r.paidDays} يوم مدفوع</span>
              {Number(r.unpaidDays) > 0 && <span className="block text-rose-700">{r.unpaidDays} يوم بدون أجر</span>}</td>
            <td className="px-3 text-slate-600">{r.reason || '-'}</td>
            <td className="px-3"><Badge variant={r.status === 'APPROVED' ? 'approved' : r.status === 'PENDING' ? 'pending' : 'rejected'}>
              {r.status === 'APPROVED' ? 'معتمد' : r.status === 'PENDING' ? 'معلق' : r.status === 'REJECTED' ? 'مرفوض' : 'ملغى'}</Badge></td>
            <td className="p-3">{canManage && <LeaveRequestActions id={r.id} status={r.status} action={handleRequest} />}</td>
          </tr>)}
        </tbody></table></div>
    </Card>
  </div>;
}
