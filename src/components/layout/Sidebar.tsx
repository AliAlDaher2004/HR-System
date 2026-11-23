'use client';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { UserSession, RBAC } from '@/lib/auth/rbac';
import { LayoutDashboard, Users, CalendarCheck, CalendarDays, Coins, Receipt, BarChart3,
  History, Settings, UserCog, AlertTriangle, X, ShieldCheck } from 'lucide-react';
import { clsx } from 'clsx';

export function Sidebar({ user, open = false, onNavigate }: { user: UserSession; open?: boolean; onNavigate?: () => void }) {
  const pathname = usePathname();
  const groups = [
    { label: 'مساحة العمل', items: [
      { title: 'نظرة عامة', href: '/', icon: LayoutDashboard, show: true },
      { title: 'الموظفون', href: '/employees', icon: Users, show: true },
      { title: 'الحضور والدوام', href: '/attendance', icon: CalendarCheck, show: true },
      { title: 'الإجازات والأرصدة', href: '/leave', icon: CalendarDays, show: ['ADMIN', 'HR', 'ACCOUNTANT'].includes(user.role) },
    ] },
    { label: 'الإدارة والمتابعة', items: [
      { title: 'مسيرات الرواتب', href: '/payroll', icon: Receipt, show: RBAC.canManagePayroll(user.role) },
      { title: 'السلف والأقساط', href: '/loans', icon: Coins, show: RBAC.canManageLoans(user.role) },
      { title: 'الإنذارات والمخالفات', href: '/warnings', icon: AlertTriangle, show: RBAC.canViewWarnings(user.role) },
      { title: 'التقارير', href: '/reports', icon: BarChart3, show: true },
    ] },
    { label: 'إدارة النظام', items: [
      { title: 'سجل العمليات', href: '/audit', icon: History, show: RBAC.canViewAuditLog(user.role) },
      { title: 'المستخدمون والصلاحيات', href: '/users', icon: UserCog, show: RBAC.canManageUsers(user.role) },
      { title: 'إعدادات الشركة', href: '/settings', icon: Settings, show: RBAC.canManageSettings(user.role) },
    ] },
  ];
  return <aside aria-label="التنقل الرئيسي" className={clsx('fixed inset-y-0 right-0 z-40 flex w-60 flex-col border-l border-slate-200 bg-white no-print', open ? 'flex' : 'hidden lg:flex')}>
    <div className="flex h-24 shrink-0 items-center gap-3 px-5">
      <span className="flex h-11 w-11 items-center justify-center rounded-xl bg-[#2169A6] text-lg font-bold text-white">HR</span>
      <div><span className="block text-base font-bold text-[#15324F]">الموارد البشرية</span><span className="text-xs text-slate-400">إدارة أبسط، عمل أوضح</span></div>
      <button type="button" aria-label="إغلاق القائمة" onClick={onNavigate} className="mr-auto text-slate-400 lg:hidden"><X size={20} /></button>
    </div>
    <nav className="flex-1 space-y-6 overflow-y-auto px-3 pb-5">
      {groups.filter(group => group.items.some(item => item.show)).map(group => <div key={group.label}>
        <p className="mb-2 px-3 text-[11px] font-semibold text-slate-400">{group.label}</p>
        <div className="space-y-1">{group.items.filter(item => item.show).map(item => {
          const active = pathname === item.href || (item.href !== '/' && pathname.startsWith(item.href));
          const Icon = item.icon;
          return <Link key={item.href} href={item.href} prefetch={false} onClick={onNavigate} aria-current={active ? 'page' : undefined}
            className={clsx('flex min-h-11 items-center gap-3 rounded-lg px-3 py-2.5 text-[13px]', active ? 'bg-blue-50 font-semibold text-[#2169A6]' : 'text-slate-500 hover:bg-slate-50 hover:text-slate-900')}>
            <Icon size={19} strokeWidth={active ? 2 : 1.7} /><span>{item.title}</span>{active && <span className="mr-auto h-1.5 w-1.5 rounded-full bg-[#2169A6]" />}
          </Link>;
        })}</div>
      </div>)}
    </nav>
    <div className="mx-4 mb-4 flex items-center gap-2 rounded-xl bg-slate-50 p-3 text-xs text-slate-500"><ShieldCheck size={18} className="text-[#2169A6]" /><span>مساحة عمل شركتك</span></div>
  </aside>;
}
