'use client';
import { useState } from 'react';
import { UserSession } from '@/lib/auth/rbac';
import { Sidebar } from './Sidebar';
import { Header } from './Header';

export function DashboardShell({ user, children }: { user: UserSession; children: React.ReactNode }) {
  const [menuOpen, setMenuOpen] = useState(false);
  return <div className="min-h-screen bg-[#f5f7fb] text-slate-800">
    <a href="#main-content" className="sr-only focus:not-sr-only focus:fixed focus:top-3 focus:right-3 focus:z-50 focus:bg-white focus:p-3">الانتقال إلى المحتوى</a>
    {menuOpen && <button type="button" aria-label="إغلاق قائمة التنقل" className="fixed inset-0 z-30 bg-slate-900/25 lg:hidden no-print" onClick={() => setMenuOpen(false)} />}
    <Sidebar user={user} open={menuOpen} onNavigate={() => setMenuOpen(false)} />
    <div className="app-shell-main min-w-0 lg:mr-60">
      <Header user={user} onMenuToggle={() => setMenuOpen(!menuOpen)} menuOpen={menuOpen} />
      <main id="main-content" className="app-workspace mx-auto max-w-[1800px] p-4 sm:p-6 xl:p-8">{children}</main>
    </div>
  </div>;
}
