import React from 'react';
import { clsx } from 'clsx';
import { twMerge } from 'tailwind-merge';

export function cn(...inputs: any[]) {
  return twMerge(clsx(inputs));
}

export function Card({
  className,
  title,
  children,
  ...props
}: React.HTMLAttributes<HTMLDivElement> & { title?: string }) {
  return (
    <div
      className={cn('surface-card text-slate-800', className)}
      {...props}
    >
      {title && (
        <div className="win-titlebar mb-2">
          <span>{title}</span>
        </div>
      )}
      <div className="p-4">{children}</div>
    </div>
  );
}

export function Button({
  className,
  variant = 'primary',
  size = 'md',
  disabled,
  children,
  ...props
}: React.ButtonHTMLAttributes<HTMLButtonElement> & {
  variant?: 'primary' | 'secondary' | 'danger' | 'outline' | 'ghost';
  size?: 'sm' | 'md' | 'lg';
}) {
  const sizes = {
    sm: 'min-h-8 px-3 py-1.5 text-xs',
    md: 'min-h-10 px-4 py-2 text-sm',
    lg: 'min-h-11 px-5 py-2.5 text-sm',
  };

  const variantStyles = {
    primary: 'border-transparent bg-[#2169A6] font-semibold text-white hover:bg-[#195687]',
    secondary: 'border-slate-200 bg-slate-100 text-slate-700 hover:bg-slate-200',
    danger: 'border-rose-100 bg-rose-50 font-semibold text-rose-700 hover:bg-rose-100',
    outline: 'border-slate-200 bg-white text-slate-700 hover:bg-slate-50',
    ghost: 'border-transparent bg-transparent text-slate-600 hover:bg-slate-50',
  };

  return (
    <button
      className={cn('win-btn', variantStyles[variant], sizes[size], className)}
      disabled={disabled}
      {...props}
    >
      {children}
    </button>
  );
}

export function Badge({
  variant = 'default',
  children,
  className,
}: {
  variant?: 'active' | 'pending' | 'draft' | 'rejected' | 'approved' | 'danger' | 'default';
  children: React.ReactNode;
  className?: string;
}) {
  const styles = {
    default: 'bg-slate-100 text-slate-600',
    active: 'bg-emerald-50 text-emerald-700',
    approved: 'bg-blue-50 text-blue-700',
    pending: 'bg-amber-50 text-amber-700',
    draft: 'bg-slate-100 text-slate-500',
    rejected: 'bg-rose-50 text-rose-700',
    danger: 'bg-rose-50 text-rose-700',
  };

  return (
    <span
      className={cn(
        'inline-flex items-center rounded-md px-2 py-1 text-xs font-medium',
        styles[variant],
        className
      )}
    >
      {children}
    </span>
  );
}

export function Alert({
  variant = 'info',
  title,
  children,
  className,
}: {
  variant?: 'info' | 'warning' | 'error' | 'success';
  title?: string;
  children: React.ReactNode;
  className?: string;
}) {
  const styles = {
    info: 'bg-blue-50 border border-blue-100 text-blue-900',
    warning: 'bg-amber-50 border border-amber-100 text-amber-900',
    error: 'bg-rose-50 border border-rose-100 text-rose-800',
    success: 'bg-emerald-50 border border-emerald-100 text-emerald-800',
  };

  return (
    <div className={cn('rounded-xl p-4 text-sm', styles[variant], className)}>
      {title && <div className="font-bold mb-1 flex items-center gap-1.5">{title}</div>}
      <div>{children}</div>
    </div>
  );
}

export { Modal } from './Modal';


