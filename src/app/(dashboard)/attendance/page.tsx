import { getCurrentUser } from '@/lib/auth/session';
import { redirect } from 'next/navigation';
import { getDailyAttendanceSheet, markPresent, markAbsent, recordEarlyDeparture, updateOvertimeHours,
  recordDailyPenalty, recordDeliveryAllowance, bulkMarkPresentForDate, approveAllDailyAttendance } from '@/lib/services/attendance-service';
import { recordAttendanceLeave, cancelLeaveRequest } from '@/lib/services/leave-service';
import { revalidatePath } from 'next/cache';
import { DailyAttendanceSheetClient } from '@/components/attendance/DailyAttendanceSheetClient';
import { attendanceRowView } from '@/lib/utils/attendance-view';
import type { UserSession } from '@/lib/auth/rbac';
import type { EmployeeAttendanceRow } from '@/lib/types/attendance';

async function actor() {
  const user = await getCurrentUser(); if (!user) throw new Error('غير مصرح'); return user;
}
async function readRow(user: UserSession, employeeId: string, date: string) {
  const [row] = await getDailyAttendanceSheet(user, date, undefined, employeeId);
  return row ? attendanceRowView(row) : null;
}

export default async function AttendancePage({ searchParams }: { searchParams: Promise<{ date?: string }> }) {
  const user = await getCurrentUser(); if (!user) redirect('/login');
  const params = await searchParams;
  const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Amman', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
  const selectedDate = params.date && /^\d{4}-\d{2}-\d{2}$/.test(params.date) && Number.isFinite(Date.parse(params.date)) ? params.date : today;
  const rawRows = await getDailyAttendanceSheet(user, selectedDate);
  const rows: EmployeeAttendanceRow[] = rawRows.map(attendanceRowView);
  const departments = Array.from(new Set(rows.map(row => row.employee.department))).filter(Boolean);

  // Returning just the changed row lets Next skip regenerating the full current page.
  // These authenticated screens read fresh DB data on navigation; bulk operations still revalidate.
  async function handlePresent(employeeId: string, date: string, arrival?: string) {
    'use server';
    const user = await actor(); await markPresent(user, employeeId, date, arrival);
    return readRow(user, employeeId, date);
  }
  async function handleAbsent(employeeId: string, date: string, type: 'EXCUSED_ABSENCE' | 'UNEXCUSED_ABSENCE' | 'ABSENT', reason?: string) {
    'use server';
    const user = await actor(); await markAbsent(user, employeeId, date, type, reason);
    return readRow(user, employeeId, date);
  }
  async function handleLeave(employeeId: string, date: string, type: 'ANNUAL' | 'SICK') {
    'use server';
    const user = await actor(); const result = await recordAttendanceLeave(user, employeeId, date, type);
    return { ...result, row: await readRow(user, employeeId, date) };
  }
  async function handleCancelLeave(id: string, employeeId: string, date: string) {
    'use server';
    const user = await actor(); await cancelLeaveRequest(user, id);
    return readRow(user, employeeId, date);
  }
  async function handleDeparture(id: string, time: string, reason: string) {
    'use server';
    const user = await actor(); const record = await recordEarlyDeparture(user, id, time, reason);
    return readRow(user, record.employeeId, record.workDate);
  }
  async function handleOvertime(employeeId: string, date: string, hours: number) {
    'use server';
    const user = await actor(); await updateOvertimeHours(user, employeeId, date, hours);
    return readRow(user, employeeId, date);
  }
  async function handlePenalty(employeeId: string, date: string, amount: number, reason: string) {
    'use server';
    const user = await actor(); await recordDailyPenalty(user, employeeId, date, amount, reason);
    return readRow(user, employeeId, date);
  }
  async function handleDelivery(employeeId: string, date: string, amount: number, reason: string) {
    'use server';
    const user = await actor(); await recordDeliveryAllowance(user, employeeId, date, amount, reason);
    return readRow(user, employeeId, date);
  }
  async function handleBulk(date: string, onlyUnmarked = true) {
    'use server';
    const result = await bulkMarkPresentForDate(await actor(), date, onlyUnmarked);
    revalidatePath('/attendance'); return result;
  }
  async function handleApprove(date: string) {
    'use server';
    const result = await approveAllDailyAttendance(await actor(), date);
    revalidatePath('/attendance'); return result;
  }
  return <DailyAttendanceSheetClient initialDate={selectedDate} rows={rows} departments={departments}
    markPresentAction={handlePresent} markAbsentAction={handleAbsent} markLeaveAction={handleLeave} cancelLeaveAction={handleCancelLeave}
    recordEarlyDepartureAction={handleDeparture} updateOvertimeAction={handleOvertime} recordPenaltyAction={handlePenalty}
    recordDeliveryAllowanceAction={handleDelivery} bulkMarkPresentAction={handleBulk} approveAllDailyAction={handleApprove}
    canApprove={['ADMIN', 'HR'].includes(user.role)} />;
}
