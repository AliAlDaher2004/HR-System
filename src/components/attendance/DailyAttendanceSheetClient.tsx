'use client';

import React, { useState, useRef, useTransition } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { Modal } from '@/components/ui/Modal';
import { Badge } from '@/components/ui';
import { ActionMenu } from '@/components/ui/ActionMenu';
import type { EmployeeAttendanceRow } from '@/lib/types/attendance';
import { CalendarDays, ChevronRight, ChevronLeft, Search, Printer, Check, LockKeyhole } from 'lucide-react';
import { formatDurationArabic, calculateEarlyDepartureMinutes, calculateLateMinutes } from '@/lib/utils/time';
import { MonthlyAttendancePrintLink } from './MonthlyAttendancePrintLink';
import { getEmployeeShiftCode } from '@/lib/utils/shift';

interface DailyAttendanceSheetClientProps {
  initialDate: string;
  rows: EmployeeAttendanceRow[];
  departments: string[];
  markPresentAction: (employeeId: string, date: string, arrivalTime?: string) => Promise<EmployeeAttendanceRow | null>;
  markAbsentAction: (
    employeeId: string,
    date: string,
    absenceType: 'EXCUSED_ABSENCE' | 'UNEXCUSED_ABSENCE' | 'ABSENT',
    reason?: string
  ) => Promise<EmployeeAttendanceRow | null>;
  recordEarlyDepartureAction: (attendanceId: string, clockOutTime: string, reason: string) => Promise<EmployeeAttendanceRow | null>;
  updateOvertimeAction?: (employeeId: string, date: string, otHours: number) => Promise<EmployeeAttendanceRow | null>;
  recordPenaltyAction?: (employeeId: string, date: string, amount: number, reason: string) => Promise<EmployeeAttendanceRow | null>;
  recordDeliveryAllowanceAction?: (employeeId: string, date: string, amount: number, reason: string) => Promise<EmployeeAttendanceRow | null>;
  bulkMarkPresentAction?: (date: string, onlyUnmarked: boolean) => Promise<{ markedCount: number; skippedCount: number; total: number }>;
  approveAllDailyAction?: (date: string) => Promise<{ approvedCount: number }>;
  canApprove?: boolean;
  markLeaveAction?: (employeeId: string, date: string, type: 'ANNUAL' | 'SICK') => Promise<{ paidDays: number; unpaidDays: number; remainingDays: number; row: EmployeeAttendanceRow | null }>;
  cancelLeaveAction?: (leaveId: string, employeeId: string, date: string) => Promise<EmployeeAttendanceRow | null>;
}

