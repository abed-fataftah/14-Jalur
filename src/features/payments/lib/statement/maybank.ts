import { MAX_STATEMENT_LINES, type StatementLine } from "../../schemas";

/**
 * The Maybank statement parser (spec 0008, AC-49). Pure: text in, money in
 * lines out. The column layout is not yet confirmed against a real export
 * (spec follow-up), so it finds its columns by their header names instead
 * of fixed positions, and takes either one signed amount column or
 * separate debit and credit columns. Times are Malaysia time (UTC+8, no
 * daylight saving).
 */

/** Why a file was refused. */
export type StatementRefusal = "not_maybank" | "no_money_in" | "too_many_lines";

/** The parsed file, or why it was refused. */
export type ParsedStatement =
  | { readonly ok: true; readonly lines: readonly StatementLine[] }
  | { readonly ok: false; readonly error: StatementRefusal };

type Column =
  | "date"
  | "time"
  | "description"
  | "reference"
  | "credit"
  | "debit"
  | "amount"
  | "balance";

/** Header names per column, compared lower case with spaces squeezed. */
const HEADERS: Readonly<Record<Column, readonly string[]>> = {
  date: [
    "entry date",
    "posting date",
    "transaction date",
    "txn date",
    "date",
    "value date",
  ],
  time: ["time", "transaction time", "txn time"],
  description: [
    "transaction description",
    "description",
    "transaction details",
    "details",
    "particulars",
  ],
  reference: [
    "reference",
    "reference no",
    "reference no.",
    "reference number",
    "ref",
    "ref no",
    "ref no.",
    "transaction reference",
    "cheque/ref no",
  ],
  credit: ["credit", "credit amount", "deposit", "deposits", "money in", "cr"],
  debit: [
    "debit",
    "debit amount",
    "withdrawal",
    "withdrawals",
    "money out",
    "dr",
  ],
  amount: ["transaction amount", "amount"],
  balance: [
    "statement balance",
    "balance",
    "running balance",
    "ledger balance",
  ],
};

const MALAYSIA_OFFSET = "+08:00";

/** Splits CSV text into rows of cells, following quotes. Pure. */
export function csvRows(text: string): readonly (readonly string[])[] {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = "";
  let quoted = false;
  const body = text.replace(/^\uFEFF/, "");
  for (let i = 0; i < body.length; i += 1) {
    const char = body[i];
    if (quoted) {
      if (char === '"' && body[i + 1] === '"') {
        cell += '"';
        i += 1;
      } else if (char === '"') {
        quoted = false;
      } else {
        cell += char;
      }
    } else if (char === '"') {
      quoted = true;
    } else if (char === ",") {
      row = [...row, cell];
      cell = "";
    } else if (char === "\n" || char === "\r") {
      if (char === "\r" && body[i + 1] === "\n") {
        i += 1;
      }
      rows.push([...row, cell]);
      row = [];
      cell = "";
    } else {
      cell += char;
    }
  }
  if (cell !== "" || row.length > 0) {
    rows.push([...row, cell]);
  }
  return rows;
}

const squeeze = (value: string) =>
  value.trim().toLowerCase().replace(/\s+/g, " ");

/** Where each known column sits in a header row, or undefined if it is not one. */
function headerColumns(
  cells: readonly string[],
): Partial<Record<Column, number>> | undefined {
  const names = cells.map(squeeze);
  const found = Object.fromEntries(
    (Object.keys(HEADERS) as Column[]).flatMap((column) => {
      const index = HEADERS[column]
        .map((name) => names.indexOf(name))
        .find((at) => at >= 0);
      return index === undefined ? [] : [[column, index]];
    }),
  ) as Partial<Record<Column, number>>;
  const hasMoney = found.credit !== undefined || found.amount !== undefined;
  return found.date !== undefined && found.description !== undefined && hasMoney
    ? found
    : undefined;
}

const MONTHS: Readonly<Record<string, number>> = {
  jan: 1,
  feb: 2,
  mar: 3,
  apr: 4,
  may: 5,
  jun: 6,
  jul: 7,
  aug: 8,
  sep: 9,
  oct: 10,
  nov: 11,
  dec: 12,
};

const two = (value: number) => String(value).padStart(2, "0");

/**
 * A statement date (and time, from its own cell or the time column) as an
 * ISO timestamp in Malaysia time, or undefined. Pure.
 */
