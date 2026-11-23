export function socialSecurityApplies(employee: {
  socialSecurityRegistered?: boolean;
  socialSecurityRegistrationDate?: string | null;
} | null | undefined, periodEnd: string): boolean {
  return Boolean(employee?.socialSecurityRegistered &&
    (!employee.socialSecurityRegistrationDate || employee.socialSecurityRegistrationDate <= periodEnd));
}