export function DailyAttendanceSheetClient({
  initialDate,
  rows,
  departments,
  markPresentAction,
  markAbsentAction,
  recordEarlyDepartureAction,
  updateOvertimeAction,
  recordPenaltyAction,
  recordDeliveryAllowanceAction,
  bulkMarkPresentAction,
  approveAllDailyAction,
  canApprove = false,
  markLeaveAction,
  cancelLeaveAction,
}: DailyAttendanceSheetClientProps) {
  const router = useRouter();
  const [selectedDate, setSelectedDate] = useState(initialDate);
  const activeDate = useRef(initialDate);
  const [isNavigating, startNavigation] = useTransition();
  const [filterDept, setFilterDept] = useState('');
  const [filterShift, setFilterShift] = useState<'ALL' | 'MORNING' | 'EVENING'>('ALL');
  const [searchQuery, setSearchQuery] = useState('');
  const isFriday = new Date(selectedDate + 'T00:00:00').getDay() === 5;

  // Per-employee pending set so clicking one employee never blocks or dims other employees
  const [pendingEmpIds, setPendingEmpIds] = useState<Set<string>>(new Set());
  const [isSavingAll, setIsSavingAll] = useState(false);
  const [isModalPending, setIsModalPending] = useState(false);

  // Optimistic display rows for instantaneous 0ms UI feedback
  const [displayRows, setDisplayRows] = useState(rows);

  React.useEffect(() => {
    setDisplayRows(rows); setSelectedDate(initialDate); activeDate.current = initialDate;
  }, [rows, initialDate]);

  // Modal States
  const [lateModal, setLateModal] = useState<{
    open: boolean;
    employeeId: string;
    employeeName: string;
    scheduledIn: string;
    arrivalTime: string;
  }>({
    open: false,
    employeeId: '',
    employeeName: '',
    scheduledIn: '',
    arrivalTime: '08:15',
  });

  const [otModal, setOtModal] = useState<{
    open: boolean;
    employeeId: string;
    employeeName: string;
    otHours: number;
  }>({
    open: false,
    employeeId: '',
    employeeName: '',
    otHours: 1.5,
  });

  const [excusedModal, setExcusedModal] = useState<{
    open: boolean;
    employeeId: string;
    employeeName: string;
    reason: string;
  }>({
    open: false,
    employeeId: '',
    employeeName: '',
    reason: 'ظرف صحي / طبي',
  });

  const [earlyDepartureModal, setEarlyDepartureModal] = useState<{
    open: boolean;
    attendanceId: string;
    employeeName: string;
    scheduledOut: string;
    departureTime: string;
    reason: string;
  }>({
    open: false,
    attendanceId: '',
    employeeName: '',
    scheduledOut: '',
    departureTime: '15:00',
    reason: 'شخصي',
  });

  const [penaltyModal, setPenaltyModal] = useState<{
    open: boolean;
    employeeId: string;
    employeeName: string;
    amount: number;
    reason: string;
  }>({
    open: false,
    employeeId: '',
    employeeName: '',
    amount: 5,
    reason: 'مخالفة تعليمات العمل / إتلاف أو تقصير',
  });

  const [deliveryModal, setDeliveryModal] = useState<{
    open: boolean;
    employeeId: string;
    employeeName: string;
    amount: number;
    reason: string;
  }>({
    open: false,
    employeeId: '',
    employeeName: '',
    amount: 5,
    reason: 'إحضار ديزل للرافعة الشوكية',
  });

  const [feedback, setFeedback] = useState<{ type: 'success' | 'error'; message: string } | null>(null);

  function handleDateChange(newDate: string) {
    if (!newDate) return;
    activeDate.current = newDate; setSelectedDate(newDate);
    startNavigation(() => router.push(`/attendance?date=${newDate}`));
  }

  function applyRow(row: EmployeeAttendanceRow | null, date: string) {
    if (!row || activeDate.current !== date) return;
    setDisplayRows(current => current.map(existing => existing.employee.id === row.employee.id ? row : existing));
  }
  function restoreRow(previous: EmployeeAttendanceRow[], employeeId: string, date: string) {
    if (activeDate.current !== date) return;
    const original = previous.find(row => row.employee.id === employeeId);
    if (original) setDisplayRows(current => current.map(row => row.employee.id === employeeId ? original : row));
  }
  function openLate(row: EmployeeAttendanceRow) {
    const [hour, minute] = row.scheduledIn.split(':').map(Number);
    const later = (hour * 60 + minute + 15) % 1440;
    setLateModal({ open: true, employeeId: row.employee.id, employeeName: row.employee.name,
      scheduledIn: row.scheduledIn.slice(0, 5), arrivalTime: `${String(Math.floor(later / 60)).padStart(2, '0')}:${String(later % 60).padStart(2, '0')}` });
  }
  function openDeparture(row: EmployeeAttendanceRow) {
    if (!row.attendance) return;
    let time = getEmployeeShiftCode(row.scheduledIn) === 'EVENING' ? '20:00' : '14:30';
    if (row.earlyDeparture && row.attendance.clockOut) {
      const date = new Date(row.attendance.clockOut);
      time = `${String(date.getUTCHours()).padStart(2, '0')}:${String(date.getUTCMinutes()).padStart(2, '0')}`;
    }
    setEarlyDepartureModal({ open: true, attendanceId: row.attendance.id, employeeName: row.employee.name,
      scheduledOut: row.scheduledOut.slice(0, 5), departureTime: time, reason: row.attendance.departureReason || 'شخصي' });
  }

  async function onMarkLeave(employeeId: string, type: 'ANNUAL' | 'SICK') {
    if (!markLeaveAction) return;
    setFeedback(null); setPendingEmpIds(current => new Set(current).add(employeeId));
    try {
      const result = await markLeaveAction(employeeId, selectedDate, type);
      setFeedback({ type: 'success', message: `تم تسجيل ${type === 'SICK' ? 'إجازة مرضية' : 'إجازة سنوية'}: ${result.paidDays} يوم مدفوع${result.unpaidDays ? ` و${result.unpaidDays} يوم بدون أجر` : ' دون خصم مالي للغياب'}. الرصيد المتبقي: ${result.remainingDays} يوم.` });
      applyRow(result.row, selectedDate);
    } catch (error: any) { setFeedback({ type: 'error', message: error.message || 'تعذر تسجيل الإجازة.' }); }
    finally { setPendingEmpIds(current => { const next = new Set(current); next.delete(employeeId); return next; }); }
  }

  async function onCancelLeave(employeeId: string, leaveId: string) {
    if (!cancelLeaveAction) return;
    setFeedback(null); setPendingEmpIds(current => new Set(current).add(employeeId));
    try {
      applyRow(await cancelLeaveAction(leaveId, employeeId, selectedDate), selectedDate);
      setFeedback({ type: 'success', message: 'تم إلغاء طلب الإجازة وإعادة الرصيد. يمكنك الآن تسجيل الحضور أو الغياب من جديد.' });
    } catch (error: any) { setFeedback({ type: 'error', message: error.message || 'تعذر إلغاء الإجازة.' }); }
    finally { setPendingEmpIds(current => { const next = new Set(current); next.delete(employeeId); return next; }); }
  }

  function handlePrevDay() {
    const d = new Date(selectedDate);
    d.setDate(d.getDate() - 1);
    const prev = d.toISOString().split('T')[0];
    handleDateChange(prev);
  }

  function handleNextDay() {
    const d = new Date(selectedDate);
    d.setDate(d.getDate() + 1);
    const next = d.toISOString().split('T')[0];
    handleDateChange(next);
  }

  function handleToday() {
    const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Amman', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
    handleDateChange(today);
  }

  async function onMarkPresent(empId: string) {
    const prev = displayRows;

    // Instant optimistic update (0ms UI latency)
    setDisplayRows((current) =>
      current.map((r) =>
        r.employee.id === empId
          ? {
              ...r,
              isMarked: true,
              attendanceType: 'PRESENT',
              lateMinutes: 0,
            }
          : r
      )
    );

    setPendingEmpIds((prevSet) => new Set(prevSet).add(empId));
    try {
      applyRow(await markPresentAction(empId, selectedDate), selectedDate);
    } catch (err: any) {
      restoreRow(prev, empId, selectedDate);
      setFeedback({ type: 'error', message: err.message || 'حدث خطأ أثناء تسجيل الحضور' });
    } finally {
      setPendingEmpIds((prevSet) => {
        const nextSet = new Set(prevSet);
        nextSet.delete(empId);
        return nextSet;
      });
    }
  }

  async function onConfirmLate() {
    setFeedback(null);
    const empId = lateModal.employeeId;
    const prev = displayRows;
    const diff = calculateLateMinutes(lateModal.scheduledIn, lateModal.arrivalTime);

    // Instant optimistic update
    setDisplayRows((current) =>
      current.map((r) =>
        r.employee.id === empId
          ? {
              ...r,
              isMarked: true,
              attendanceType: 'PRESENT',
              lateMinutes: diff,
            }
          : r
      )
    );
    setLateModal((m) => ({ ...m, open: false }));

    setIsModalPending(true);
    setPendingEmpIds((prevSet) => new Set(prevSet).add(empId));
    try {
      applyRow(await markPresentAction(empId, selectedDate, lateModal.arrivalTime), selectedDate);
      setFeedback({ type: 'success', message: 'تم تسجيل التأخير بدقة واحتساب الدقائق بنجاح' });
    } catch (err: any) {
      restoreRow(prev, empId, selectedDate);
      setFeedback({ type: 'error', message: err.message || 'حدث خطأ أثناء تسجيل التأخير' });
    } finally {
      setIsModalPending(false);
      setPendingEmpIds((prevSet) => {
        const nextSet = new Set(prevSet);
        nextSet.delete(empId);
        return nextSet;
      });
    }
  }

  async function onMarkUnexcusedAbsent(empId: string) {
    setFeedback(null);
    const prev = displayRows;

    // Instant optimistic update
    setDisplayRows((current) =>
      current.map((r) =>
        r.employee.id === empId
          ? {
              ...r,
              isMarked: true,
              attendanceType: 'UNEXCUSED_ABSENCE',
              lateMinutes: 0,
            }
          : r
      )
    );

    setPendingEmpIds((prevSet) => new Set(prevSet).add(empId));
    try {
      applyRow(await markAbsentAction(empId, selectedDate, 'UNEXCUSED_ABSENCE'), selectedDate);
      setFeedback({ type: 'success', message: 'تم تسجيل غياب بدون عذر وتطبيق عقوبة خصم يومين بنجاح' });
    } catch (err: any) {
      restoreRow(prev, empId, selectedDate);
      setFeedback({ type: 'error', message: err.message || 'حدث خطأ أثناء تسجيل الغياب' });
    } finally {
      setPendingEmpIds((prevSet) => {
        const nextSet = new Set(prevSet);
        nextSet.delete(empId);
        return nextSet;
      });
    }
  }

  async function onConfirmExcusedAbsent() {
    setFeedback(null);
    const empId = excusedModal.employeeId;
    const prev = displayRows;

    // Instant optimistic update
    setDisplayRows((current) =>
      current.map((r) =>
        r.employee.id === empId
          ? {
              ...r,
              isMarked: true,
              attendanceType: 'EXCUSED_ABSENCE',
              lateMinutes: 0,
            }
          : r
      )
    );
    setExcusedModal((m) => ({ ...m, open: false }));

    setIsModalPending(true);
    setPendingEmpIds((prevSet) => new Set(prevSet).add(empId));
    try {
      applyRow(await markAbsentAction(empId, selectedDate, 'EXCUSED_ABSENCE', excusedModal.reason), selectedDate);
      setFeedback({ type: 'success', message: 'تم تسجيل غياب بعذر واحتساب خصم يوم واحد بنجاح' });
    } catch (err: any) {
      restoreRow(prev, empId, selectedDate);
      setFeedback({ type: 'error', message: err.message || 'حدث خطأ أثناء تسجيل الغياب' });
    } finally {
      setIsModalPending(false);
      setPendingEmpIds((prevSet) => {
        const nextSet = new Set(prevSet);
        nextSet.delete(empId);
        return nextSet;
      });
    }
  }

  async function onConfirmEarlyDeparture() {
    setFeedback(null);
    const prev = displayRows;
    const empId = prev.find(row => row.attendance?.id === earlyDepartureModal.attendanceId)?.employee.id;
    if (!empId) return;
    setPendingEmpIds(current => new Set(current).add(empId));
    const diff = calculateEarlyDepartureMinutes(
      earlyDepartureModal.scheduledOut,
      earlyDepartureModal.departureTime
    );

    // Instant optimistic update
    setDisplayRows((current) =>
      current.map((r) =>
        r.attendance?.id === earlyDepartureModal.attendanceId
          ? {
              ...r,
              earlyDeparture: diff > 0,
              earlyDepartureMinutes: diff,
            }
          : r
      )
    );
    setEarlyDepartureModal((m) => ({ ...m, open: false }));

    setIsModalPending(true);
    try {
      applyRow(await recordEarlyDepartureAction(
        earlyDepartureModal.attendanceId,
        earlyDepartureModal.departureTime,
        earlyDepartureModal.reason
      ), selectedDate);
      setFeedback({ type: 'success', message: 'تم تسجيل المغادرة المبكرة واحتساب الخصم الدقيق بنجاح' });
    } catch (err: any) {
      restoreRow(prev, empId, selectedDate);
      setFeedback({ type: 'error', message: err.message || 'حدث خطأ أثناء تسجيل المغادرة' });
    } finally {
      setIsModalPending(false);
      setPendingEmpIds(current => { const next = new Set(current); next.delete(empId); return next; });
    }
  }

  async function onConfirmOvertime() {
    if (!updateOvertimeAction) return;
    setFeedback(null);
    const empId = otModal.employeeId;
    const prev = displayRows;

    setDisplayRows((current) =>
      current.map((r) =>
        r.employee.id === empId
          ? {
              ...r,
              attendance: r.attendance
                ? { ...r.attendance, approvedOtHours: otModal.otHours }
                : null,
            }
          : r
      )
    );
    setOtModal((m) => ({ ...m, open: false }));

    setIsModalPending(true);
    setPendingEmpIds((prevSet) => new Set(prevSet).add(empId));
    try {
      applyRow(await updateOvertimeAction(empId, selectedDate, Number(otModal.otHours) || 0), selectedDate);
      setFeedback({ type: 'success', message: `تم اعتمد ${otModal.otHours} ساعة عمل إضافي للموظف بنجاح` });
    } catch (err: any) {
      restoreRow(prev, empId, selectedDate);
      setFeedback({ type: 'error', message: err.message || 'حدث خطأ أثناء تسجيل العمل الإضافي' });
    } finally {
      setIsModalPending(false);
      setPendingEmpIds((prevSet) => {
        const nextSet = new Set(prevSet);
        nextSet.delete(empId);
        return nextSet;
      });
    }
  }

  async function onConfirmPenalty() {
    if (!recordPenaltyAction) return;
    setFeedback(null);
    const empId = penaltyModal.employeeId;
    const prev = displayRows;

    setDisplayRows((current) =>
      current.map((r) =>
        r.employee.id === empId
          ? {
              ...r,
              attendance: r.attendance
                ? {
                    ...r.attendance,
                    penaltyAmount: penaltyModal.amount,
                    penaltyReason: penaltyModal.reason,
                  }
                : null,
            }
          : r
      )
    );
    setPenaltyModal((m) => ({ ...m, open: false }));

    setIsModalPending(true);
    setPendingEmpIds((prevSet) => new Set(prevSet).add(empId));
    try {
      applyRow(await recordPenaltyAction(
        empId,
        selectedDate,
        Number(penaltyModal.amount) || 0,
        penaltyModal.reason
      ), selectedDate);
      setFeedback({
        type: 'success',
        message: penaltyModal.amount > 0
          ? `✓ تم بنجاح تسجيل عقوبة مخالفة بمبلغ ${penaltyModal.amount} د.أ على الموظف`
          : '✓ تم إلغاء/تصفير عقوبة المخالفة للموظف',
      });
    } catch (err: any) {
      restoreRow(prev, empId, selectedDate);
      setFeedback({ type: 'error', message: err.message || 'حدث خطأ أثناء تسجيل المخالفة' });
    } finally {
      setIsModalPending(false);
      setPendingEmpIds((prevSet) => {
        const nextSet = new Set(prevSet);
        nextSet.delete(empId);
        return nextSet;
      });
    }
  }

  async function onConfirmDeliveryAllowance() {
    if (!recordDeliveryAllowanceAction) return;
    setFeedback(null);
    const empId = deliveryModal.employeeId;
    const prev = displayRows;

    setDisplayRows((current) =>
      current.map((r) =>
        r.employee.id === empId
          ? {
              ...r,
              attendance: r.attendance
                ? {
                    ...r.attendance,
                    deliveryAllowance: deliveryModal.amount,
                    deliveryReason: deliveryModal.reason,
                  }
                : null,
            }
          : r
      )
    );
    setDeliveryModal((m) => ({ ...m, open: false }));

    setIsModalPending(true);
    setPendingEmpIds((prevSet) => new Set(prevSet).add(empId));
    try {
      applyRow(await recordDeliveryAllowanceAction(
        empId,
        selectedDate,
        Number(deliveryModal.amount) || 0,
        deliveryModal.reason
      ), selectedDate);
      setFeedback({
        type: 'success',
        message: deliveryModal.amount > 0
          ? `✓ تم بنجاح تسجيل بدل توصيل بمبلغ ${deliveryModal.amount} د.أ للموظف (${deliveryModal.reason})`
          : '✓ تم إلغاء/تصفير بدل التوصيل للموظف',
      });
    } catch (err: any) {
      restoreRow(prev, empId, selectedDate);
      setFeedback({ type: 'error', message: err.message || 'حدث خطأ أثناء تسجيل بدل التوصيل' });
    } finally {
      setIsModalPending(false);
      setPendingEmpIds((prevSet) => {
        const nextSet = new Set(prevSet);
        nextSet.delete(empId);
        return nextSet;
      });
    }
  }

  async function onBulkMarkRemainingPresent() {
    if (!bulkMarkPresentAction) return;
    setFeedback(null);
    const prev = displayRows;

    // Instant optimistic update for all unmarked
    setDisplayRows((current) =>
      current.map((r) =>
        !r.isMarked && !r.isLocked
          ? {
              ...r,
              isMarked: true,
              attendanceType: 'PRESENT',
              lateMinutes: 0,
            }
          : r
      )
    );

    setIsSavingAll(true);
    try {
      const res = await bulkMarkPresentAction(selectedDate, true);
      setFeedback({
        type: 'success',
        message: `✓ تم تسجيل وترحيل حضور ${res.markedCount} موظفاً متبقياً كـ (حاضر في الموعد) وحفظهم بنجاح.`,
      });
    } catch (err: any) {
      setDisplayRows(prev);
      setFeedback({ type: 'error', message: err.message || 'حدث خطأ أثناء تسجيل الحضور الجماعي' });
    } finally {
      setIsSavingAll(false);
    }
  }

  async function onApproveAllDailyRecords() {
    if (!approveAllDailyAction) return;
    setFeedback(null);
    setIsSavingAll(true);
    try {
      const res = await approveAllDailyAction(selectedDate);
      setFeedback({
        type: 'success',
        message: `✓ تم بنجاح اعتماد وترحيل ${res.approvedCount} سجلاً مكتملاً لهذا اليوم.`,
      });
    } catch (err: any) {
      setFeedback({ type: 'error', message: err.message || 'حدث خطأ أثناء اعتماد السجلات' });
    } finally {
      setIsSavingAll(false);
    }
  }

  // Shift counts (calculated from optimistic displayRows)
  const morningCount = displayRows.filter((r) => getEmployeeShiftCode(r.scheduledIn || r.employee.workStartTime) === 'MORNING').length;
  const eveningCount = displayRows.filter((r) => getEmployeeShiftCode(r.scheduledIn || r.employee.workStartTime) === 'EVENING').length;

  // Filter rows
  const filteredRows = displayRows.filter((r) => {
    const matchDept = !filterDept || r.employee.department === filterDept;
    const matchSearch =
      !searchQuery ||
      r.employee.name.toLowerCase().includes(searchQuery.toLowerCase()) ||
      r.employee.employeeNo.toLowerCase().includes(searchQuery.toLowerCase());
    const empShiftCode = getEmployeeShiftCode(r.scheduledIn || r.employee.workStartTime);
    const matchShift = filterShift === 'ALL' || empShiftCode === filterShift;
    return matchDept && matchSearch && matchShift;
  });

  // Calculate statistics from optimistic state
  const totalCount = filteredRows.length;
  const presentCount = filteredRows.filter((r) => r.attendanceType === 'PRESENT' && r.lateMinutes === 0).length;
  const lateCount = filteredRows.filter((r) => r.attendanceType === 'PRESENT' && r.lateMinutes > 0).length;
  const excusedCount = filteredRows.filter((r) => r.attendanceType === 'EXCUSED_ABSENCE').length;
  const sickCount = filteredRows.filter(r => r.leaveType === 'SICK' && ['PAID_LEAVE', 'UNPAID_LEAVE'].includes(r.attendanceType || '')).length;
  const annualCount = filteredRows.filter(r => r.leaveType === 'ANNUAL' && ['PAID_LEAVE', 'UNPAID_LEAVE'].includes(r.attendanceType || '')).length;
  const leaveCount = filteredRows.filter(r => ['PAID_LEAVE', 'UNPAID_LEAVE'].includes(r.attendanceType || '')).length;
  const unexcusedCount = filteredRows.filter((r) => r.attendanceType === 'UNEXCUSED_ABSENCE' || r.attendanceType === 'ABSENT').length;
  const earlyDepartureCount = filteredRows.filter((r) => r.earlyDeparture).length;
  const unmarkedCount = filteredRows.filter((r) => !r.isMarked).length;
  const penaltyCount = filteredRows.filter((r) => r.attendance && Number(r.attendance.penaltyAmount) > 0).length;
  const penaltyTotal = filteredRows.reduce((acc, r) => acc + (Number(r.attendance?.penaltyAmount) || 0), 0);
  const deliveryCount = filteredRows.filter((r) => r.attendance && Number(r.attendance.deliveryAllowance) > 0).length;
  const deliveryTotal = filteredRows.reduce((acc, r) => acc + (Number(r.attendance?.deliveryAllowance) || 0), 0);

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div><h1 className="page-heading">الحضور والدوام</h1><p className="page-description">سجل حضور الموظفين والإجازات، وتابع حالة كل يوم من مكان واحد.</p></div>
        <div className="flex flex-wrap items-end gap-3">
          <Link href={`/attendance/print?date=${selectedDate}`} prefetch={false} className="win-btn"><Printer size={16} />طباعة اليوم</Link>
          <MonthlyAttendancePrintLink key={selectedDate.slice(0, 7)} defaultMonth={selectedDate.slice(0, 7)} />
        </div>
      </div>
      {feedback && <div role={feedback.type === 'error' ? 'alert' : 'status'} className={`flex items-center justify-between gap-3 rounded-xl border p-3 text-sm ${feedback.type === 'success' ? 'border-emerald-100 bg-emerald-50 text-emerald-800' : 'border-rose-100 bg-rose-50 text-rose-800'}`}>
        <span>{feedback.message}</span><button type="button" onClick={() => setFeedback(null)} aria-label="إغلاق التنبيه" className="px-2 text-lg">×</button>
      </div>}
      <div className="grid grid-cols-3 gap-3 xl:grid-cols-6">
        {[
          { label: 'إجمالي الموظفين', value: totalCount, color: 'text-slate-800' },
          { label: 'حاضر', value: presentCount, color: 'text-emerald-600' },
          { label: 'متأخر', value: lateCount, color: 'text-amber-600' },
          { label: 'غياب', value: excusedCount + unexcusedCount, color: 'text-rose-600' },
          { label: 'إجازة', value: leaveCount, color: 'text-violet-600' },
          { label: 'غير مسجل', value: isFriday ? 0 : unmarkedCount, color: 'text-slate-400' },
        ].map(item => <div key={item.label} className="surface-card px-4 py-4"><p className="text-xs text-slate-400">{item.label}</p><p className={`mt-2 text-2xl font-bold ${item.color}`}>{item.value}</p></div>)}
      </div>
      <section className="surface-card overflow-hidden">
        <div className="flex flex-wrap items-center justify-between gap-4 border-b border-slate-100 p-4 sm:p-5">
          <div className="flex flex-wrap items-center gap-2">
            <CalendarDays size={18} className="ml-1 text-[#2169A6]" />
            <label htmlFor="attendance-date" className="sr-only">تاريخ الحضور</label>
            <input id="attendance-date" type="date" value={selectedDate} onChange={e => handleDateChange(e.target.value)} className="win-input w-40" disabled={isNavigating} />
            <button type="button" aria-label="اليوم السابق" disabled={isNavigating} onClick={handlePrevDay} className="win-btn px-2"><ChevronRight size={16} /></button>
            <button type="button" disabled={isNavigating} onClick={handleToday} className="win-btn">اليوم</button>
            <button type="button" aria-label="اليوم التالي" disabled={isNavigating} onClick={handleNextDay} className="win-btn px-2"><ChevronLeft size={16} /></button>
          </div>
          <div className="flex flex-wrap gap-2">
            {bulkMarkPresentAction && unmarkedCount > 0 && !isFriday && <button type="button" disabled={isSavingAll || isNavigating || pendingEmpIds.size > 0} onClick={onBulkMarkRemainingPresent} className="win-btn text-xs">تسجيل المتبقين حضورًا ({unmarkedCount})</button>}
            {canApprove && <button type="button" disabled={isSavingAll || isNavigating || pendingEmpIds.size > 0} onClick={onApproveAllDailyRecords} className="inline-flex min-h-10 items-center gap-2 rounded-lg bg-[#2169A6] px-4 py-2 text-xs font-semibold text-white hover:bg-[#195687] disabled:opacity-40"><Check size={16} />{isSavingAll ? 'جارٍ الحفظ...' : 'اعتماد سجلات اليوم'}</button>}
          </div>
        </div>
        {isFriday && <p className="border-b border-blue-100 bg-blue-50 px-5 py-3 text-xs text-blue-800">الجمعة عطلة أسبوعية مدفوعة. سجّل العمل الإضافي لمن حضر فقط من قائمة «المزيد».</p>}
        <div className="flex flex-wrap items-center justify-between gap-3 p-4 sm:p-5">
          <div className="flex flex-wrap gap-3">
            <div className="relative"><Search size={16} className="pointer-events-none absolute right-3 top-3 text-slate-400" /><input aria-label="البحث عن موظف" value={searchQuery} onChange={e => setSearchQuery(e.target.value)} placeholder="ابحث بالاسم أو الرقم الوظيفي" className="win-input w-64 pr-9" /></div>
            <select aria-label="تصفية القسم" value={filterDept} onChange={e => setFilterDept(e.target.value)} className="win-input"><option value="">جميع الأقسام</option>{departments.map(department => <option key={department} value={department}>{department}</option>)}</select>
          </div>
          <div className="inline-flex rounded-lg bg-slate-100 p-1 text-xs">{([
            ['ALL', 'الجميع', displayRows.length], ['MORNING', 'صباحي', morningCount], ['EVENING', 'مسائي', eveningCount],
          ] as const).map(([value, label, count]) => <button key={value} type="button" onClick={() => setFilterShift(value)} aria-pressed={filterShift === value} className={`rounded-md px-3 py-2 ${filterShift === value ? 'bg-white font-semibold text-[#2169A6] shadow-sm' : 'text-slate-500'}`}>{label}<span className="mr-2 text-[10px] opacity-60">{count}</span></button>)}</div>
        </div>
        <div className={`max-h-[65vh] overflow-auto ${isNavigating ? 'opacity-50' : ''}`} aria-busy={isNavigating}>
          <table className="win-table attendance-table"><caption className="sr-only">سجل الحضور والغياب ليوم {selectedDate}</caption>
            <thead><tr>{['الموظف', 'الوردية', 'حالة الحضور', 'العمل المسجل', 'الإجراءات', 'المغادرة'].map(label => <th key={label}>{label}</th>)}</tr></thead>
            <tbody>{!filteredRows.length && <tr><td colSpan={6} className="p-12 text-center text-slate-400">لا يوجد موظفون مطابقون للبحث.</td></tr>}
              {filteredRows.map(row => {
                const emp = row.employee, att = row.attendance, pending = pendingEmpIds.has(emp.id) || isSavingAll || isNavigating;
                const locked = !!row.isLocked, onLeave = ['PAID_LEAVE', 'UNPAID_LEAVE'].includes(row.attendanceType || '');
                const status = !row.isMarked ? (isFriday ? 'عطلة أسبوعية' : 'غير مسجل') : row.attendanceType === 'HOLIDAY' ? 'عطلة رسمية' : row.attendanceType === 'PRESENT' ? (row.lateMinutes ? 'متأخر' : 'حاضر') : onLeave ? (row.leaveType === 'SICK' ? 'إجازة مرضية' : row.leaveType === 'ANNUAL' ? 'إجازة سنوية' : 'إجازة') : row.attendanceType === 'EXCUSED_ABSENCE' ? 'غياب بعذر' : 'غياب بدون عذر';
                return <tr key={emp.id} aria-busy={pending}>
                  <td className="min-w-[190px]"><div className="flex items-center gap-3"><span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-slate-100 text-sm font-semibold text-slate-500">{emp.name.trim()[0]}</span><div><p className="font-semibold text-slate-800">{emp.name}</p><p className="mt-0.5 text-[11px] text-slate-400">{emp.employeeNo} · {emp.department} · {emp.employmentType === 'DAILY_WORKER' ? 'مياومة' : emp.employmentType === 'PROBATIONARY' ? 'تجربة' : 'مثبت'}</p></div></div></td>
                  <td><span className="text-xs text-slate-500">{getEmployeeShiftCode(row.scheduledIn) === 'EVENING' ? 'مسائية' : 'صباحية'}</span><p dir="ltr" className="mt-1 whitespace-nowrap text-right font-mono text-xs text-slate-700">{row.scheduledIn.slice(0, 5)} – {row.scheduledOut.slice(0, 5)}</p></td>
                  <td className="min-w-[145px]"><Badge variant={!row.isMarked || row.attendanceType === 'HOLIDAY' ? 'draft' : onLeave ? 'approved' : row.attendanceType === 'PRESENT' ? row.lateMinutes ? 'pending' : 'active' : 'danger'}>{status}</Badge>
                    {onLeave && <p className={`mt-1 text-[11px] ${Number(att?.unpaidDays) > 0 ? 'text-rose-600' : 'text-emerald-600'}`}>{Number(att?.unpaidDays) > 0 ? `${att?.unpaidDays} يوم بدون أجر` : 'مدفوعة دون خصم الغياب'}</p>}
                    {row.lateMinutes > 0 && <p className="mt-1 text-xs text-amber-600">{formatDurationArabic(row.lateMinutes)}</p>}
                    {row.earlyDeparture && <p className="mt-1 text-[11px] text-slate-400">مغادرة مبكرة: {formatDurationArabic(row.earlyDepartureMinutes)}</p>}
                  </td>
                  <td className="min-w-[100px] text-xs text-slate-500">{row.workedMinutes ? formatDurationArabic(row.workedMinutes) : '—'}
                    {Number(att?.approvedOtHours) > 0 && <p className="mt-1 text-violet-600">+{att?.approvedOtHours} س إضافي</p>}
                    {Number(att?.penaltyAmount) > 0 && <p className="mt-1 text-rose-600">مخالفة: {Number(att?.penaltyAmount).toFixed(1)} د.أ</p>}
                    {Number(att?.deliveryAllowance) > 0 && <p className="mt-1 text-emerald-600">توصيل: {Number(att?.deliveryAllowance).toFixed(1)} د.أ</p>}
                  </td>
                  <td>{locked ? <span className="inline-flex items-center gap-1 text-xs text-slate-400"><LockKeyhole size={13} />مقفل لاعتماد الراتب</span> : <div className="flex items-center gap-1.5">
                    <button type="button" disabled={pending || onLeave} onClick={() => onMarkPresent(emp.id)} className="inline-flex min-h-8 items-center gap-1 rounded-lg border border-emerald-100 bg-emerald-50 px-2.5 text-xs font-medium text-emerald-700 hover:bg-emerald-100 disabled:opacity-40"><Check size={13} />حضور</button>
                    <ActionMenu label="غياب" disabled={pending || onLeave} items={[
                      { label: 'غياب بعذر', description: 'يوم غير مدفوع وفق السياسة الحالية', onSelect: () => setExcusedModal({ open: true, employeeId: emp.id, employeeName: emp.name, reason: 'ظرف شخصي' }) },
                      { label: 'غياب بدون عذر', description: 'خصم يومين وفق السياسة الحالية', danger: true, onSelect: () => onMarkUnexcusedAbsent(emp.id) },
                    ]} />
                    {canApprove && markLeaveAction && <ActionMenu label="إجازة" disabled={pending} items={[
                      { label: 'إجازة مرضية', description: row.hasSickBalance ? `المتبقي: ${row.sickRemaining} يوم؛ الزائد بدون أجر` : 'أدخل الرصيد أولًا من شاشة الإجازات', onSelect: () => onMarkLeave(emp.id, 'SICK') },
                      { label: 'إجازة سنوية', description: row.hasAnnualBalance ? `المتبقي: ${row.annualRemaining} يوم` : 'أدخل الرصيد أولًا من شاشة الإجازات', onSelect: () => onMarkLeave(emp.id, 'ANNUAL') },
                      ...(att?.leaveId && cancelLeaveAction ? [{ label: 'إلغاء طلب الإجازة', description: 'إلغاء الطلب المرتبط وإعادة رصيده', danger: true, onSelect: () => onCancelLeave(emp.id, att.leaveId!) }] : []),
                    ]} />}
                    <ActionMenu label="المزيد" compact disabled={pending} items={[
                      { label: 'تسجيل تأخير', disabled: onLeave, onSelect: () => openLate(row) },
                      ...(updateOvertimeAction ? [{ label: 'ساعات إضافية', disabled: onLeave, onSelect: () => setOtModal({ open: true, employeeId: emp.id, employeeName: emp.name, otHours: Number(att?.approvedOtHours) || 1.5 }) }] : []),
                      ...(recordPenaltyAction ? [{ label: 'مخالفة مالية', onSelect: () => setPenaltyModal({ open: true, employeeId: emp.id, employeeName: emp.name, amount: Number(att?.penaltyAmount) || 5, reason: att?.penaltyReason || 'مخالفة تعليمات العمل' }) }] : []),
                      ...(recordDeliveryAllowanceAction ? [{ label: 'بدل توصيل', onSelect: () => setDeliveryModal({ open: true, employeeId: emp.id, employeeName: emp.name, amount: Number(att?.deliveryAllowance) || 5, reason: att?.deliveryReason || 'بدل توصيل' }) }] : []),
                    ]} />
                  </div>}</td>
                  <td>{row.attendanceType === 'PRESENT' && att && !locked ? <button type="button" disabled={pending} onClick={() => openDeparture(row)} className="win-btn min-h-8 whitespace-nowrap px-2.5 py-1 text-xs">{row.earlyDeparture ? 'تعديل المغادرة' : 'مغادرة مبكرة'}</button> : <span className="text-slate-300">—</span>}</td>
                </tr>;
              })}
            </tbody>
          </table>
        </div>
        <div className="flex flex-wrap items-center justify-between gap-3 border-t border-slate-100 px-5 py-3 text-xs text-slate-400"><span>{filteredRows.length} موظف · مرضية {sickCount} · سنوية {annualCount}</span><span>مغادرة مبكرة {earlyDepartureCount} · مخالفات {penaltyTotal.toFixed(1)} د.أ · توصيل {deliveryTotal.toFixed(1)} د.أ</span>{isNavigating && <span role="status">جارٍ تحميل اليوم...</span>}</div>
      </section>

      {/* Excused Absence Modal Dialog */}
      <Modal
        isOpen={excusedModal.open}
        onClose={() => setExcusedModal((prev) => ({ ...prev, open: false }))}
        title={`تسجيل غياب بعذر: ${excusedModal.employeeName}`}
      >
        <div className="space-y-3 text-xs">
          <div className="bg-[#FFFFE1] border border-[#808080] p-2 text-slate-800">
            <div>نوع الغياب: <strong>غياب بعذر (خصم يوم واحد من الراتب)</strong></div>
            <div className="text-[11px] text-slate-600 mt-0.5">
              يرجى إدخال أو اختيار سبب الغياب المبرر للتأثيث والمراجعة.
            </div>
          </div>

          <div>
            <label className="block font-bold text-black mb-1">سبب الغياب المبرر <span className="text-red-600">*</span></label>
            <input
              type="text"
              required
              value={excusedModal.reason}
              onChange={(e) => setExcusedModal((prev) => ({ ...prev, reason: e.target.value }))}
              placeholder="أدخل سبب الغياب تفصيلياً..."
              className="win-input w-full py-1.5 px-2 text-xs"
            />
          </div>

          <div className="flex justify-end gap-2 pt-2 border-t border-[#808080]">
            <button
              type="button"
              disabled={isModalPending || !excusedModal.reason.trim()}
              onClick={onConfirmExcusedAbsent}
              className="win-btn px-4 py-1 font-bold text-black"
            >
              {isModalPending ? 'جاري الحفظ...' : 'تأكيد تسجيل الغياب بعذر'}
            </button>
            <button
              type="button"
              onClick={() => setExcusedModal((prev) => ({ ...prev, open: false }))}
              className="win-btn px-3 py-1 text-slate-700"
            >
              إلغاء
            </button>
          </div>
        </div>
      </Modal>

      {/* Lateness Modal Dialog */}
      <Modal
        isOpen={lateModal.open}
        onClose={() => setLateModal((prev) => ({ ...prev, open: false }))}
        title={`تسجيل تأخير موظف: ${lateModal.employeeName}`}
      >
        <div className="space-y-3 text-xs">
          <div className="bg-[#FFFFE1] border border-[#808080] p-2 text-slate-800">
            <div>موعد الحضور المجدول: <strong>{lateModal.scheduledIn}</strong></div>
            <div className="text-[11px] text-slate-600 mt-0.5">
              يتم احتساب دقائق التأخير الفعلية بدقة تامة دون أي تقريب أو سماحية.
            </div>
          </div>

          <div>
            <label className="block font-bold text-black mb-1">متى حضر الموظف؟ (الوقت الفعلي)</label>
            <input
              type="time"
              value={lateModal.arrivalTime}
              onChange={(e) => setLateModal((prev) => ({ ...prev, arrivalTime: e.target.value }))}
              className="win-input w-full py-1.5 px-2 font-mono text-sm font-bold"
            />
          </div>

          {/* Quick calculated feedback */}
          {(() => {
            const diff = calculateLateMinutes(lateModal.scheduledIn, lateModal.arrivalTime);

            return (
              <div className="win-sunken p-2 bg-white text-center font-bold">
                {diff > 0 ? (
                  <span className="text-amber-800">
                    مدة التأخير المحسوبة: {formatDurationArabic(diff)} ({diff} دقيقة)
                  </span>
                ) : (
                  <span className="text-emerald-700">
                    لا يوجد تأخير (الوقت المدخل يسبق أو يطابق موعد البداية)
                  </span>
                )}
              </div>
            );
          })()}

          <div className="flex justify-end gap-2 pt-2 border-t border-[#808080]">
            <button
              type="button"
              disabled={isModalPending}
              onClick={onConfirmLate}
              className="win-btn px-4 py-1 font-bold text-black"
            >
              {isModalPending ? 'جاري الحفظ...' : 'تأكيد وحفظ التأخير'}
            </button>
            <button
              type="button"
              onClick={() => setLateModal((prev) => ({ ...prev, open: false }))}
              className="win-btn px-3 py-1 text-slate-700"
            >
              إلغاء
            </button>
          </div>
        </div>
      </Modal>

      {/* Early Departure Modal Dialog */}
      <Modal
        isOpen={earlyDepartureModal.open}
        onClose={() => setEarlyDepartureModal((prev) => ({ ...prev, open: false }))}
        title={`تسجيل مغادرة مبكرة: ${earlyDepartureModal.employeeName}`}
      >
        <div className="space-y-3 text-xs">
          <div className="bg-[#FFFFE1] border border-[#808080] p-2 text-slate-800">
            <div>موعد نهاية الدوام المجدول: <strong>{earlyDepartureModal.scheduledOut}</strong></div>
            <div className="text-[11px] text-slate-600 mt-0.5">
              كل دقيقة مغادرة قبل موعد انتهاء الدوام يتم احتسابها في الخصم دون مسامحة. حالة الحضور تظل (حاضر).
            </div>
          </div>

          <div>
            <label className="block font-bold text-black mb-1">وقت المغادرة والانصراف الفعلي</label>
            <input
              type="time"
              value={earlyDepartureModal.departureTime}
              onChange={(e) =>
                setEarlyDepartureModal((prev) => ({ ...prev, departureTime: e.target.value }))
              }
              className="win-input w-full py-1.5 px-2 font-mono text-sm font-bold"
            />
          </div>

          <div>
            <label className="block font-bold text-black mb-1">سبب المغادرة</label>
            <select
              value={earlyDepartureModal.reason}
              onChange={(e) =>
                setEarlyDepartureModal((prev) => ({ ...prev, reason: e.target.value }))
              }
              className="win-input w-full py-1.5 px-2 text-xs"
            >
              <option value="شخصي">إذن شخصي</option>
              <option value="طبي">ظرف صحي / طبي</option>
              <option value="عمل رسمي">مهمة عمل خارجية رسمية</option>
              <option value="طارئ">ظرف عائلي طارئ</option>
              <option value="أخرى">سبب آخر</option>
            </select>
          </div>

          {/* Quick calculated feedback */}
          {(() => {
            const diff = calculateEarlyDepartureMinutes(
              earlyDepartureModal.scheduledOut,
              earlyDepartureModal.departureTime
            );

            return (
              <div className="win-sunken p-2 bg-white text-center font-bold">
                {diff > 0 ? (
                  <span className="text-blue-800">
                    مدة المغادرة المبكرة: {formatDurationArabic(diff)} ({diff} دقيقة)
                  </span>
                ) : (
                  <span className="text-emerald-700">
                    لا توجد مغادرة مبكرة (وقت الانصراف بعد أو يطابق نهاية الدوام)
                  </span>
                )}
              </div>
            );
          })()}

          <div className="flex justify-end gap-2 pt-2 border-t border-[#808080]">
            <button
              type="button"
              disabled={isModalPending}
              onClick={onConfirmEarlyDeparture}
              className="win-btn px-4 py-1 font-bold text-black"
            >
              {isModalPending ? 'جاري الحفظ...' : 'تسجيل المغادرة'}
            </button>
            <button
              type="button"
              onClick={() => setEarlyDepartureModal((prev) => ({ ...prev, open: false }))}
              className="win-btn px-3 py-1 text-slate-700"
            >
              إلغاء
            </button>
          </div>
        </div>
      </Modal>

      {/* Overtime Hours Modal Dialog */}
      <Modal
        isOpen={otModal.open}
        onClose={() => setOtModal((prev) => ({ ...prev, open: false }))}
        title={`تسجيل عمل إضافي: ${otModal.employeeName}`}
      >
        <div className="space-y-3 text-xs">
          <div className="bg-[#E6F0FA] border border-[#2169A6] p-2 text-slate-800">
            <div>تاريخ الحضور: <strong>{selectedDate}</strong></div>
            <div className="text-[11px] text-slate-600 mt-0.5">
              يتم احتساب أجر الساعات الإضافية المعتمدة تلقائياً بناءً على سعر الساعة الإضافية المحدد في عقد الموظف وتضاف لصافي الراتب الشهري.
            </div>
          </div>

          <div>
            <label className="block font-bold text-black mb-1">عدد ساعات العمل الإضافي المعتمدة</label>
            <input
              type="number"
              step="0.5"
              min="0"
              max="24"
              value={otModal.otHours}
              onChange={(e) =>
                setOtModal((prev) => ({ ...prev, otHours: parseFloat(e.target.value) || 0 }))
              }
              className="win-input w-full py-1.5 px-2 font-mono text-sm font-bold"
            />
          </div>

          <div className="flex justify-end gap-2 pt-2 border-t border-[#808080]">
            <button
              type="button"
              disabled={isModalPending}
              onClick={onConfirmOvertime}
              className="win-btn px-4 py-1 font-bold text-black"
            >
              {isModalPending ? 'جاري الحفظ...' : 'اعتماد وحفظ الساعات'}
            </button>
            <button
              type="button"
              onClick={() => setOtModal((prev) => ({ ...prev, open: false }))}
              className="win-btn px-3 py-1 text-slate-700"
            >
              إلغاء
            </button>
          </div>
        </div>
      </Modal>

      {/* Disciplinary Penalty Modal Dialog */}
      <Modal
        isOpen={penaltyModal.open}
        onClose={() => setPenaltyModal((prev) => ({ ...prev, open: false }))}
        title={`🚨 تسجيل عقوبة مالية / خصم مخالفة: ${penaltyModal.employeeName}`}
      >
        <div className="space-y-3 text-xs">
          <div className="bg-[#FFF0F0] border border-[#DC2626] p-2 text-rose-950">
            <div className="font-bold flex items-center gap-1.5 text-rose-900">
              <span>⚠️</span>
              <span>عقوبة مالية مباشرة ليوم ({selectedDate})</span>
            </div>
            <div className="text-[11px] text-rose-800 mt-0.5 leading-relaxed">
              يتم خصم هذا المبلغ مباشرة كعقوبة مخالفة مالية على الموظف في هذا اليوم وترحيله تلقائياً لكشف ومسيرات الرواتب الشهرية.
            </div>
          </div>

          <div>
            <label className="block font-bold text-black mb-1">قيمة الخصم العقابي (دينار أردني)</label>
            <input
              type="number"
              step="0.5"
              min="0"
              max="500"
              value={penaltyModal.amount}
              onChange={(e) =>
                setPenaltyModal((prev) => ({ ...prev, amount: parseFloat(e.target.value) || 0 }))
              }
              className="win-input w-full py-1.5 px-2 font-mono text-sm font-bold text-rose-700"
              placeholder="0.000"
            />
          </div>

          <div>
            <label className="block font-bold text-black mb-1">سبب وتفاصيل المخالفة</label>
            <div className="flex flex-wrap gap-1 mb-1.5">
              {[
                'إتلاف بضاعة أو كراتين',
                'مخالفة تعليمات العمل والسلامة',
                'إهمال وتقصير في المهام',
                'شجار أو سوء سلوك',
                'تلف أدوات أو معدات المصنع',
              ].map((reasonPreset) => (
                <button
                  key={reasonPreset}
                  type="button"
                  onClick={() => setPenaltyModal((prev) => ({ ...prev, reason: reasonPreset }))}
                  className="win-btn text-[10px] px-1.5 py-0.5 bg-rose-50 text-rose-900"
                >
                  + {reasonPreset}
                </button>
              ))}
            </div>
            <input
              type="text"
              value={penaltyModal.reason}
              onChange={(e) =>
                setPenaltyModal((prev) => ({ ...prev, reason: e.target.value }))
              }
              className="win-input w-full py-1.5 px-2 text-xs"
              placeholder="اكتب سبب أو تفاصيل المخالفة هنا..."
            />
          </div>

          <div className="flex justify-between items-center gap-2 pt-2 border-t border-[#808080]">
            {penaltyModal.amount > 0 && (
              <button
                type="button"
                disabled={isModalPending}
                onClick={() => setPenaltyModal((prev) => ({ ...prev, amount: 0 }))}
                className="win-btn px-2 py-1 text-[11px] text-slate-700"
                title="تصفير المبلغ لإلغاء المخالفة"
              >
                تصفير المبلغ (0)
              </button>
            )}
            <div className="flex items-center gap-2 mr-auto">
              <button
                type="button"
                disabled={isModalPending}
                onClick={onConfirmPenalty}
                className="win-btn px-4 py-1 font-bold text-rose-950 bg-rose-100 ring-1 ring-rose-500"
              >
                {isModalPending ? 'جاري الحفظ...' : penaltyModal.amount > 0 ? 'اعتماد وحفظ الخصم' : 'إلغاء وتصفير الخصم'}
              </button>
              <button
                type="button"
                onClick={() => setPenaltyModal((prev) => ({ ...prev, open: false }))}
                className="win-btn px-3 py-1 text-slate-700"
              >
                إغلاق
              </button>
            </div>
          </div>
        </div>
      </Modal>

      {/* Delivery Allowance Modal Dialog */}
      <Modal
        isOpen={deliveryModal.open}
        onClose={() => setDeliveryModal((prev) => ({ ...prev, open: false }))}
        title={`⛽ تسجيل بدل توصيل نقدي: ${deliveryModal.employeeName}`}
      >
        <div className="space-y-3 text-xs">
          <div className="bg-[#FFFDF0] border border-[#CA8A04] p-2 text-amber-950">
            <div className="font-bold flex items-center gap-1.5 text-amber-900">
              <span>⛽</span>
              <span>بدل توصيل بالسيارة الخاصة ليوم ({selectedDate})</span>
            </div>
            <div className="text-[11px] text-amber-900 mt-0.5 leading-relaxed">
              يُصرف هذا البدل للعامل عند استخدامه سيارته الخاصة لخدمة المصنع (مثل إحضار ديزل للرافعة الشوكية أو شراء مستلزمات)، ويضاف مباشرة لصافي راتبه الشهري.
            </div>
          </div>

          <div>
            <label className="block font-bold text-black mb-1">قيمة بدل التوصيل (دينار أردني)</label>
            <input
              type="number"
              step="0.5"
              min="0"
              max="500"
              value={deliveryModal.amount}
              onChange={(e) =>
                setDeliveryModal((prev) => ({ ...prev, amount: parseFloat(e.target.value) || 0 }))
              }
              className="win-input w-full py-1.5 px-2 font-mono text-sm font-bold text-amber-800"
              placeholder="0.000"
            />
          </div>

          <div>
            <label className="block font-bold text-black mb-1">بيان مهمة التوصيل والمشوار</label>
            <div className="flex flex-wrap gap-1 mb-1.5">
              {[
                'إحضار ديزل للرافعة الشوكية',
                'نقل بضائع أو طلبيات مستعجلة',
                'شراء قطع غيار ومستلزمات المصنع',
                'مشوار عمل خارجي بالسيارة الخاصة',
              ].map((reasonPreset) => (
                <button
                  key={reasonPreset}
                  type="button"
                  onClick={() => setDeliveryModal((prev) => ({ ...prev, reason: reasonPreset }))}
                  className="win-btn text-[10px] px-1.5 py-0.5 bg-amber-50 text-amber-950"
                >
                  + {reasonPreset}
                </button>
              ))}
            </div>
            <input
              type="text"
              value={deliveryModal.reason}
              onChange={(e) =>
                setDeliveryModal((prev) => ({ ...prev, reason: e.target.value }))
              }
              className="win-input w-full py-1.5 px-2 text-xs"
              placeholder="اكتب بيان المشوار هنا..."
            />
          </div>

          <div className="flex justify-between items-center gap-2 pt-2 border-t border-[#808080]">
            {deliveryModal.amount > 0 && (
              <button
                type="button"
                disabled={isModalPending}
                onClick={() => setDeliveryModal((prev) => ({ ...prev, amount: 0 }))}
                className="win-btn px-2 py-1 text-[11px] text-slate-700"
                title="تصفير المبلغ لإلغاء البدل"
              >
                تصفير المبلغ (0)
              </button>
            )}
            <div className="flex items-center gap-2 mr-auto">
              <button
                type="button"
                disabled={isModalPending}
                onClick={onConfirmDeliveryAllowance}
                className="win-btn px-4 py-1 font-bold text-amber-950 bg-amber-100 ring-1 ring-amber-500"
              >
                {isModalPending ? 'جاري الحفظ...' : deliveryModal.amount > 0 ? 'اعتماد وحفظ البدل' : 'إلغاء وتصفير البدل'}
              </button>
              <button
                type="button"
                onClick={() => setDeliveryModal((prev) => ({ ...prev, open: false }))}
                className="win-btn px-3 py-1 text-slate-700"
              >
                إغلاق
              </button>
            </div>
          </div>
        </div>
      </Modal>
    </div>
  );
}
