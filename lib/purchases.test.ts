import { describe, it, expect } from "vitest";
import { parseQty, purchasesByCategory, toPurchase, validatePurchase } from "@/lib/purchases";

const row = (o: Record<string, unknown> = {}) =>
  toPurchase({
    id: "1", store_id: null, date: "2026-12-28", category: "Kain", item: "Brokat", supplier: null,
    qty: "2.50", unit: "meter", unit_price: "85000.00", total: "212500.00", note: null, has_photo: false, ...o,
  });

describe("purchases", () => {
  it("angka numeric dari DB (string) menjadi number", () => {
    const p = row();
    expect([p.qty, p.unitPrice, p.total, p.hasPhoto]).toEqual([2.5, 85000, 212500, false]);
  });

  it("parseQty menerima koma desimal, menolak yang tidak valid", () => {
    expect(["2,5", "3", " 1.25 ", "", "abc", "-1", "0"].map(parseQty)).toEqual([2.5, 3, 1.25, 0, 0, 0, 0]);
  });

  it("validasi isian wajib", () => {
    const ok = { date: "2026-12-28", item: "Kain", qty: 1, unitPrice: 1000 };
    expect(validatePurchase(ok)).toBeNull();
    expect(validatePurchase({ ...ok, item: "  " })).toMatch(/barang/);
    expect(validatePurchase({ ...ok, qty: 0 })).toMatch(/Jumlah/);
    expect(validatePurchase({ ...ok, unitPrice: 0 })).toMatch(/Harga/);
    expect(validatePurchase({ ...ok, date: "" })).toMatch(/Tanggal/);
  });

  it("rekap per kategori, terbesar dulu", () => {
    const list = [row(), row({ id: "2", category: "Kulakan", total: 900000 }), row({ id: "3", total: 100000 })];
    expect(purchasesByCategory(list)).toEqual([["Kulakan", 900000], ["Kain", 312500]]);
  });
});
