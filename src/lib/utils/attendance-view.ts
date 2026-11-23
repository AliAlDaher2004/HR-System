import type { EmployeeAttendanceRow } from '../types/attendance';

export function attendanceRowView(row: any): EmployeeAttendanceRow {
  const a = row.attendance;
  const iso = (value: Date | string | null) => value instanceof Date ? value.toISOString() : value;
  return {
    employee: row.employee,
    attendance: a ? { id: a.id, leaveId: a.leaveId, unpaidDays: a.unpaidDays, workDate: a.workDate,
      clockIn: iso(a.clockIn), clockOut: iso(a.clockOut), attendanceType: a.attendanceType, lateMinutes: a.lateMinutes,
      workedMinutes: a.workedMinutes, earlyDeparture: a.earlyDeparture, earlyDepartureMinutes: a.earlyDepartureMinutes,
      departureReason: a.departureReason, approvedOtHours: a.approvedOtHours, penaltyAmount: a.penaltyAmount,
      penaltyReason: a.penaltyReason, deliveryAllowance: a.deliveryAllowance, deliveryReason: a.deliveryReason, status: a.status } : null,
    scheduledIn: row.scheduledIn, scheduledOut: row.scheduledOut, breakMinutes: row.breakMinutes,
    isMarked: row.isMarked, status: row.status, attendanceType: row.attendanceType, lateMinutes: row.lateMinutes,
    workedMinutes: row.workedMinutes, earlyDeparture: row.earlyDeparture, earlyDepartureMinutes: row.earlyDepartureMinutes,
    isLocked: row.isLocked, leaveType: row.leaveType, sickRemaining: row.sickRemaining, annualRemaining: row.annualRemaining,
    hasSickBalance: row.hasSickBalance, hasAnnualBalance: row.hasAnnualBalance,
  };
}
