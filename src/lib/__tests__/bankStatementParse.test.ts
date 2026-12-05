import { describe, expect, it } from "vitest";
import { guessMapping, mapStatementRows, parseAmount, parseDate } from "../bankStatementParse";

describe("parseAmount", () => {
  it("reads the formats Saudi bank exports use", () => {
    expect(parseAmount("1,234.50")).toBe(1234.5);
    expect(parseAmount("(1,234.50)")).toBe(-1234.5);
    expect(parseAmount("-75 SAR")).toBe(-75);
    expect(parseAmount("١٬٢٣٤٫٥٠")).toBe(1234.5);
    expect(parseAmount("1.234,50")).toBe(1234.5);
    expect(parseAmount(42)).toBe(42);
    expect(parseAmount("")).toBeNull();
    expect(parseAmount("n/a")).toBeNull();
  });
});

describe("parseDate", () => {
  it("reads day-first dates by default, and ISO and Excel serials", () => {
    expect(parseDate("03/04/2026")).toBe("2026-04-03");
    expect(parseDate("03/04/2026", "mdy")).toBe("2026-03-04");
    expect(parseDate("2026-11-05")).toBe("2026-11-05");
    expect(parseDate("05-11-26")).toBe("2026-11-05");
    expect(parseDate("٠٥/١١/٢٠٢٦")).toBe("2026-11-05");
    expect(parseDate(46331)).toBe("2026-11-05");
    expect(parseDate("2026-11-05 14:22")).toBe("2026-11-05");
  });
  it("rejects impossible dates", () => {
    expect(parseDate("31/02/2026")).toBeNull();
    expect(parseDate("hello")).toBeNull();
  });
});

describe("mapStatementRows", () => {
  const sheet = {
    headers: ["Date", "Description", "Debit", "Credit", "Balance"],
    rows: [
      { Date: "01/11/2026", Description: "Opening balance", Debit: "", Credit: "", Balance: "10,000.00" },
      { Date: "02/11/2026", Description: "MADA SETTLEMENT  1234", Debit: "", Credit: "4,850.25", Balance: "14,850.25" },
      { Date: "02/11/2026", Description: "STC BILL", Debit: "350.00", Credit: "", Balance: "14,500.25" },
      { Date: "??", Description: "bad", Debit: "1", Credit: "", Balance: "" },
    ],
  };

  it("maps debit/credit columns to signed amounts and skips lines without an amount", () => {
    const m = guessMapping(sheet.headers);
    expect(m).toMatchObject({ date: "Date", description: "Description", debit: "Debit", credit: "Credit", balance: "Balance" });
    const { rows, errors } = mapStatementRows(sheet, m as { date: string });
    expect(rows).toEqual([
      { date: "2026-11-02", valueDate: null, description: "MADA SETTLEMENT 1234", reference: null, amount: 4850.25, balance: 14850.25 },
      { date: "2026-11-02", valueDate: null, description: "STC BILL", reference: null, amount: -350, balance: 14500.25 },
    ]);
    expect(errors).toEqual([{ row: 4, message: 'Unreadable date "??"' }]);
  });

  it("guesses Arabic headers", () => {
    expect(guessMapping(["التاريخ", "البيان", "مدين", "دائن", "الرصيد"])).toMatchObject({
      date: "التاريخ", description: "البيان", debit: "مدين", credit: "دائن", balance: "الرصيد",
    });
  });
});
