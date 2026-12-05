import { sql, type SQL, type SQLWrapper } from 'drizzle-orm';
import { schema } from '../../db';

/** Month membership follows service dates and actual work or paid leave, never debt or old payroll rows. */
export function payrollEmployeeEligibility(periodStart: string | SQLWrapper, periodEnd: string | SQLWrapper): SQL {
  return sql`
    ${schema.employees.startDate} <= ${periodEnd}::date
    AND (${schema.employees.endDate} IS NULL OR ${schema.employees.endDate} >= ${periodStart}::date)
    AND (${schema.employees.status} = 'ACTIVE' OR ${schema.employees.endDate} IS NOT NULL)
    AND EXISTS (
      SELECT 1 FROM attendance payroll_activity
      WHERE payroll_activity.employee_id = ${schema.employees.id}
        AND payroll_activity.work_date BETWEEN ${periodStart}::date AND ${periodEnd}::date
        AND payroll_activity.work_date >= ${schema.employees.startDate}
        AND (${schema.employees.endDate} IS NULL OR payroll_activity.work_date <= ${schema.employees.endDate})
        AND (
          payroll_activity.attendance_type = 'PRESENT'
          OR (payroll_activity.attendance_type = 'PAID_LEAVE' AND payroll_activity.unpaid_days < 1)
          OR (payroll_activity.attendance_type = 'UNPAID_LEAVE' AND payroll_activity.unpaid_days > 0 AND payroll_activity.unpaid_days < 1)
          OR (payroll_activity.attendance_type = 'HOLIDAY' AND payroll_activity.approved_ot_hours > 0)
        )
    )`;
}
