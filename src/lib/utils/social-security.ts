export function socialSecurityApplies(employee: {
  socialSecurityRegistered?: boolean;
  socialSecurityRegistrationDate?: string | null;
} | null | undefined, periodEnd: string): boolean {
  return Boolean(employee?.socialSecurityRegistered &&
    (!employee.socialSecurityRegistrationDate || employee.socialSecurityRegistrationDate <= periodEnd));
}

/** Employee contribution from fixed contractual basic, never attendance earnings. */
export function calculateSocialSecurityDeduction(basicSalary: number, registered: boolean): number {
  return registered ? Math.round(basicSalary * 0.075 * 1000) / 1000 : 0;
}
