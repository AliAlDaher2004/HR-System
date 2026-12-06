import { getDb, schema } from '../../db';
import { eq } from 'drizzle-orm';
import { UserSession, assertCanViewFinancials } from '../auth/rbac';
import { getPayrollById, getPayrolls, resolvePayrollCalculation } from './payroll-service';
import { getSystemSettings } from './settings-service';
import { payslipPresentation } from '../utils/payslip-presentation';

export interface PayslipData {
  companyName: string;
  country: string;
  currency: string;
  employeeNo: string;
  employeeName: string;
  department: string;
  jobTitle: string;
  periodStart: string;
  periodEnd: string;
  workedDays: number;
  socialSecurityRate: string;
  insuranceNo: string;
  nationalId: string;
  basicEarned: string;
  attendanceEarnings: string;
  actualWorkDays: number;
  payableDays: number;
  paidLeaveDays: number;
  paidFridays: number;
  hasAttendanceBasis: boolean;
  allowancesEarned: string;
  deliveryAllowance: string;
  tipsGratuities: string;
  otHours: string;
  otRate: string;
  otTotal: string;
  otherAdditions: string;
  socialSecurityDeduction: string;
  unpaidDays: string;
  unpaidDayRate: string;
  unpaidDeduction: string;
  lateHours?: string;
  lateDeduction?: string;
  earlyDepartureHours?: string;
  earlyDepartureDeduction?: string;
  otherDeductions: string;
  loanDeduction: string;
  totalEarnings: string;
  totalDeductions: string;
  netPay: string;
  status: string;
  approvedBy: string;
  approvedAt: string | null;
  paymentMethod: string | null;
  paymentReference: string | null;
}

function formatPayslip(record: any, employee: any, settings: any, approverName: string): PayslipData {
  const calc = resolvePayrollCalculation(record, employee);
  const presentation = payslipPresentation(calc, record.earningsBasis);
  return {
    companyName: settings?.companyName || 'الشركة', country: settings?.country || 'المملكة الأردنية الهاشمية',
    currency: record.currency || 'JOD', employeeNo: employee?.employeeNo || 'N/A', employeeName: employee?.name || 'N/A',
    department: employee?.department || 'N/A', jobTitle: employee?.jobTitle || 'N/A',
    periodStart: record.periodStart, periodEnd: record.periodEnd, workedDays: calc.workedDays,
    socialSecurityRate: calc.socialSecurityDeduction > 0 ? '7.50%' : '0.00%', insuranceNo: employee?.phone || '0', nationalId: '0',
    basicEarned: (calc.employmentType === 'DAILY_WORKER' ? calc.dailyEarnings : calc.basicEarned).toFixed(3),
    attendanceEarnings: (calc.employmentType === 'DAILY_WORKER' ? calc.dailyEarnings : calc.attendanceEarnings).toFixed(3),
    actualWorkDays: record.earningsBasis?.actualWorkDays ?? calc.workedDays,
    payableDays: record.earningsBasis?.payableDays ?? calc.workedDays,
    paidLeaveDays: record.earningsBasis?.paidLeaveDays ?? 0,
    paidFridays: record.earningsBasis?.paidFridays ?? 0,
    hasAttendanceBasis: !!record.earningsBasis,
    allowancesEarned: calc.allowancesEarned.toFixed(3), deliveryAllowance: calc.deliveryAllowance.toFixed(3),
    tipsGratuities: calc.gratuities.toFixed(3), otHours: calc.otHours.toFixed(2), otRate: calc.otRate.toFixed(3),
    otTotal: calc.otTotal.toFixed(3), otherAdditions: calc.otherAdditions.toFixed(3),
    socialSecurityDeduction: calc.socialSecurityDeduction.toFixed(3), unpaidDays: presentation.unpaidDays.toFixed(2),
    unpaidDayRate: presentation.unpaidDayRate.toFixed(record.earningsBasis ? 6 : 3), unpaidDeduction: presentation.unpaidDeduction.toFixed(3),
    lateHours: (calc.lateMinutes / 60).toFixed(2), lateDeduction: calc.lateDeduction.toFixed(3),
    earlyDepartureHours: (calc.earlyDepartureMinutes / 60).toFixed(2), earlyDepartureDeduction: calc.earlyDepartureDeduction.toFixed(3),
    otherDeductions: calc.otherDeductions.toFixed(3), loanDeduction: calc.loanDeduction.toFixed(3),
    totalEarnings: presentation.grossPay.toFixed(3), totalDeductions: presentation.totalDeductions.toFixed(3), netPay: calc.netPreview.toFixed(3),
    status: record.status, approvedBy: approverName,
    approvedAt: record.approvedAt ? new Date(record.approvedAt).toISOString().slice(0, 10) : null,
    paymentMethod: record.paymentMethod, paymentReference: record.paymentReference,
  };
}

export async function getPayslipData(actor: UserSession, payrollId: string): Promise<PayslipData> {
  assertCanViewFinancials(actor);
  const record = await getPayrollById(actor, payrollId);
  if (record.status === 'CANCELLED') throw new Error('لا يمكن إصدار قسيمة راتب لكشف راتب ملغي.');
  const db = getDb();
  const [[employee], settings, approvers] = await Promise.all([
    db.select().from(schema.employees).where(eq(schema.employees.id, record.employeeId)),
    getSystemSettings(), record.approvedBy ? db.select().from(schema.users).where(eq(schema.users.id, record.approvedBy)) : Promise.resolve([]),
  ]);
  return formatPayslip(record, employee, settings, approvers[0]?.fullName || 'مدير النظام');
}

export async function getBatchPayslipData(actor: UserSession, filters?: {
  month?: string; employeeId?: string; status?: 'DRAFT' | 'APPROVED' | 'PAID' | 'CANCELLED';
}): Promise<PayslipData[]> {
  assertCanViewFinancials(actor);
  const db = getDb();
  const [records, employees, users, settings] = await Promise.all([
    getPayrolls(actor, filters), db.select().from(schema.employees), db.select().from(schema.users), getSystemSettings(),
  ]);
  const employeeMap = new Map(employees.map((employee: any) => [employee.id, employee]));
  const userMap = new Map(users.map((user: any) => [user.id, user.fullName]));
  return records.map((record: any) => formatPayslip(record, employeeMap.get(record.employeeId), settings,
    String(userMap.get(record.approvedBy) || 'مدير النظام')));
}
