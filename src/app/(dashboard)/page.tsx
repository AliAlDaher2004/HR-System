import Link from 'next/link';
import { redirect } from 'next/navigation';
import { Users, CalendarCheck, CalendarDays, Clock3, ArrowLeft, FileCheck2, ShieldCheck, Receipt, UserRoundCheck, Calendar } from 'lucide-react';
import { getCurrentUser } from '@/lib/auth/session';
import { RBAC } from '@/lib/auth/rbac';
import { getDashboardSummary } from '@/lib/services/dashboard-service';
import { getSystemSettings } from '@/lib/services/settings-service';

export default async function DashboardPage() {
  const user = await getCurrentUser(); if (!user) redirect('/login');
  const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Amman', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
  const [stats, settings] = await Promise.all([getDashboardSummary(user, today), user.role === 'ADMIN' ? getSystemSettings() : Promise.resolve(null)]);
  const missing = Math.max(0, stats.active - stats.marked);
  const dateLabel = new Intl.DateTimeFormat('ar-JO', { timeZone: 'Asia/Amman', weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' }).format(new Date());
  const metrics = [
    { label: 'إجمالي الموظفين', value: stats.active, detail: 'موظفون نشطون', icon: Users, color: 'bg-blue-50 text-blue-600' },
    { label: 'الحاضرون اليوم', value: stats.present, detail: `${stats.late} متأخر عن الموعد`, icon: UserRoundCheck, color: 'bg-emerald-50 text-emerald-600' },
    { label: 'في إجازة اليوم', value: stats.leave, detail: 'سنوية ومرضية وبدون أجر', icon: CalendarDays, color: 'bg-violet-50 text-violet-600' },
    { label: 'بانتظار تسجيل الحضور', value: missing, detail: 'استكمل سجل اليوم', icon: Clock3, color: 'bg-amber-50 text-amber-600' },
  ];
  const distribution = [
    { label: 'حاضر في الموعد', value: Math.max(0, stats.present - stats.late), color: 'bg-emerald-500' },
    { label: 'متأخر', value: stats.late, color: 'bg-amber-400' },
    { label: 'غياب', value: stats.absent, color: 'bg-rose-400' },
    { label: 'إجازة', value: stats.leave, color: 'bg-violet-400' },
    { label: 'غير مسجل', value: missing, color: 'bg-slate-200' },
  ];
  const tasks = [
    { label: 'عقود بانتظار التوقيع', count: stats.unsigned, href: '/employees', icon: FileCheck2, color: 'text-blue-600 bg-blue-50' },
    { label: 'موظفون بحاجة لاستكمال الضمان', count: stats.unregistered, href: '/employees', icon: ShieldCheck, color: 'text-amber-600 bg-amber-50' },
    { label: 'فترات تجربة تحتاج المراجعة', count: stats.probationDue, href: '/employees', icon: Users, color: 'text-violet-600 bg-violet-50' },
    { label: 'طلبات إجازة بانتظار الاعتماد', count: stats.pendingLeaves, href: '/leave', icon: CalendarDays, color: 'text-emerald-600 bg-emerald-50' },
  ].filter(item => item.href !== '/leave' || ['ADMIN', 'HR', 'ACCOUNTANT'].includes(user.role));
  return <div className="space-y-7">
    <div className="flex flex-wrap items-end justify-between gap-5">
      <div><div className="mb-2 flex items-center gap-2 text-xs text-slate-400"><Calendar size={14} />{dateLabel}</div>
        <h1 className="page-heading">نظرة عامة</h1><p className="page-description">أهلًا {user.fullName.split(' ')[0]}، إليك ملخص شؤون الموظفين لهذا اليوم.</p></div>
      <Link href="/attendance" prefetch={false} className="inline-flex items-center gap-2 rounded-xl bg-[#2169A6] px-5 py-3 text-sm font-semibold text-white hover:bg-[#195687]"><CalendarCheck size={18} />تسجيل حضور اليوم<ArrowLeft size={16} /></Link>
    </div>
    <div className="grid grid-cols-2 gap-3 xl:grid-cols-4 sm:gap-5">{metrics.map(item => {
      const Icon = item.icon;
      return <div key={item.label} className="surface-card p-4 sm:p-5"><div className="flex items-center justify-between gap-2"><span className="text-xs font-medium text-slate-500">{item.label}</span><span className={`rounded-lg p-2.5 ${item.color}`}><Icon size={19} strokeWidth={1.7} /></span></div>
        <p className="mt-3 text-3xl font-bold tracking-tight text-slate-900">{item.value}</p><p className="mt-2 text-xs text-slate-400">{item.detail}</p></div>;
    })}</div>
    <div className="grid gap-5 xl:grid-cols-5">
      <section className="surface-card p-5 sm:p-6 xl:col-span-3">
        <div className="flex items-center justify-between"><div><h2 className="text-base font-semibold text-slate-900">ملخص الحضور</h2><p className="mt-1 text-xs text-slate-400">حالة الموظفين المسجلة لهذا اليوم</p></div><Link href="/attendance" prefetch={false} className="flex items-center gap-1 text-xs font-medium text-[#2169A6]">عرض السجل<ArrowLeft size={14} /></Link></div>
        <div className="my-7 flex items-end gap-2"><strong className="text-5xl font-bold tracking-tight text-slate-900">{stats.active ? Math.round(stats.present / stats.active * 100) : 0}<span className="text-2xl">%</span></strong><span className="mb-1 text-sm text-slate-400">نسبة الحضور اليوم</span></div>
        <div className="flex h-3 overflow-hidden rounded-full bg-slate-100" aria-label="توزيع حالات الحضور">{distribution.filter(item => item.value > 0).map(item => <div key={item.label} title={`${item.label}: ${item.value}`} className={item.color} style={{ width: `${item.value / Math.max(1, distribution.reduce((sum, d) => sum + d.value, 0)) * 100}%` }} />)}</div>
        <div className="mt-6 grid grid-cols-2 gap-x-8 gap-y-4 sm:grid-cols-3">{distribution.map(item => <div key={item.label} className="flex items-center gap-2"><span className={`h-2 w-2 rounded-full ${item.color}`} /><span className="text-xs text-slate-500">{item.label}</span><strong className="mr-auto text-sm text-slate-800">{item.value}</strong></div>)}</div>
        <div className="mt-7 flex flex-wrap gap-x-6 gap-y-2 border-t border-slate-100 pt-4 text-xs text-slate-400"><span>مثبتون <strong className="mr-1 text-slate-700">{stats.permanent}</strong></span><span>تحت التجربة <strong className="mr-1 text-slate-700">{stats.probationary}</strong></span><span>عمال مياومة <strong className="mr-1 text-slate-700">{stats.daily}</strong></span></div>
      </section>
      <section className="surface-card p-5 sm:p-6 xl:col-span-2"><h2 className="text-base font-semibold text-slate-900">بحاجة إلى متابعتك</h2><p className="mt-1 text-xs text-slate-400">مهام وبيانات لاستكمال إجراءات الموظفين</p>
        <div className="mt-4 divide-y divide-slate-100">{tasks.map(item => {
          const Icon = item.icon;
          return <Link key={item.label} href={item.href} prefetch={false} className="flex items-center gap-3 py-4 hover:text-[#2169A6]"><span className={`rounded-lg p-2 ${item.color}`}><Icon size={17} /></span><span className="text-xs text-slate-600">{item.label}</span><strong className="mr-auto rounded-md bg-slate-50 px-2 py-1 text-xs text-slate-700">{item.count}</strong><ArrowLeft size={13} className="text-slate-300" /></Link>;
        })}</div>
      </section>
    </div>
    {user.role === 'ADMIN' && !settings?.payrollPolicyConfirmed && <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-amber-100 bg-amber-50 p-4 text-sm text-amber-800"><span>سياسة الرواتب بانتظار التأكيد قبل اعتماد الكشوف.</span><Link href="/settings" prefetch={false} className="font-semibold underline">مراجعة الإعدادات</Link></div>}
    <section><h2 className="mb-4 text-base font-semibold text-slate-900">ابدأ مهمة</h2><div className="grid gap-4 md:grid-cols-3">
      {[
        { title: 'إدارة الموظفين', description: 'الملفات والعقود والبيانات الوظيفية', href: '/employees', icon: Users, show: true },
        { title: 'الإجازات والأرصدة', description: 'ترصيد الإجازات ومتابعة الطلبات', href: '/leave', icon: CalendarDays, show: ['ADMIN', 'HR', 'ACCOUNTANT'].includes(user.role) },
        { title: 'مسيرات الرواتب', description: `${stats.payrolls} كشفًا هذا الشهر · ${stats.approvedPayrolls} معتمدًا أو مدفوعًا`, href: '/payroll', icon: Receipt, show: RBAC.canViewFinancials(user.role) },
      ].filter(item => item.show).map(item => { const Icon = item.icon; return <Link key={item.href} href={item.href} prefetch={false} className="surface-card flex items-center gap-4 p-5 hover:border-blue-200"><span className="rounded-xl bg-slate-50 p-3 text-[#2169A6]"><Icon size={21} strokeWidth={1.7} /></span><div><h3 className="text-sm font-semibold text-slate-800">{item.title}</h3><p className="mt-1 text-xs text-slate-400">{item.description}</p></div><ArrowLeft size={17} className="mr-auto text-slate-300" /></Link>; })}
    </div></section>
  </div>;
}
