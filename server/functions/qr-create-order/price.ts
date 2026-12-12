export interface MenuPrices {
  selling_price?: number | string | null;
  quarter_price?: number | string | null;
  half_price?: number | string | null;
  full_price?: number | string | null;
}

/**
 * Unit price of a QR order line, or null when the item has no price. A portion price of 0 means the
 * item isn't sold in that portion (the columns default to 0), so the regular price applies; same rule
 * as resolve_menu_item_price and the POS.
 */
export function unitPrice(m: MenuPrices, variant?: string | null): number | null {
  const portion = { quarter: m.quarter_price, half: m.half_price, full: m.full_price }[(variant ?? "").toLowerCase()];
  const price = [portion, m.selling_price, m.full_price, m.half_price, m.quarter_price].map(Number).find((n) => Number.isFinite(n) && n > 0);
  return price === undefined ? null : Math.round(price * 100) / 100;
}
