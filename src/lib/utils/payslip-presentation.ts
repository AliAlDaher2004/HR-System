import type { NetCalculationResult } from './payroll-calculation';
import type { PayrollEarningsBasis } from './payroll-earnings';

/**
 * Employee receipts show full contractual basic, with the unearned portion as
 * an explicit deduction. This reclassifies both sides equally; net pay and the
 * saved payroll calculation are never changed.
 */
export function payslipPresentation(calc: NetCalculationResult, basis?: PayrollEarningsBasis | null) {
  const monthlyAttendance = calc.employmentType !== 'DAILY_WORKER' && basis?.policy === 'ACTUAL_ATTENDANCE_14';
  const money = (value: number) => Math.round(value * 1000) / 1000;
  const unearnedBasic = monthlyAttendance ? Math.max(0, money(calc.basicEarned - calc.attendanceEarnings)) : 0;
  return {
    grossPay: money(calc.grossPay + unearnedBasic),
    totalDeductions: money(calc.totalDeductions + unearnedBasic),
    unpaidDeduction: money(calc.unpaidDeduction + unearnedBasic),
    unpaidDays: monthlyAttendance ? Math.max(0, Math.round((30 - basis.payableDays) * 100) / 100) : calc.unpaidDays,
    // Keep the full salary/30 fraction; round the money only after multiplying.
    unpaidDayRate: monthlyAttendance ? calc.basicEarned / 30 : calc.unpaidDayRate,
  };
}
