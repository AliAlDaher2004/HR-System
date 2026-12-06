import { attendanceBasic, type PayrollEarningsBasis } from './payroll-earnings';
import { calculateSocialSecurityDeduction } from './social-security';

export interface NetCalculationResult {
  employmentType?: 'PERMANENT' | 'PROBATIONARY' | 'DAILY_WORKER';
  workedDays: number;
  dailyRate: number;
  dailyEarnings: number;
  basicEarned: number;
  attendanceEarnings: number;
  allowancesEarned: number;
  deliveryAllowance: number;
  gratuities: number;
  otHours: number;
  otRate: number;
  otTotal: number;
  unpaidDays: number;
  unpaidDayRate: number;
  unpaidDeduction: number;
  lateMinutes: number;
  lateDeduction: number;
  earlyDepartureMinutes: number;
  earlyDepartureDeduction: number;
  socialSecurityDeduction: number;
  otherAdditions: number;
  otherDeductions: number;
  loanDeduction: number;
  grossPay: number;
  totalDeductions: number;
  netPreview: number;
}

export function isLegacyOtRate(rate: number): boolean {
  if (!rate || rate <= 0) return true;
  if (rate === 2.5) return true;
  if (Math.abs(rate - 1.813) < 0.005) return true;
  if (Math.abs(rate - 1.812) < 0.005) return true;
  return false;
}

