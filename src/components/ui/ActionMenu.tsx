'use client';
import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { ChevronDown, MoreHorizontal } from 'lucide-react';

export interface ActionMenuItem { label: string; description?: string; onSelect: () => void; danger?: boolean; disabled?: boolean }
export function ActionMenu({ label, items, disabled, compact = false }: {
  label: string; items: ActionMenuItem[]; disabled?: boolean; compact?: boolean;
}) {
  const [position, setPosition] = useState<{ top: number; left: number } | null>(null);
  const trigger = useRef<HTMLButtonElement>(null), menu = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!position) return;
    function outside(event: PointerEvent) {
      if (!menu.current?.contains(event.target as Node) && !trigger.current?.contains(event.target as Node)) setPosition(null);
    }
    function escape(event: KeyboardEvent) { if (event.key === 'Escape') { setPosition(null); trigger.current?.focus(); } }
    function close() { setPosition(null); }
    document.addEventListener('pointerdown', outside); document.addEventListener('keydown', escape);
    window.addEventListener('resize', close); window.addEventListener('scroll', close, true);
    menu.current?.querySelector<HTMLButtonElement>('button:not(:disabled)')?.focus();
    return () => { document.removeEventListener('pointerdown', outside); document.removeEventListener('keydown', escape);
      window.removeEventListener('resize', close); window.removeEventListener('scroll', close, true); };
  }, [position]);
  function toggle() {
    if (position) return setPosition(null);
    const box = trigger.current!.getBoundingClientRect(), height = items.length * 54 + 12;
    setPosition({ left: Math.max(12, Math.min(window.innerWidth - 252, box.right - 240)),
      top: box.bottom + height < window.innerHeight ? box.bottom + 6 : Math.max(12, box.top - height - 6) });
  }
  return <>
    <button ref={trigger} type="button" aria-label={label} aria-haspopup="menu" aria-expanded={!!position} disabled={disabled}
      onClick={toggle} className={`inline-flex min-h-8 items-center justify-center gap-1 rounded-lg border border-slate-200 bg-white text-xs text-slate-600 hover:bg-slate-50 disabled:opacity-40 ${compact ? 'w-8' : 'px-2.5'}`}>
      {compact ? <MoreHorizontal size={17} /> : <>{label}<ChevronDown size={12} /></>}
    </button>
    {position && createPortal(<div ref={menu} role="menu" aria-label={label} dir="rtl"
      className="fixed z-50 w-60 rounded-xl border border-slate-200 bg-white p-1.5 shadow-lg" style={position}
      onKeyDown={event => {
        if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) return;
        event.preventDefault(); const buttons = Array.from(menu.current!.querySelectorAll<HTMLButtonElement>('button:not(:disabled)'));
        const current = buttons.indexOf(document.activeElement as HTMLButtonElement);
        const next = event.key === 'Home' ? 0 : event.key === 'End' ? buttons.length - 1 : (current + (event.key === 'ArrowDown' ? 1 : -1) + buttons.length) % buttons.length;
        buttons[next]?.focus();
      }}>
      {items.map(item => <button key={item.label} role="menuitem" type="button" disabled={item.disabled}
        onClick={() => { setPosition(null); item.onSelect(); }}
        className={`block w-full rounded-lg px-3 py-2.5 text-right text-sm hover:bg-slate-50 disabled:opacity-40 ${item.danger ? 'text-rose-700' : 'text-slate-700'}`}>
        {item.label}{item.description && <span className="mt-0.5 block text-[11px] text-slate-400">{item.description}</span>}
      </button>)}
    </div>, document.body)}
  </>;
}