export function statementTime(
  dateCell: string,
  timeCell: string | undefined,
): string | undefined {
  const text = dateCell.trim();
  const numeric = /^(\d{1,2})[/.-](\d{1,2})[/.-](\d{4}|\d{2})(.*)$/.exec(text);
  const iso = /^(\d{4})-(\d{1,2})-(\d{1,2})(.*)$/.exec(text);
  const named = /^(\d{1,2})[\s-]+([A-Za-z]{3,9})[\s-]+(\d{4}|\d{2})(.*)$/.exec(
    text,
  );
  const parts = iso
    ? {
        year: Number(iso[1]),
        month: Number(iso[2]),
        day: Number(iso[3]),
        rest: iso[4] ?? "",
      }
    : numeric
      ? {
          year: Number(numeric[3]),
          month: Number(numeric[2]),
          day: Number(numeric[1]),
          rest: numeric[4] ?? "",
        }
      : named
        ? {
            year: Number(named[3]),
            month: MONTHS[(named[2] ?? "").slice(0, 3).toLowerCase()] ?? 0,
            day: Number(named[1]),
            rest: named[4] ?? "",
          }
        : undefined;
  if (parts === undefined) {
    return undefined;
  }
  const year = parts.year < 100 ? 2000 + parts.year : parts.year;
  const check = new Date(Date.UTC(year, parts.month - 1, parts.day));
  if (
    year < 2000 ||
    year > 2100 ||
    check.getUTCMonth() !== parts.month - 1 ||
    check.getUTCDate() !== parts.day
  ) {
    return undefined;
  }
  const timeText = (timeCell ?? parts.rest).replace(/^[\s,T]+/, "").trim();
  const time =
    timeText === ""
      ? { hour: 0, minute: 0, second: 0 }
      : (() => {
          const match = /^(\d{1,2}):(\d{2})(?::(\d{2}))?\s*(am|pm)?$/i.exec(
            timeText,
          );
          if (!match) {
            return undefined;
          }
          const raw = Number(match[1]);
          const meridiem = match[4]?.toLowerCase();
          return {
            hour:
              meridiem === "pm"
                ? (raw % 12) + 12
                : meridiem === "am"
                  ? raw % 12
                  : raw,
            minute: Number(match[2]),
            second: Number(match[3] ?? "0"),
          };
        })();
  if (
    time === undefined ||
    time.hour > 23 ||
    time.minute > 59 ||
    time.second > 59
  ) {
    return undefined;
  }
  return `${year}-${two(parts.month)}-${two(parts.day)}T${two(time.hour)}:${two(time.minute)}:${two(time.second)}${MALAYSIA_OFFSET}`;
}

/**
 * A money cell in signed whole sen: "1,234.50", "RM 15.00", "15.00+",
 * "15.00-", "-15.00", "15.00 CR", "15.00 DR", "(15.00)". Empty is
 * undefined, and so is anything that is not money. Pure.
 */
export function statementSen(cell: string | undefined): number | undefined {
  const text = (cell ?? "").trim().replace(/^(?:RM|MYR)\s*/i, "");
  if (text === "") {
    return undefined;
  }
  const match =
    /^(\()?([+-])?\s*((?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d{1,2})?)\s*([+-]|CR|DR)?(\))?$/i.exec(
      text,
    );
  if (!match) {
    return undefined;
  }
  const [whole = "", part = ""] = (match[3] ?? "")
    .replaceAll(",", "")
    .split(".");
  const sen = Number(whole) * 100 + Number(part.padEnd(2, "0"));
  const sign = (match[2] ?? match[4] ?? "").toUpperCase();
  const negative = match[1] !== undefined || sign === "-" || sign === "DR";
  return Number.isSafeInteger(sen) ? (negative ? -sen : sen) : undefined;
}

/**
 * Reads a Maybank CSV export into its money in lines (AC-49). Finds the
 * header row, then keeps each row with a real date and money in: a credit
 * cell above zero, or a positive amount. Rows without a date (opening and
 * closing balances, totals) are left out. Refuses a file with no header it
 * knows, with no money in, or with more lines than one import takes. Pure.
 */
export function parseMaybankCsv(text: string): ParsedStatement {
  const rows = csvRows(text);
  const headerAt = rows.findIndex(
    (cells, index) => index < 40 && headerColumns(cells) !== undefined,
  );
  const columns =
    headerAt < 0 ? undefined : headerColumns(rows[headerAt] ?? []);
  if (columns === undefined || columns.date === undefined) {
    return { ok: false, error: "not_maybank" };
  }
  const at = (cells: readonly string[], column: Column) => {
    const index = columns[column];
    return index === undefined ? undefined : cells[index];
  };

  const lines = rows.slice(headerAt + 1).flatMap((cells, offset) => {
    const postedAt = statementTime(at(cells, "date") ?? "", at(cells, "time"));
    if (postedAt === undefined) {
      return [];
    }
    const credit = statementSen(at(cells, "credit"));
    const amount = statementSen(at(cells, "amount"));
    const moneyIn =
      columns.credit !== undefined
        ? credit
        : amount !== undefined && amount > 0
          ? amount
          : undefined;
    if (moneyIn === undefined || moneyIn <= 0 || moneyIn > 99_999_999) {
      return [];
    }
    const reference = (at(cells, "reference") ?? "").trim().slice(0, 100);
    const balance = statementSen(at(cells, "balance"));
    const line: StatementLine = {
      lineNo: headerAt + offset + 2,
      postedAt,
      amountSen: moneyIn,
      reference: reference === "" ? undefined : reference,
      description: (at(cells, "description") ?? "")
        .trim()
        .replace(/\s+/g, " ")
        .slice(0, 500),
      balanceSen: balance,
    };
    return [line];
  });

  return lines.length === 0
    ? { ok: false, error: "no_money_in" }
    : lines.length > MAX_STATEMENT_LINES
      ? { ok: false, error: "too_many_lines" }
      : { ok: true, lines };
}