export function computeNetPayroll(values: {
  employmentType?: 'PERMANENT' | 'PROBATIONARY' | 'DAILY_WORKER';
  workedDays?: number;
  dailyRate?: number;
  basicEarned?: number;
  allowancesEarned?: number;
  deliveryAllowance?: number;
  gratuities?: number;
  otHours?: number;
  otRate?: number;
  otherAdditions?: number;
  unpaidDays?: number;
  unpaidDayRate?: number;
  lateMinutes?: number;
  lateDeduction?: number;
  earlyDepartureMinutes?: number;
  earlyDepartureDeduction?: number;
  otherDeductions?: number;
  loanDeduction?: number;
  socialSecurityRegistered?: boolean;
  earningsBasis?: PayrollEarningsBasis | null;
}): NetCalculationResult {
  const isDailyWorker = values.employmentType === 'DAILY_WORKER';

  // Contract basic remains fixed. Only the separate earned amount is prorated.
  const basis = !isDailyWorker && values.earningsBasis?.policy === 'ACTUAL_ATTENDANCE_14' ? values.earningsBasis : null;
  const basicEarned = basis?.monthlyBasic ?? values.basicEarned ?? 0;
  const attendanceEarnings = basis ? attendanceBasic(basis) : basicEarned;
  const otHours = values.otHours ?? 0;
  // Dynamic OT rate: 1 OT hour = 2 normal hours based on basic salary (30 days * 8 hours = 240 hours) -> basic / 120
  // For daily workers (8 hours/day) -> 2 * (dailyRate / 8) = dailyRate / 4
  const calculatedOtRate = isDailyWorker
    ? (values.dailyRate && values.dailyRate > 0 ? (values.dailyRate / 4) : 0)
    : ((values.earningsBasis?.monthlyBasic ?? basicEarned) / 120);
  const otRate = (values.otRate && values.otRate > 0 && !isLegacyOtRate(values.otRate)) ? values.otRate : Math.round(calculatedOtRate * 1000) / 1000;
  const gratuities = values.gratuities ?? 0;
  const deliveryAllowance = values.deliveryAllowance ?? 0;
  const otherAdditions = values.otherAdditions ?? 0;
  const unpaidDays = values.unpaidDays ?? 0;
  const unpaidDayRate = values.unpaidDayRate ?? 0;
  const otherDeductions = values.otherDeductions ?? 0;
  const loanDeduction = values.loanDeduction ?? 0;
  const lateDeduction = values.lateDeduction ?? 0;
  const earlyDepartureDeduction = values.earlyDepartureDeduction ?? 0;
  const workedDays = values.workedDays ?? 0;
  const dailyRate = values.dailyRate ?? 0;

  // Transportation Allowance: 30 JOD monthly fixed, minus 1 JOD for each absence day
  let allowancesEarned = values.allowancesEarned !== undefined
    ? values.allowancesEarned
    : (isDailyWorker ? 0 : Math.max(0, 30 - unpaidDays));

  // Validate non-negative numbers
  if (basicEarned < 0) throw new Error('الراتب الأساسي لا يمكن أن يكون سالباً');
  if (allowancesEarned < 0) throw new Error('البدلات لا يمكن أن تكون سالبة');
  if (deliveryAllowance < 0) throw new Error('بدل التوصيل لا يمكن أن يكون سالباً');
  if (gratuities < 0) throw new Error('الإكراميات لا يمكن أن تكون سالبة');
  if (otHours < 0) throw new Error('ساعات العمل الإضافي لا يمكن أن تكون سالبة');
  if (otRate < 0) throw new Error('معدل الساعة الإضافية لا يمكن أن يكون سالباً');
  if (otherAdditions < 0) throw new Error('الإضافات الأخرى لا يمكن أن تكون سالبة');
  if (unpaidDays < 0) throw new Error('أيام الغياب غير المدفوعة لا يمكن أن تكون سالبة');
  if (unpaidDayRate < 0) throw new Error('معدل اليوم غير المدفوع لا يمكن أن يكون سالباً');
  if (otherDeductions < 0) throw new Error('الخصومات الأخرى لا يمكن أن تكون سالبة');
  if (loanDeduction < 0) throw new Error('خصم السلفة لا يمكن أن يكون سالباً');
  if (lateDeduction < 0) throw new Error('خصم التأخير لا يمكن أن يكون سالباً');
  if (earlyDepartureDeduction < 0) throw new Error('خصم المغادرة المبكرة لا يمكن أن يكون سالباً');
  if (dailyRate < 0) throw new Error('أجرة المياومة لا يمكن أن تكون سالبة');
  if (workedDays < 0) throw new Error('أيام العمل لا يمكن أن تكون سالبة');

  const otTotal = Math.round(otHours * otRate * 1000) / 1000;
  const unpaidDeduction = isDailyWorker || values.earningsBasis?.policy === 'ACTUAL_ATTENDANCE_14'
    ? 0 : Math.round(unpaidDays * unpaidDayRate * 1000) / 1000;
  const dailyEarnings = isDailyWorker ? Math.round(workedDays * dailyRate * 1000) / 1000 : 0;

  // Social Security: 7.5% of basic salary if registered
  const isSocialSecurity = values.socialSecurityRegistered || false;
  const socialSecurityDeduction = calculateSocialSecurityDeduction(basicEarned, isSocialSecurity);

  const totalEarnings = isDailyWorker
    ? dailyEarnings + gratuities + deliveryAllowance + otTotal + otherAdditions
    : attendanceEarnings + allowancesEarned + gratuities + deliveryAllowance + otTotal + otherAdditions;

  const totalDeductions = socialSecurityDeduction + unpaidDeduction + lateDeduction + earlyDepartureDeduction + otherDeductions + loanDeduction;
  const netPreview = Math.round((totalEarnings - totalDeductions) * 1000) / 1000;

  return {
    employmentType: values.employmentType || 'PERMANENT',
    workedDays,
    dailyRate,
    dailyEarnings,
    basicEarned,
    attendanceEarnings,
    allowancesEarned,
    deliveryAllowance,
    gratuities,
    otHours,
    otRate,
    otTotal,
    unpaidDays,
    unpaidDayRate,
    unpaidDeduction,
    lateMinutes: values.lateMinutes ?? 0,
    lateDeduction,
    earlyDepartureMinutes: values.earlyDepartureMinutes ?? 0,
    earlyDepartureDeduction,
    socialSecurityDeduction,
    otherAdditions,
    otherDeductions,
    loanDeduction,
    grossPay: Math.round(totalEarnings * 1000) / 1000,
    totalDeductions: Math.round(totalDeductions * 1000) / 1000,
    netPreview,
  };
}

