'use server';

import { getCurrentUser } from '@/lib/auth/session';
import { unapprovePayroll } from '@/lib/services/payroll-service';
import { revalidatePath } from 'next/cache';

export async function unapprovePayrollAction(formData: FormData): Promise<void> {
  const user = await getCurrentUser();
  if (!user) throw new Error('غير مصرح');
  const payrollId = formData.get('payrollId') as string;
  await unapprovePayroll(user, payrollId, formData.get('reason') as string);
  for (const pathname of ['/payroll', '/payroll/consolidated', '/payroll/adjustments', '/payroll/payslips-batch',
    `/payroll/${payrollId}`, `/payroll/${payrollId}/payslip`, '/attendance', '/leave', '/']) revalidatePath(pathname);
}
