export function monthPeriod(month: string) {
  if (!/^(19|20|21)\d{2}-(0[1-9]|1[0-2])$/.test(month)) throw new Error('اختر شهرًا صحيحًا بصيغة YYYY-MM.');
  const [year, number] = month.split('-').map(Number);
  const count = new Date(Date.UTC(year, number, 0)).getUTCDate();
  const dates = Array.from({ length: count }, (_, index) => `${month}-${String(index + 1).padStart(2, '0')}`);
  return { startDate: dates[0], endDate: dates[dates.length - 1], dates };
}
