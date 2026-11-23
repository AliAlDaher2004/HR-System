export interface EmployeeAttendanceRow {
  employee: { id: string; employeeNo: string; name: string; department: string;
    employmentType: 'PERMANENT' | 'PROBATIONARY' | 'DAILY_WORKER'; workStartTime: string | null; workEndTime: string | null };
  attendance: { id: string; leaveId?: string | null; unpaidDays?: string | number; workDate: string;
    clockIn: string | null; clockOut: string | null; attendanceType: string; lateMinutes: number; workedMinutes: number;
    earlyDeparture: boolean; earlyDepartureMinutes: number; departureReason: string | null;
    approvedOtHours?: string | number | null; penaltyAmount?: string | number | null; penaltyReason?: string | null;
    deliveryAllowance?: string | number | null; deliveryReason?: string | null; status: string } | null;
  scheduledIn: string; scheduledOut: string; breakMinutes: number; isMarked: boolean; status: string;
  attendanceType: string | null; lateMinutes: number; workedMinutes: number; earlyDeparture: boolean; earlyDepartureMinutes: number;
  isLocked?: boolean; leaveType?: string | null; sickRemaining?: number | null; annualRemaining?: number | null;
  hasSickBalance?: boolean; hasAnnualBalance?: boolean;
}
