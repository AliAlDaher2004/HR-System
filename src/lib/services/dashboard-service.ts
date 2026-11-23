import { getDb } from '../../db';
import { sql } from 'drizzle-orm';
import { RBAC, UserSession } from '../auth/rbac';

export interface DashboardSummary {
  active: number; permanent: number; probationary: number; daily: number; unregistered: number;
  present: number; late: number; absent: number; leave: number; marked: number; early: number;
  unsigned: number; probationDue: number; pendingLeaves: number; payrolls: number; approvedPayrolls: number;
}

export async function getDashboardSummary(actor: UserSession, date: string): Promise<DashboardSummary> {
  const finance = RBAC.canViewFinancials(actor.role);
  const viewLeave = ['ADMIN', 'HR', 'ACCOUNTANT'].includes(actor.role);
  const result = await getDb().execute(sql`
    WITH active_employees AS (SELECT * FROM employees WHERE status = 'ACTIVE'),
         day_attendance AS (SELECT * FROM attendance WHERE work_date = ${date})
    SELECT
      (SELECT COUNT(*)::int FROM active_employees) AS active,
      (SELECT COUNT(*)::int FROM active_employees WHERE employment_type = 'PERMANENT') AS permanent,
      (SELECT COUNT(*)::int FROM active_employees WHERE employment_type = 'PROBATIONARY') AS probationary,
      (SELECT COUNT(*)::int FROM active_employees WHERE employment_type = 'DAILY_WORKER') AS daily,
      (SELECT COUNT(*)::int FROM active_employees WHERE NOT social_security_registered) AS unregistered,
      (SELECT COUNT(*)::int FROM day_attendance WHERE attendance_type = 'PRESENT') AS present,
      (SELECT COUNT(*)::int FROM day_attendance WHERE attendance_type = 'PRESENT' AND late_minutes > 0) AS late,
      (SELECT COUNT(*)::int FROM day_attendance WHERE attendance_type IN ('ABSENT', 'EXCUSED_ABSENCE', 'UNEXCUSED_ABSENCE')) AS absent,
      (SELECT COUNT(*)::int FROM day_attendance WHERE attendance_type IN ('PAID_LEAVE', 'UNPAID_LEAVE')) AS leave,
      (SELECT COUNT(*)::int FROM day_attendance a INNER JOIN active_employees e ON e.id = a.employee_id) AS marked,
      (SELECT COUNT(*)::int FROM day_attendance WHERE early_departure) AS early,
      (SELECT COUNT(*)::int FROM contracts WHERE NOT contract_signed) AS unsigned,
      (SELECT COUNT(*)::int FROM active_employees WHERE
        (employment_type = 'PROBATIONARY' OR probation_status IN ('IN_PROBATION', 'PROBATION_ENDED'))
        AND COALESCE(probation_end_date, (start_date + INTERVAL '3 months')::date) <= ${date}::date
        AND NOT (employment_type = 'PERMANENT' AND EXISTS (SELECT 1 FROM contracts c WHERE c.employee_id = active_employees.id AND c.contract_signed))) AS "probationDue",
      CASE WHEN ${viewLeave} THEN (SELECT COUNT(*)::int FROM leave_requests WHERE status = 'PENDING') ELSE 0 END AS "pendingLeaves",
      CASE WHEN ${finance} THEN (SELECT COUNT(*)::int FROM payroll WHERE period_start = ${date.slice(0, 7) + '-01'} AND status <> 'CANCELLED') ELSE 0 END AS payrolls,
      CASE WHEN ${finance} THEN (SELECT COUNT(*)::int FROM payroll WHERE period_start = ${date.slice(0, 7) + '-01'} AND status IN ('APPROVED', 'PAID')) ELSE 0 END AS "approvedPayrolls"
  `);
  return result.rows[0] as unknown as DashboardSummary;
}
