import { belgradeParts } from "@/lib/time";

/**
 * How texts written by others enter a prompt. A quotation is one line of JSON:
 * quotation marks and line breaks in it are escaped, and so is every "<". No
 * text can end its own quotation, begin a line or close the block around it,
 * whatever it says.
 */
export function quoteLine(fields: Record<string, unknown>): string {
  return JSON.stringify(fields).replace(
    // JSON leaves these three line separators as they are.
    /[<\u0085\u2028\u2029]/g,
    (char) => `\\u${char.charCodeAt(0).toString(16).padStart(4, "0")}`,
  );
}

const WEEKDAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
const MONTHS = [
  "January",
  "February",
  "March",
  "April",
  "May",
  "June",
  "July",
  "August",
  "September",
  "October",
  "November",
  "December",
];

/** "Monday, 28 December 2026, 10:41" in Belgrade; without the hour when only the day is known. */
export function promptTime(iso: string): string {
  const { weekday, day, month, year, hour, minute } = belgradeParts(new Date(iso));
  const date = `${WEEKDAYS[weekday]}, ${day} ${MONTHS[month - 1]} ${year}`;
  if (/^\d{4}-\d\d-\d\d$/.test(iso)) return date;
  return `${date}, ${String(hour).padStart(2, "0")}:${String(minute).padStart(2, "0")}`;
}

/** The one line about time that every prompt carries, outside the quoted data. */
export function currentTimeLine(now: string): string {
  return `Current time in Belgrade: ${promptTime(now)}`;
}
