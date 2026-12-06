import React from 'react';
import type { getDailyAttendanceSheet } from '@/lib/services/attendance-service';

type PrintRow = Awaited<ReturnType<typeof getDailyAttendanceSheet>>[number];
export function AttendanceDayPrintSheet({ selectedDate, rows: filteredRows, companyName, country, currentShift = 'ALL', currentDept = '', showUnmarked = false }: {
  selectedDate: string; rows: PrintRow[]; companyName: string; country: string;
  currentShift?: 'ALL' | 'MORNING' | 'EVENING'; currentDept?: string; showUnmarked?: boolean;
}) {
  const weekday = new Intl.DateTimeFormat('ar-JO', { weekday: 'long', timeZone: 'UTC' }).format(new Date(selectedDate + 'T12:00:00Z'));
  const shiftTitle = currentShift === 'MORNING' ? 'الوردية الصباحية' : currentShift === 'EVENING' ? 'الوردية المسائية' : 'جميع الورديات';
  return (
      <div className="attendance-day-sheet print-container w-full max-w-[900px] bg-white p-6 shadow-sm border border-slate-300 print:shadow-none print:border-none print:p-0">
        {/* Document Header */}
        <div className="company-header border-b-2 border-slate-900 pb-3 mb-3">
          <div className="flex justify-between items-center">
            <div className="text-right">
              <h1 className="text-lg font-bold text-slate-900">{companyName}</h1>
              <div className="text-xs text-slate-600 font-semibold">{country}</div>
              <div className="text-xs text-slate-500 font-medium mt-0.5">إدارة الموارد البشرية - سجل الدوام والرقابة</div>
            </div>

            <div className="text-center">
              <div className="inline-block px-4 py-1 rounded bg-slate-100 border border-slate-300 mb-1">
                <h2 className="text-sm font-bold text-slate-900">
                  سجل وكشف الحضور والانصراف اليومي الرسمي
                </h2>
              </div>
              <div className="text-xs font-bold text-blue-950 flex items-center justify-center gap-1.5">
                <span>ليوم {weekday} الموافق:</span>
                <span className="font-mono underline">{selectedDate}</span>
                <span>| {shiftTitle}</span>
                {currentDept && <span>- قسم: {currentDept}</span>}
              </div>
            </div>
          </div>
        </div>

        {/* Printable Daily Attendance Table */}
        <div className="attendance-table-scroll overflow-x-auto">
          <table className="print-table w-full text-right text-xs border-collapse border border-slate-700 table-fixed">
            <thead>
              <tr><th colSpan={10} className="border border-slate-600 py-2 text-center font-bold">
                {selectedDate} — {weekday} — {shiftTitle}{currentDept ? ` — قسم: ${currentDept}` : ''}
              </th></tr>
              <tr className="bg-slate-100 text-slate-900">
                <th className="border border-slate-600 py-2.5 px-1 text-center font-bold w-[4%]">#</th>
                <th className="border border-slate-600 py-2.5 px-1 text-center font-bold w-[10%]">الرقم</th>
                <th className="border border-slate-600 py-2.5 px-2 text-right font-bold w-[24%]">اسم الموظف</th>
                <th className="border border-slate-600 py-2.5 px-1 text-center font-bold w-[12%]">حالة الحضور</th>
                <th className="border border-slate-600 py-2.5 px-1 text-center font-mono font-bold w-[9%]">الدخول</th>
                <th className="border border-slate-600 py-2.5 px-1 text-center font-mono font-bold w-[9%]">الخروج</th>
                <th className="border border-slate-600 py-2.5 px-1 text-center font-bold w-[7%]">التأخير</th>
                <th className="border border-slate-600 py-2.5 px-1 text-center font-bold w-[7%]">مغادرة</th>
                <th className="border border-slate-600 py-2.5 px-1 text-center font-bold w-[6%]">إضافي</th>
                <th className="border border-slate-600 py-2.5 px-1 text-center font-bold w-[12%]">توقيع الموظف</th>
              </tr>
            </thead>
            <tbody>
              {filteredRows.length === 0 ? (
                <>
                  {Array.from({ length: 15 }).map((_, i) => (
                    <tr key={`empty-blank-${i}`} className="border-b border-slate-300 h-10 print:h-[30px] bg-white">
                      <td className="border border-slate-400 text-center font-mono text-slate-400">{i + 1}</td>
                      <td className="border border-slate-400 text-center"></td>
                      <td className="border border-slate-400 px-2"></td>
                      <td className="border border-slate-400 text-center"></td>
                      <td className="border border-slate-400 text-center"></td>
                      <td className="border border-slate-400 text-center"></td>
                      <td className="border border-slate-400 text-center"></td>
                      <td className="border border-slate-400 text-center"></td>
                      <td className="border border-slate-400 text-center"></td>
                      <td className="border border-slate-400 text-center bg-slate-50/50"></td>
                    </tr>
                  ))}
                </>
              ) : (
                <>
                  {filteredRows.map((row: any, index: number) => {
                    const emp = row.employee;
                    const att = row.attendance;

                    // Extract clockIn and clockOut times (no dashes if empty)
                    let clockInStr = '';
                    let clockOutStr = '';
                    if (att?.clockIn) {
                      try {
                        clockInStr = new Date(att.clockIn).toLocaleTimeString('ar-JO', {
                          timeZone: 'UTC',
                          hour: '2-digit',
                          minute: '2-digit',
                        });
                      } catch {
                        clockInStr = '';
                      }
                    }
                    if (att?.clockOut) {
                      try {
                        clockOutStr = new Date(att.clockOut).toLocaleTimeString('ar-JO', {
                          timeZone: 'UTC',
                          hour: '2-digit',
                          minute: '2-digit',
                        });
                      } catch {
                        clockOutStr = '';
                      }
                    }

                    // Status text & style (blank if unmarked, no dashes)
                    let statusText = '';
                    let statusStyle = '';
                    if (!row.isMarked && showUnmarked) statusText = new Date(selectedDate + 'T12:00:00Z').getUTCDay() === 5 ? 'عطلة أسبوعية' : 'غير مسجل';
                    if (row.isMarked) {
                      if (row.attendanceType === 'HOLIDAY') {
                        statusText = 'عطلة';
                      } else if (row.attendanceType === 'PRESENT') {
                        if (row.lateMinutes > 0) {
                          statusText = `متأخر (${row.lateMinutes} د)`;
                          statusStyle = 'text-amber-800 font-bold';
                        } else {
                          statusText = 'حاضر بالموعد';
                          statusStyle = 'text-emerald-800 font-bold';
                        }
                      } else if (row.attendanceType === 'EXCUSED_ABSENCE') {
                        statusText = 'غياب بعذر';
                        statusStyle = 'text-indigo-800 font-bold';
                      } else if (row.attendanceType === 'UNEXCUSED_ABSENCE' || row.attendanceType === 'ABSENT') {
                        statusText = 'غياب بدون عذر';
                        statusStyle = 'text-rose-800 font-bold';
                      } else if (row.attendanceType === 'PAID_LEAVE') {
                        statusText = `${row.leaveType === 'SICK' ? 'إجازة مرضية' : row.leaveType === 'ANNUAL' ? 'إجازة سنوية' : 'إجازة'} مدفوعة`;
                        statusStyle = 'text-blue-800 font-semibold';
                      } else if (row.attendanceType === 'UNPAID_LEAVE') {
                        statusText = `${row.leaveType === 'SICK' ? 'إجازة مرضية' : row.leaveType === 'ANNUAL' ? 'إجازة سنوية' : 'إجازة'} (${att?.unpaidDays} يوم بدون أجر)`;
                        statusStyle = 'text-purple-800 font-semibold';
                      }
                    }

                    return (
                      <tr key={emp.id} className="border-b border-slate-300 hover:bg-slate-50 h-10 print:h-[30px]">
                        <td className="border border-slate-400 text-center font-mono font-bold text-slate-600">{index + 1}</td>
                        <td className="border border-slate-400 text-center font-mono font-bold text-slate-900">{emp.employeeNo}</td>
                        <td className="border border-slate-400 px-2 font-bold text-slate-900 whitespace-normal break-words">{emp.name}</td>
                        <td className={`border border-slate-400 text-center whitespace-nowrap ${statusStyle}`}>
                          <span>{statusText}</span>
                        </td>
                        <td className="border border-slate-400 font-mono text-center text-[11px]">{clockInStr}</td>
                        <td className="border border-slate-400 font-mono text-center text-[11px]">{clockOutStr}</td>
                        <td className="border border-slate-400 text-center font-mono font-semibold text-amber-900">
                          {row.lateMinutes > 0 ? `${row.lateMinutes} د` : ''}
                        </td>
                        <td className="border border-slate-400 text-center font-mono font-semibold text-blue-900">
                          {row.earlyDeparture && row.earlyDepartureMinutes > 0 ? `${row.earlyDepartureMinutes} د` : ''}
                        </td>
                        <td className="border border-slate-400 text-center font-mono font-bold text-purple-900">
                          {att && Number(att.approvedOtHours) > 0 ? `${att.approvedOtHours}س` : ''}
                        </td>
                        {/* Employee Signature Box */}
                        <td className="border border-slate-400 text-center bg-slate-50/50"></td>
                      </tr>
                    );
                  })}

                  {/* Additional blank rows for manual handwriting / day workers */}
                  {Array.from({ length: 5 }).map((_, i) => (
                    <tr key={`blank-${i}`} className="border-b border-slate-300 h-10 print:h-[30px] bg-white">
                      <td className="border border-slate-400 text-center font-mono text-slate-400">{filteredRows.length + i + 1}</td>
                      <td className="border border-slate-400 text-center"></td>
                      <td className="border border-slate-400 px-2"></td>
                      <td className="border border-slate-400 text-center"></td>
                      <td className="border border-slate-400 text-center"></td>
                      <td className="border border-slate-400 text-center"></td>
                      <td className="border border-slate-400 text-center"></td>
                      <td className="border border-slate-400 text-center"></td>
                      <td className="border border-slate-400 text-center"></td>
                      <td className="border border-slate-400 text-center bg-slate-50/50"></td>
                    </tr>
                  ))}
                </>
              )}
            </tbody>
          </table>
        </div>
      </div>
  );
}
