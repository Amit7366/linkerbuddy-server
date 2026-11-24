function pad(value: number) {
  return String(value).padStart(2, "0");
}

function lastDayOfMonth(year: number, month: number) {
  return new Date(Date.UTC(year, month, 0)).getUTCDate();
}

export function dateKeyFromUtcDate(value: Date) {
  return value.toISOString().slice(0, 10);
}

export function utcDateFromKey(value: string) {
  return new Date(`${value}T00:00:00.000Z`);
}

/** Advance a YYYY-MM-DD calendar day by one month, clamping the day into the next month. */
export function addOneMonthKey(value: string) {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  if (!match) throw new Error(`Invalid date key: ${value}`);
  let year = Number(match[1]);
  let month = Number(match[2]) + 1;
  const day = Number(match[3]);
  if (month > 12) {
    month = 1;
    year += 1;
  }
  const clampedDay = Math.min(day, lastDayOfMonth(year, month));
  return `${year}-${pad(month)}-${pad(clampedDay)}`;
}
