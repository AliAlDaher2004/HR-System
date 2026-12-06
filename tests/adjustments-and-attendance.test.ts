import { describe, it, expect, beforeAll } from 'vitest';
import { runMigrations } from '../src/db/migrate';
import { getDb, schema } from '../src/db';
import { createEmployee } from '../src/lib/services/employee-service';
import { createContract } from '../src/lib/services/contract-service';
import {
  markPresent,
  recordDailyPenalty,
  recordDeliveryAllowance,
} from '../src/lib/services/attendance-service';
import {
  getMonthlyPayrollAdjustmentSheet,
  saveMonthlyPayrollAdjustments,
  getPayrollById,
  computeNetPayroll,
  approvePayroll,
  calculatePayableServiceDays,
  createPayrollDraft,
} from '../src/lib/services/payroll-service';
import { getPayslipData, getBatchPayslipData } from '../src/lib/services/payslip-service';
import { saveBulkLoans, getLoans } from '../src/lib/services/loan-service';
import { UserSession } from '../src/lib/auth/rbac';
import { eq } from 'drizzle-orm';

describe('Daily Penalties, Delivery Allowances, and Monthly Payroll Adjustments', () => {
  const adminUser: UserSession = {
    id: '11111111-1111-1111-1111-111111111111',
    email: 'admin@test.local',
    fullName: 'Admin User',
    role: 'ADMIN',
    active: true,
  };

  let testEmpId: string;
  const testMonth = '2026-11';
  const testDate1 = '2026-11-05';
  const testDate2 = '2026-11-12';

  beforeAll(async () => {
    const { getPglite } = await import('../src/db');
    const pglite = getPglite();
    await runMigrations(pglite);
    const db = getDb();

    // Ensure admin user in db
    await db.insert(schema.users).values({
      id: adminUser.id,
      email: adminUser.email,
      fullName: adminUser.fullName,
      role: 'ADMIN',
      passwordHash: 'dummy',
    }).onConflictDoNothing();

    // Ensure settings
    const existing = await db.select().from(schema.settings).limit(1);
    if (existing.length === 0) {
      await db.insert(schema.settings).values({
        companyName: 'شركة الخطوط الأذكى لصناعة المنظفات',
        currency: 'JOD',
        payrollPolicyConfirmed: true,
        defaultWorkStartTime: '08:00:00',
        defaultWorkEndTime: '17:00:00',
        defaultBreakMinutes: 60,
        defaultMinuteDeductionRate: '0.500',
      });
    }

    // Create an active employee
    const emp = await createEmployee(adminUser, {
      employeeNo: `EMP-ADJ-${Date.now().toString().slice(-4)}`,
      name: 'محمود سائق وموظف مصنع',
      department: 'الإنتاج',
      jobTitle: 'سائق رافعة',
      employmentType: 'PERMANENT',
      startDate: '2026-01-01',
      socialSecurityRegistered: false,
    });
    testEmpId = emp.id;

    // Create contract with basic 400 JOD
    await createContract(adminUser, {
      employeeId: testEmpId,
      startDate: '2026-01-01',
      monthlyBasic: 400,
      monthlyAllowances: 0,
      unpaidDayRate: 13.333,
      otRate: 3.333,
    });
  });

  it('1. should record daily penalty and delivery allowance in attendance record', async () => {
    // Mark present on day 1
    await markPresent(adminUser, testEmpId, testDate1, '08:00');

    // Add delivery allowance on day 1 (e.g. 5 JOD for fetching diesel with personal car)
    const deliveryAtt = await recordDeliveryAllowance(
      adminUser,
      testEmpId,
      testDate1,
      5,
      'إحضار ديزل للرافعة الشوكية بسيارته الخاصة'
    );
    expect(parseFloat(deliveryAtt.deliveryAllowance || '0')).toBe(5);
    expect(deliveryAtt.deliveryReason).toContain('إحضار ديزل للرافعة');

    // Mark present on day 2
    await markPresent(adminUser, testEmpId, testDate2, '08:00');

    // Record violation / penalty on day 2 (e.g. 10 JOD penalty)
    const penaltyAtt = await recordDailyPenalty(
      adminUser,
      testEmpId,
      testDate2,
      10,
      'عدم ارتداء خوذة السلامة ومخالفة التعليمات'
    );
    expect(parseFloat(penaltyAtt.penaltyAmount || '0')).toBe(10);
    expect(penaltyAtt.penaltyReason).toContain('خوذة السلامة');
  });

  it('2. getMonthlyPayrollAdjustmentSheet aggregates daily delivery allowances and penalties correctly', async () => {
    const sheet = await getMonthlyPayrollAdjustmentSheet(adminUser, testMonth);
    const row = sheet.rows.find((r) => r.employeeId === testEmpId);
    expect(row).toBeDefined();

    // Check delivery allowance rollup
    expect(row!.deliveryAllowance).toBe(5);
    expect(row!.deliveryDetails.length).toBe(1);
    expect(row!.deliveryDetails[0].amount).toBe(5);
    expect(row!.deliveryDetails[0].reason).toContain('إحضار ديزل');

    // Check daily penalties rollup
    expect(row!.dailyPenalties).toBe(10);
    expect(row!.penaltyDetails.length).toBe(1);
    expect(row!.penaltyDetails[0].amount).toBe(10);
    expect(row!.penaltyDetails[0].reason).toContain('خوذة السلامة');
  });

  it('3. saveMonthlyPayrollAdjustments creates/updates payroll draft with bonuses, delivery, and deductions', async () => {
    // Save adjustments: add 25 JOD bonus and 5 JOD extra disciplinary deduction
    const res = await saveMonthlyPayrollAdjustments(adminUser, testMonth, [
      {
        employeeId: testEmpId,
        deliveryAllowance: 5,
        bonus: 25,
        bonusReason: 'مكافأة تميز في تفريغ الحاويات',
        dailyPenalties: 10,
        otherDeductions: 5,
        deductionReason: 'إتلاف صندوق كرتون إضافي',
        notes: 'تمت المراجعة والاعتماد من قبل الإدارة',
      },
    ]);

    expect(res.success).toBe(true);
    expect(res.savedCount).toBeGreaterThanOrEqual(1);

    // Verify created payroll record in database
    const db = getDb();
    const [draft] = await db.select().from(schema.payroll).where(
      eq(schema.payroll.employeeId, testEmpId)
    );

    expect(draft).toBeDefined();
    expect(parseFloat(draft.deliveryAllowance || '0')).toBe(5);
    expect(parseFloat(draft.gratuities || '0')).toBe(25);
    // otherDeductions must equal dailyPenalties (10) + extra deductions (5) = 15
    expect(parseFloat(draft.otherDeductions || '0')).toBe(15);
    expect(draft.notes).toContain('بدل توصيل: 5.000 د.أ');
    expect(draft.notes).toContain('مكافأة: 25.000 د.أ');
    expect(draft.notes).toContain('مخالفات حضور: 10.000 د.أ');
    expect(draft.notes).toContain('خصومات عقابية: 5.000 د.أ');

    // Verify net preview calculation:
    // Two actual days: basic = 400 / 30 * 2 = 26.667
    // transport = 30
    // otTotal = 0
    // delivery = 5
    // bonus = 25
    // gross = 26.667 + 30 + 5 + 25 = 86.667
    // otherDeductions = 15
    // net = 86.667 - 15 = 71.667
    const calc = computeNetPayroll({
      employmentType: 'PERMANENT',
      basicEarned: parseFloat(draft.basicEarned),
      earningsBasis: draft.earningsBasis,
      allowancesEarned: parseFloat(draft.allowancesEarned),
      deliveryAllowance: parseFloat(draft.deliveryAllowance || '0'),
      gratuities: parseFloat(draft.gratuities || '0'),
      otHours: parseFloat(draft.otHours),
      otRate: parseFloat(draft.otRate),
      otherAdditions: parseFloat(draft.otherAdditions || '0'),
      unpaidDays: parseFloat(draft.unpaidDays),
      unpaidDayRate: parseFloat(draft.unpaidDayRate),
      socialSecurityRegistered: false,
      lateDeduction: parseFloat(draft.lateDeduction || '0'),
      earlyDepartureDeduction: parseFloat(draft.earlyDepartureDeduction || '0'),
      otherDeductions: parseFloat(draft.otherDeductions || '0'),
      loanDeduction: parseFloat(draft.loanDeduction || '0'),
    });
    expect(calc.netPreview).toBe(71.667);

    // Verify batch payslip data mapping extracts deliveryAllowance and deductions correctly
    const [payslip] = await getBatchPayslipData(adminUser, {
      month: testMonth,
      employeeId: testEmpId,
      status: 'DRAFT',
    });
    expect(payslip).toBeDefined();
    expect(parseFloat(payslip.deliveryAllowance)).toBe(5);
    expect(parseFloat(payslip.tipsGratuities)).toBe(25);
    expect(parseFloat(payslip.otherDeductions)).toBe(15);
    expect(parseFloat(payslip.netPay)).toBe(71.667);
  });

  it('4. saveMonthlyPayrollAdjustments allows custom transportation allowance override and updates payslip statement accurately', async () => {
    // Override transportation allowance to 50 JOD (instead of default 30 JOD)
    const res = await saveMonthlyPayrollAdjustments(adminUser, testMonth, [
      {
        employeeId: testEmpId,
        allowancesEarned: 50,
        deliveryAllowance: 5,
        bonus: 30,
        bonusReason: 'مكافأة إضافية',
        dailyPenalties: 10,
        otherDeductions: 0,
        notes: 'تعديل بدل المواصلات إلى 50',
      },
    ]);
    expect(res.success).toBe(true);

    // Verify payroll record has updated allowancesEarned = 50
    const db = getDb();
    const [draft] = await db.select().from(schema.payroll).where(
      eq(schema.payroll.employeeId, testEmpId)
    );
    expect(draft).toBeDefined();
    expect(parseFloat(draft.allowancesEarned)).toBe(50);
    expect(parseFloat(draft.gratuities || '0')).toBe(30);

    // Verify sheet reloads with the edited 50 JOD transportation allowance
    const sheet = await getMonthlyPayrollAdjustmentSheet(adminUser, testMonth);
    const row = sheet.rows.find((r) => r.employeeId === testEmpId);
    expect(row).toBeDefined();
    expect(row!.allowancesEarned).toBe(50);
    expect(row!.bonus).toBe(30);

    // Verify individual payslip data (بيان الراتب) receives updated transportation allowance & bonus
    const payslip = await getPayslipData(adminUser, draft.id);
    expect(payslip).toBeDefined();
    expect(parseFloat(payslip.allowancesEarned)).toBe(50);
    expect(parseFloat(payslip.tipsGratuities)).toBe(30);
    expect(parseFloat(payslip.deliveryAllowance)).toBe(5);
    expect(parseFloat(payslip.otherDeductions)).toBe(10); // daily penalty only

    // Receipt lists full basic (400) + transport (50) + delivery (5) + bonus (30) = 485.
    // Receipt deductions include the already-excluded basic (373.333) and penalties (10).
    // Net remains 101.667; this is a presentation reclassification.
    expect(parseFloat(payslip.totalEarnings)).toBe(485);
    expect(parseFloat(payslip.unpaidDeduction)).toBe(373.333);
    expect(parseFloat(payslip.totalDeductions)).toBe(383.333);
    expect(parseFloat(payslip.netPay)).toBe(101.667);
  });

  it('5. should support full 21-column payroll adjustments: basic, overtime, other additions, early departure, late deductions, loans', async () => {
    // Save comprehensive 21-column adjustments matching user Excel sheet:
    // Submitted basic 290 cannot override the attendance-derived basic (400 / 30 * 2).
    // transport: 30.00
    // delivery: 3.00
    // gratuities (bonus): 15.00
    // otherAdditions: 10.00
    // otHours: 15.00 at the contract rate 400/120 rounded to 3.333 -> otTotal = 49.995
    // loan: 20.00
    // earlyDepartureHours: 2.00, based on full contract basic 400/240
    // lateHours: 1.00, based on full contract basic 400/240
    // unpaidDays: 0
    // otherDeductions: 5.00
    const res = await saveMonthlyPayrollAdjustments(adminUser, testMonth, [
      {
        employeeId: testEmpId,
        basicEarned: 290,
        allowancesEarned: 30,
        deliveryAllowance: 3,
        bonus: 15,
        otherAdditions: 10,
        otHours: 15,
        loanDeduction: 20,
        earlyDepartureHours: 2,
        lateHours: 1,
        dailyPenalties: 0,
        otherDeductions: 5,
        notes: 'تعديل شامل لبيان الرواتب',
      },
    ]);
    expect(res.success).toBe(true);

    const db = getDb();
    const [draft] = await db.select().from(schema.payroll).where(
      eq(schema.payroll.employeeId, testEmpId)
    );
    expect(draft).toBeDefined();
    expect(parseFloat(draft.basicEarned)).toBe(400);
    expect(parseFloat(draft.allowancesEarned)).toBe(30);
    expect(parseFloat(draft.deliveryAllowance || '0')).toBe(3);
    expect(parseFloat(draft.gratuities || '0')).toBe(15);
    expect(parseFloat(draft.otherAdditions || '0')).toBe(10);
    expect(parseFloat(draft.otHours || '0')).toBe(15);
    expect(parseFloat(draft.loanDeduction || '0')).toBe(20);
    expect(draft.earlyDepartureMinutes).toBe(120); // 2 hours * 60
    expect(draft.lateMinutes).toBe(60); // 1 hour * 60
    expect(parseFloat(draft.otherDeductions || '0')).toBe(5);

    // Verify individual payslip (بيان الراتب) reflects all 21 items
    const payslip = await getPayslipData(adminUser, draft.id);
    expect(payslip).toBeDefined();
    expect(parseFloat(payslip.basicEarned)).toBe(400);
    expect(parseFloat(payslip.attendanceEarnings)).toBe(26.667);
    expect(parseFloat(payslip.allowancesEarned)).toBe(30);
    expect(parseFloat(payslip.deliveryAllowance)).toBe(3);
    expect(parseFloat(payslip.tipsGratuities)).toBe(15);
    expect(parseFloat(payslip.otherAdditions)).toBe(10);
    expect(parseFloat(payslip.otHours)).toBe(15);
    expect(parseFloat(payslip.otTotal)).toBeCloseTo(49.995, 3);
    expect(parseFloat(payslip.loanDeduction)).toBe(20);
    expect(parseFloat(payslip.earlyDepartureHours || '0')).toBe(2);
    expect(parseFloat(payslip.lateHours || '0')).toBe(1);

    // Printed gross uses full basic: 400 + 30 + 3 + 15 + 10 + 49.995.
    expect(parseFloat(payslip.totalEarnings)).toBeCloseTo(507.995, 3);
    expect(parseFloat(payslip.unpaidDeduction)).toBe(373.333);
  });

  it('6. should support bulk loan registration and multi-month long-term loan installments deducting accurately per month in payroll', async () => {
    // 1. Create a second employee for testing bulk entry
    const emp2 = await createEmployee(adminUser, {
      employeeNo: 'EMP-BULK-002',
      name: 'عامل سلف تجريبي',
      department: 'المصنع',
      jobTitle: 'عامل خط إنتاج',
      startDate: '2026-01-01',
      employmentType: 'PERMANENT',
    });
    await createContract(adminUser, {
      employeeId: emp2.id,
      startDate: '2026-01-01',
      monthlyBasic: 290,
      monthlyAllowances: 30,
      unpaidDayRate: 9.667,
      otRate: 2.417,
    });

    // 2. Perform bulk loan registration:
    // Emp 1: 300 JOD long-term loan over 3 months (100 JOD/month) starting in 2026-11
    // Emp 2: 50 JOD single-month advance in 2026-11
    const bulkRes = await saveBulkLoans(adminUser, {
      date: '2026-11-01',
      startMonth: '2026-11',
      disburseImmediately: true,
      items: [
        {
          employeeId: testEmpId,
          amount: 300,
          installmentMonths: 3,
          monthlyInstallment: 100,
          startMonth: '2026-11',
          notes: 'سلفة طويلة الأمد 300 دينار',
        },
        {
          employeeId: emp2.id,
          amount: 50,
          installmentMonths: 1,
          monthlyInstallment: 50,
          startMonth: '2026-11',
          notes: 'سلفة شهرية عادية',
        },
      ],
    });

    expect(bulkRes.success).toBe(true);
    expect(bulkRes.createdCount).toBe(2);
    expect(bulkRes.totalAmount).toBe(350);

    // 3. Verify getLoans returns installment plans
    const allLoans = await getLoans(adminUser);
    const loanEmp1 = allLoans.find((l) => l.employeeId === testEmpId && parseFloat(l.amount) === 300);
    const loanEmp2 = allLoans.find((l) => l.employeeId === emp2.id);

    expect(loanEmp1).toBeDefined();
    expect(loanEmp1?.installmentMonths).toBe(3);
    expect(parseFloat(loanEmp1?.monthlyInstallment || '0')).toBe(100);
    expect(loanEmp1?.status).toBe('DISBURSED');

    expect(loanEmp2).toBeDefined();
    expect(loanEmp2?.installmentMonths).toBe(1);
    expect(parseFloat(loanEmp2?.monthlyInstallment || '0')).toBe(50);

    // 4. Check monthly adjustment sheet for 2026-11:
    // Emp 2 should automatically have loanDeduction = 50 in 2026-11
    await markPresent(adminUser, emp2.id, '2026-11-01');
    const sheetData11 = await getMonthlyPayrollAdjustmentSheet(adminUser, '2026-11');
    const rowEmp2 = sheetData11.rows.find((r) => r.employeeId === emp2.id);
    expect(rowEmp2).toBeDefined();
    expect(rowEmp2?.loanDeduction).toBe(50);

    // 5. Save/generate payroll for Emp 2 in 2026-11 and check loan deduction is 50
    await saveMonthlyPayrollAdjustments(adminUser, '2026-11', [
      {
        employeeId: emp2.id,
        loanDeduction: 50,
        status: 'APPROVED',
      },
    ]);

    // 6. Next month 2026-12:
    // Emp 2 should have 0 loan deduction because the 50 JOD was fully repaid!
    await markPresent(adminUser, emp2.id, '2026-12-01');
    await markPresent(adminUser, testEmpId, '2026-12-01');
    const sheetData12 = await getMonthlyPayrollAdjustmentSheet(adminUser, '2026-12');
    const rowEmp2Month12 = sheetData12.rows.find((r) => r.employeeId === emp2.id);
    expect(rowEmp2Month12).toBeDefined();
    expect(rowEmp2Month12?.loanDeduction).toBe(0);

    // Emp 1 should have installment of 100 in 2026-12 (month 2 of 3)
    const rowEmp1Month12 = sheetData12.rows.find((r) => r.employeeId === testEmpId);
    expect(rowEmp1Month12).toBeDefined();
    expect(rowEmp1Month12?.loanDeduction).toBe(100);
  });

  it('7. keeps retroactive loans for archived employees without including them in payroll until their service month has attendance', async () => {
    // 1. Create an archived (TERMINATED) employee
    const archEmp = await createEmployee(adminUser, {
      employeeNo: 'ARCH-LOAN-01',
      name: 'Archived Worker For Loan',
      department: 'Warehouse',
      jobTitle: 'Former Packer',
      startDate: '2026-06-01',
      employmentType: 'PERMANENT',
    });

    const db = getDb();
    // Mark as archived / TERMINATED with an end date
    await db.update(schema.employees)
      .set({
        status: 'TERMINATED',
        endDate: '2026-09-30',
      })
      .where(eq(schema.employees.id, archEmp.id));

    await createContract(adminUser, {
      employeeId: archEmp.id,
      startDate: '2026-06-01',
      monthlyBasic: 290,
      monthlyAllowances: 0,
      unpaidDayRate: 9.667,
      otRate: 2.417,
    });

    // 2. Retroactively record a loan for the archived employee
    const bulkRes = await saveBulkLoans(adminUser, {
      date: '2026-09-15',
      startMonth: '2026-09',
      disburseImmediately: true,
      items: [
        {
          employeeId: archEmp.id,
          amount: 60,
          installmentMonths: 1,
          monthlyInstallment: 60,
          startMonth: '2026-09',
          notes: 'سلفة باثر رجعي لموظف مؤرشف',
        },
      ],
    });

    expect(bulkRes.success).toBe(true);
    expect(bulkRes.createdCount).toBe(1);

    // 3. Verify loan exists in getLoans
    const loans = await getLoans(adminUser, archEmp.id);
    expect(loans.length).toBe(1);
    expect(loans[0].employeeId).toBe(archEmp.id);
    expect(parseFloat(loans[0].amount)).toBe(60);

    const beforeAttendance = await getMonthlyPayrollAdjustmentSheet(adminUser, '2026-09');
    expect(beforeAttendance.rows.find(row => row.employeeId === archEmp.id)).toBeUndefined();
    await db.insert(schema.attendance).values({ employeeId: archEmp.id, workDate: '2026-09-15', attendanceType: 'PRESENT' });

    // 4. Verify archived employee appears in monthly adjustment sheet for 2026-09
    const sheet09 = await getMonthlyPayrollAdjustmentSheet(adminUser, '2026-09');
    const rowArch = sheet09.rows.find((r) => r.employeeId === archEmp.id);
    expect(rowArch).toBeDefined();
    expect(rowArch?.name).toBe('Archived Worker For Loan');
    expect(rowArch?.loanDeduction).toBe(60);

    // 5. Save adjustments and verify payroll draft created with the 60 loan deduction
    await saveMonthlyPayrollAdjustments(adminUser, '2026-09', [
      {
        employeeId: archEmp.id,
        loanDeduction: 60,
        status: 'DRAFT',
      },
    ]);

    const updatedSheet09 = await getMonthlyPayrollAdjustmentSheet(adminUser, '2026-09');
    const updatedRowArch = updatedSheet09.rows.find((r) => r.employeeId === archEmp.id);
    expect(updatedRowArch?.payrollStatus).toBe('DRAFT');
    expect(updatedRowArch?.loanDeduction).toBe(60);
  });

  it('8. retains legacy transport proration while basic pay requires actual attendance', async () => {
    // Scenario A: Starts on Tuesday Oct 27, 2026 (Month ends Saturday Oct 31, 2026)
    // Days: 27 (Tue), 28 (Wed), 29 (Thu), 30 (Fri), 31 (Sat) = 5 calendar days.
    // Friday Oct 30 only had 3 workdays prior (< 6) -> Friday is unpaid -> payableDays = 4.
    const resA = calculatePayableServiceDays('2026-10-27', null, '2026-10-01', '2026-10-31');
    expect(resA.payableDays).toBe(4);
    expect(resA.actualWorkDays).toBe(4);
    expect(resA.unpaidFridays).toBe(1);
    expect(resA.paidFridays).toBe(0);

    // Scenario B: Starts on Saturday Oct 24, 2026 (Starts at beginning of work week)
    // Days: Sat 24 to Thu 29 = 6 workdays -> Friday 30 qualifies! -> payableDays = 8 (7 workdays + 1 Friday)
    const resB = calculatePayableServiceDays('2026-10-24', null, '2026-10-01', '2026-10-31');
    expect(resB.payableDays).toBe(8);
    expect(resB.actualWorkDays).toBe(7);
    expect(resB.paidFridays).toBe(1);
    expect(resB.unpaidFridays).toBe(0);

    // Scenario C: Starts on Wednesday Oct 14, 2026 (Mid-month hire)
    // Oct 16 Friday: only 2 workdays (Wed, Thu) -> unpaid (0)
    // Oct 23 Friday: 6 workdays (Sat 17 - Thu 22) -> paid (1)
    // Oct 30 Friday: 6 workdays (Sat 24 - Thu 29) -> paid (1)
    // Sat 31: 1 workday
    // Total payable: 2 + 0 + 7 + 7 + 1 = 17 days
    const resC = calculatePayableServiceDays('2026-10-14', null, '2026-10-01', '2026-10-31');
    expect(resC.payableDays).toBe(17);
    expect(resC.unpaidFridays).toBe(1);
    expect(resC.paidFridays).toBe(2);

    // Scenario D: End-to-end payroll draft for a new hire starting Oct 27, 2026
    const newHire = await createEmployee(adminUser, {
      employeeNo: 'NEW-HIRE-01',
      name: 'New Hire Friday Test',
      department: 'Production',
      jobTitle: 'Technician',
      startDate: '2026-10-27',
      employmentType: 'PERMANENT',
    });

    await createContract(adminUser, {
      employeeId: newHire.id,
      startDate: '2026-10-27',
      monthlyBasic: 300,
      monthlyAllowances: 30,
      unpaidDayRate: 10,
      otRate: 2.5,
    });

    for (const date of ['2026-10-27', '2026-10-28', '2026-10-29', '2026-10-31']) {
      await markPresent(adminUser, newHire.id, date);
    }
    const draft = await createPayrollDraft(adminUser, {
      employeeId: newHire.id,
      year: 2026,
      month: 10,
    });

    // 4 payable days @ (300 / 30) = 40.000 JOD
    expect(parseFloat(draft.basicEarned)).toBe(300);
    expect(parseFloat(draft.attendanceEarnings)).toBe(40);
    // 4 actual workdays = 4.000 JOD transportation allowance
    expect(parseFloat(draft.allowancesEarned)).toBe(4);
    // Friday is NOT an absence deduction
    expect(parseFloat(draft.unpaidDays)).toBe(0);
    expect(parseFloat(draft.grossPay)).toBe(44); // 40 basic + 4 allowances
  });
});
