export interface PayrollAttendanceRecord {
  workDate: string; attendanceType: string; unpaidDays?: string | number | null; paidLeaveDays?: string | number | null;
}
export interface PayrollEarningsBasis {
  policy: 'ACTUAL_ATTENDANCE_14'; monthlyBasic: number; actualWorkDays: number; paidLeaveDays: number;
  paidFridays: number; payableDays: number; firstWorkDate: string | null; lastWorkDate: string | null; includedFridays: string[];
}
export function attendanceEarningsBasis(monthlyBasic: number, startDate: string, endDate: string | null | undefined,
  periodStart: string, periodEnd: string, records: PayrollAttendanceRecord[]): PayrollEarningsBasis {
  if (!Number.isFinite(monthlyBasic) || monthlyBasic < 0) throw new Error('راتب العقد الشهري غير صالح.');
  const start = startDate > periodStart ? startDate : periodStart;
  const end = endDate && endDate < periodEnd ? endDate : periodEnd;
  const days = new Map(records.filter(row => row.workDate >= start && row.workDate <= end).map(row => [row.workDate, row]));
  const friday = (date: string) => new Date(date + 'T12:00:00Z').getUTCDay() === 5;
  const workDates = [...days.values()].filter(row => row.attendanceType === 'PRESENT' && !friday(row.workDate)).map(row => row.workDate).sort();
  const leave = new Map<string, number>();
  for (const row of days.values()) {
    if (!['PAID_LEAVE', 'UNPAID_LEAVE'].includes(row.attendanceType)) continue;
    const unpaid = Number(row.unpaidDays ?? (row.attendanceType === 'UNPAID_LEAVE' ? 1 : 0));
    const paid = row.paidLeaveDays != null ? Number(row.paidLeaveDays)
      : row.attendanceType === 'UNPAID_LEAVE' && unpaid === 0 ? 0 : 1 - unpaid;
    leave.set(row.workDate, Math.max(0, Math.min(1, paid)));
  }
  const firstWorkDate = workDates[0] || null, lastWorkDate = workDates[workDates.length - 1] || null;
  const includedFridays: string[] = [];
  let paidFridays = 0;
  if (workDates.length >= 14 && firstWorkDate && lastWorkDate) {
    for (const day = new Date(firstWorkDate + 'T12:00:00Z'); day.toISOString().slice(0, 10) <= lastWorkDate; day.setUTCDate(day.getUTCDate() + 1)) {
      const date = day.toISOString().slice(0, 10);
      if (day.getUTCDay() === 5) { includedFridays.push(date); paidFridays += 1 - (leave.get(date) || 0); }
    }
  }
  const roundDays = (value: number) => Math.round(value * 100) / 100;
  const paidLeaveDays = roundDays([...leave.values()].reduce((sum, value) => sum + value, 0));
  return { policy: 'ACTUAL_ATTENDANCE_14', monthlyBasic, actualWorkDays: workDates.length, paidLeaveDays,
    paidFridays: roundDays(paidFridays), payableDays: Math.min(30, roundDays(workDates.length + paidLeaveDays + paidFridays)),
    firstWorkDate, lastWorkDate, includedFridays };
}
export function attendanceBasic(basis: PayrollEarningsBasis): number {
  // Keep the full monthly/30 fraction until the final three-decimal currency rounding.
  return Math.round(basis.monthlyBasic * 1000 * basis.payableDays / 30) / 1000;
}
