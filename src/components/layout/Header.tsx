'use client';
import { useTransition } from 'react';
import { usePathname, useRouter } from 'next/navigation';
import { UserSession } from '@/lib/auth/rbac';
import { Menu, LogOut, RefreshCw, Printer, ChevronLeft } from 'lucide-react';

const pageTitles: Record<string, string> = { '/': 'نظرة عامة', '/attendance': 'الحضور والدوام', '/employees': 'الموظفون',
  '/leave': 'الإجازات والأرصدة', '/payroll': 'مسيرات الرواتب', '/loans': 'السلف والأقساط', '/reports': 'التقارير',
  '/warnings': 'الإنذارات والمخالفات', '/audit': 'سجل العمليات', '/users': 'المستخدمون', '/settings': 'إعدادات الشركة', '/documents': 'الوثائق' };
const roleLabels: Record<string, string> = { ADMIN: 'مدير النظام', HR: 'الموارد البشرية', ACCOUNTANT: 'محاسب', SUPERVISOR: 'مشرف' };

export function Header({ user, onMenuToggle, menuOpen }: { user: UserSession; onMenuToggle?: () => void; menuOpen?: boolean }) {
  const router = useRouter(), pathname = usePathname();
  const [refreshing, startRefresh] = useTransition();
  const title = pageTitles['/' + pathname.split('/')[1]] || pageTitles[pathname] || 'مساحة العمل';
  function logout() {
    document.cookie = 'hr_dev_session_user=; path=/; expires=Thu, 01 Jan 1970 00:00:01 GMT;';
    router.push('/login'); router.refresh();
  }
  return <header className="sticky top-0 z-20 flex h-[76px] items-center justify-between gap-3 border-b border-slate-200/80 bg-white px-4 sm:px-6 xl:px-8 no-print">
    <div className="flex min-w-0 items-center gap-3">
      <button type="button" aria-label="فتح قائمة التنقل" aria-expanded={menuOpen} onClick={onMenuToggle} className="p-2 text-slate-600 lg:hidden"><Menu size={21} /></button>
      <span className="hidden text-xs text-slate-400 sm:block">مساحة العمل</span><ChevronLeft size={14} className="hidden text-slate-300 sm:block" />
      <h2 className="truncate text-sm font-semibold text-slate-800">{title}</h2>
    </div>
    <div className="flex items-center gap-1 sm:gap-3">
      <button type="button" aria-label="تحديث البيانات" title="تحديث البيانات" disabled={refreshing} onClick={() => startRefresh(() => router.refresh())} className="rounded-lg p-2 text-slate-400 hover:bg-slate-50 hover:text-blue-700 disabled:opacity-40"><RefreshCw size={17} className={refreshing ? 'animate-spin' : ''} /></button>
      <button type="button" aria-label="طباعة الشاشة" title="طباعة الشاشة" onClick={() => window.print()} className="hidden rounded-lg p-2 text-slate-400 hover:bg-slate-50 hover:text-blue-700 sm:block"><Printer size={17} /></button>
      <div className="mx-1 h-7 w-px bg-slate-100" />
      <span className="flex h-9 w-9 items-center justify-center rounded-full bg-blue-50 text-sm font-bold text-[#2169A6]">{user.fullName.trim()[0]}</span>
      <div className="hidden min-w-0 sm:block"><p className="max-w-40 truncate text-xs font-semibold text-slate-800">{user.fullName}</p><p className="text-[11px] text-slate-400">{roleLabels[user.role]}</p></div>
      <button type="button" aria-label="تسجيل الخروج" title="تسجيل الخروج" onClick={logout} className="rounded-lg p-2 text-slate-400 hover:bg-rose-50 hover:text-rose-600"><LogOut size={17} /></button>
    </div>
  </header>;
}
