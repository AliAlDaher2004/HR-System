import { getCurrentUser } from '@/lib/auth/session';
import { redirect } from 'next/navigation';
import { getMonthlyAttendancePrintSheets } from '@/lib/services/attendance-service';
import { monthPeriod } from '@/lib/utils/month-period';
import { AttendanceDayPrintSheet } from '@/components/attendance/AttendanceDayPrintSheet';
import { AttendancePrintStyles } from '@/components/attendance/AttendancePrintStyles';
import { MonthlyAttendancePrintToolbar } from '@/components/attendance/MonthlyAttendancePrintToolbar';

// Monthly reports may include several thousand employee-day records.
export const maxDuration = 60;

export default async function MonthlyAttendancePrintPage({ searchParams }: {
  searchParams: Promise<{ month?: string; shift?: string; department?: string; autoprint?: string }>;
}) {
  const user = await getCurrentUser();
  if (!user) redirect('/login');
  const params = await searchParams;
  const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Amman', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
  let month = params.month || today.slice(0, 7);
  try { monthPeriod(month); } catch { month = today.slice(0, 7); }
  const shift = params.shift === 'MORNING' || params.shift === 'EVENING' ? params.shift : 'ALL';
  const department = params.department || '';
  // Fetch the full department list once, then filter the rendered report.
  const report = await getMonthlyAttendancePrintSheets(user, month, { shift });
  return <div className="attendance-month-print space-y-6 bg-slate-100 p-4 print:space-y-0 print:bg-white" dir="rtl">
    <AttendancePrintStyles />
    <MonthlyAttendancePrintToolbar month={month} shift={shift} department={department} departments={report.departments} autoPrint={params.autoprint === '1'} />
    <div className="space-y-8 print:space-y-0">
      {report.days.map(day => <AttendanceDayPrintSheet key={day.workDate} selectedDate={day.workDate}
        rows={department ? day.rows.filter(row => row.employee.department === department) : day.rows}
        companyName={report.settings?.companyName || 'الشركة'} country={report.settings?.country || 'المملكة الأردنية الهاشمية'}
        currentShift={shift} currentDept={department} showUnmarked />)}
    </div>
  </div>;
}
