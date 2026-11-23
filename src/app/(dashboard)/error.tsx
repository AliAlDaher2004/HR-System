'use client';
export default function DashboardError({ reset }: { reset: () => void }) {
  return <div role="alert" className="surface-card mx-auto max-w-lg p-8 text-center"><h1 className="text-xl font-bold text-slate-800">تعذر تحميل البيانات الآن</h1><p className="my-4 text-sm text-slate-500">تحقق من الاتصال وحاول مرة أخرى. بياناتك المسجلة محفوظة.</p><button onClick={reset} className="win-btn">إعادة المحاولة</button></div>;
}
