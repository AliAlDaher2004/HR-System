export const LEAVE_LABELS: Record<string, string> = {
  ANNUAL: 'إجازة سنوية', SICK: 'إجازة مرضية', EMERGENCY: 'إجازة طارئة', OTHER: 'إجازة أخرى',
};

export function getPayableAttendanceDays(records: Array<{
  attendanceType: string; paidLeaveDays?: string | number | null; unpaidDays?: string | number | null;
}>): number {
  return Math.round(records.reduce((sum, row) => {
    if (row.attendanceType === 'PRESENT') return sum + 1;
    if (!['PAID_LEAVE', 'UNPAID_LEAVE'].includes(row.attendanceType)) return sum;
    const paid = row.paidLeaveDays != null
      ? Number(row.paidLeaveDays)
      : Math.max(0, 1 - Number(row.unpaidDays || 0));
    return sum + paid;
  }, 0) * 100) / 100;
}

export function parseLeaveNumber(value: string): number {
  const normalized = value.trim().replace(/[٠-٩]/g, (d) => String('٠١٢٣٤٥٦٧٨٩'.indexOf(d)))
    .replace(/[۰-۹]/g, (d) => String('۰۱۲۳۴۵۶۷۸۹'.indexOf(d))).replace('٫', '.');
  return normalized && /^\d+(\.\d{1,2})?$/.test(normalized) ? Number(normalized) : NaN;
}
