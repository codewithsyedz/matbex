import { describe, expect, it } from "vitest";
import { unitPrice } from "../../../server/functions/qr-create-order/price";

describe("QR order price", () => {
  const item = { selling_price: 46, quarter_price: 0, half_price: 24.5, full_price: 0 };
  it("charges the portion price when the item is sold in that portion", () => {
    expect(unitPrice(item, "half")).toBe(24.5);
    expect(unitPrice(item, "HALF")).toBe(24.5);
  });
  it("never charges 0 for a portion the item isn't sold in", () => {
    for (const v of ["quarter", "full", "anything", "", undefined, null]) expect(unitPrice(item, v)).toBe(46);
  });
  it("uses a portion price when there is no regular price, and refuses an item with no price", () => {
    expect(unitPrice({ selling_price: 0, full_price: "80.00", half_price: 40 })).toBe(80);
    expect(unitPrice({ selling_price: 0, quarter_price: 0, half_price: 0, full_price: 0 }, "half")).toBeNull();
    expect(unitPrice({ selling_price: null }, null)).toBeNull();
  });
});
