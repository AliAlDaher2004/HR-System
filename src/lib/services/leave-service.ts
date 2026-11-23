import { getDb, schema } from '../../db';
import { eq, and, desc } from 'drizzle-orm';
import { UserSession, AuthorizationError } from '../auth/rbac';
import { LEAVE_LABELS } from '../utils/leave';
export { getLeaveBalances, getYearLeaveBalances, saveRemainingLeaveBalances, createLeaveRequest,
  approveLeaveRequest, rejectLeaveRequest, cancelLeaveRequest, recordAttendanceLeave,
  assertNoApprovedLeave, hasApprovedLeave } from './leave-ledger-service';

export async function getLeaveRequests(actor: UserSession, filters?: {
  employeeId?: string; status?: 'PENDING' | 'APPROVED' | 'REJECTED' | 'CANCELLED';
}) {
  if (actor.role === 'SUPERVISOR') throw new AuthorizationError('غير مصرح بالاطلاع على تفاصيل الإجازات.');
  const conditions = [];
  if (filters?.employeeId) conditions.push(eq(schema.leaveRequests.employeeId, filters.employeeId));
  if (filters?.status) conditions.push(eq(schema.leaveRequests.status, filters.status));
  const rows = await getDb().select({
    id: schema.leaveRequests.id, employeeId: schema.leaveRequests.employeeId,
    employeeName: schema.employees.name, employeeNo: schema.employees.employeeNo,
    balanceId: schema.leaveRequests.balanceId, startDate: schema.leaveRequests.startDate,
    endDate: schema.leaveRequests.endDate, chargeDays: schema.leaveRequests.chargeDays,
    paid: schema.leaveRequests.paid, paidDays: schema.leaveRequests.paidDays,
    source: schema.leaveRequests.source, status: schema.leaveRequests.status,
    reason: schema.leaveRequests.reason, attachment: schema.leaveRequests.attachment,
    approvedBy: schema.leaveRequests.approvedBy, approvedAt: schema.leaveRequests.approvedAt,
    createdAt: schema.leaveRequests.createdAt, leaveType: schema.leaveBalances.leaveType,
  }).from(schema.leaveRequests)
    .innerJoin(schema.employees, eq(schema.leaveRequests.employeeId, schema.employees.id))
    .leftJoin(schema.leaveBalances, eq(schema.leaveRequests.balanceId, schema.leaveBalances.id))
    .where(conditions.length ? and(...conditions) : undefined).orderBy(desc(schema.leaveRequests.createdAt));
  return rows.map((r: any) => {
    const paidDays = Number(r.paidDays ?? (r.paid ? r.chargeDays : 0));
    return { ...r, daysCount: r.chargeDays, paidDays: paidDays.toFixed(2),
      unpaidDays: Math.max(0, Number(r.chargeDays) - paidDays).toFixed(2),
      leaveTypeLabel: LEAVE_LABELS[r.leaveType] || 'إجازة بدون أجر' };
  });
}
