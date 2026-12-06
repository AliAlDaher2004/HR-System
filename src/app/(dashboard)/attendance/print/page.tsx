import React from 'react';
import { getCurrentUser } from '@/lib/auth/session';
import { redirect } from 'next/navigation';
import { getDailyAttendanceSheet } from '@/lib/services/attendance-service';
import { getSystemSettings } from '@/lib/services/settings-service';
import { getEmployeeShiftCode } from '@/lib/utils/shift';
import { AttendanceDayPrintSheet } from '@/components/attendance/AttendanceDayPrintSheet';
import { AttendancePrintStyles } from '@/components/attendance/AttendancePrintStyles';
import { PrintAttendanceToolbar } from '@/components/attendance/PrintAttendanceToolbar';

export default async function PrintDailyAttendancePage({
  searchParams,
}: {
  searchParams: Promise<{
    date?: string;
    shift?: 'ALL' | 'MORNING' | 'EVENING';
    department?: string;
  }>;
}) {
  const user = await getCurrentUser();
  if (!user) redirect('/login');

  const resolvedParams = await searchParams;
  const todayStr = new Date().toISOString().split('T')[0];
  const selectedDate = resolvedParams.date || todayStr;
  const currentShift = resolvedParams.shift || 'ALL';
  const currentDept = resolvedParams.department || '';

  const [settings, dailyRows] = await Promise.all([
    getSystemSettings(),
    getDailyAttendanceSheet(user, selectedDate),
  ]);

  const departments = Array.from(new Set(dailyRows.map((r: any) => r.employee.department))).filter(Boolean) as string[];

  // Shift counts
  const totalCount = dailyRows.length;
  const morningCount = dailyRows.filter(
    (r: any) => getEmployeeShiftCode(r.scheduledIn || r.employee.workStartTime) === 'MORNING'
  ).length;
  const eveningCount = dailyRows.filter(
    (r: any) => getEmployeeShiftCode(r.scheduledIn || r.employee.workStartTime) === 'EVENING'
  ).length;

  // Filter rows
  let filteredRows = dailyRows;
  if (currentShift === 'MORNING') {
    filteredRows = filteredRows.filter(
      (r: any) => getEmployeeShiftCode(r.scheduledIn || r.employee.workStartTime) === 'MORNING'
    );
  } else if (currentShift === 'EVENING') {
    filteredRows = filteredRows.filter(
      (r: any) => getEmployeeShiftCode(r.scheduledIn || r.employee.workStartTime) === 'EVENING'
    );
  }

  if (currentDept) {
    filteredRows = filteredRows.filter((r: any) => r.employee.department === currentDept);
  }

  const companyName = settings?.companyName || 'شركة التقنية والحلول المتقدمة';
  const country = settings?.country || 'المملكة الأردنية الهاشمية';

  return (
    <div className="min-h-screen bg-slate-100 py-4 px-3 flex flex-col items-center print:bg-white print:p-0 print:m-0 print:block" dir="rtl">
      <AttendancePrintStyles />

      {/* Action / Filter Bar (Client Component, hidden when printing) */}
      <PrintAttendanceToolbar
        currentDate={selectedDate}
        currentShift={currentShift}
        currentDept={currentDept}
        totalCount={totalCount}
        morningCount={morningCount}
        eveningCount={eveningCount}
        departments={departments}
      />

      <AttendanceDayPrintSheet selectedDate={selectedDate} rows={filteredRows} companyName={companyName} country={country}
        currentShift={currentShift} currentDept={currentDept} />
    </div>
  );
}
