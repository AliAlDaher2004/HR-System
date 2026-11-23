export default function Loading() {
  return <div role="status" aria-label="جارٍ تحميل الشاشة" className="space-y-6">
    <div className="h-8 w-52 rounded-lg bg-slate-200/70" />
    <div className="grid grid-cols-2 gap-4 xl:grid-cols-4">{[1, 2, 3, 4].map(i => <div key={i} className="surface-card h-32 p-5"><div className="h-3 w-24 rounded bg-slate-100" /><div className="mt-6 h-7 w-12 rounded bg-slate-100" /></div>)}</div>
    <div className="surface-card h-72" /><span className="sr-only">جارٍ تحميل البيانات...</span>
  </div>;
}
