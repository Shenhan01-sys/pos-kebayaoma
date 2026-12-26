import { describe, expect, it } from "vitest";
import type { Transaction } from "./dummy";
import { changedTx, fetchAllPages, inTxRange, rangeBounds, upsertTx } from "./tx-range";

const local = (y: number, m: number, d: number, h = 0, mi = 0, s = 0) => new Date(y, m - 1, d, h, mi, s).toISOString();
const tx = (id: string, createdAt: string, extra: Partial<Transaction> = {}) =>
  ({ id, number: id, createdAt, storeId: "mj", status: "paid", total: 1, items: [], ...extra }) as unknown as Transaction;

/** Server tiruan: mengembalikan potongan seperti PostgREST. */
function server(n: number) {
  const rows = Array.from({ length: n }, (_, i) => ({ id: `t${i}` }));
  const calls: number[] = [];
  return {
    rows, calls,
    page: async (offset: number, limit: number) => {
      calls.push(offset);
      return { data: rows.slice(offset, offset + limit), error: null, count: rows.length };
    },
  };
}

describe("fetchAllPages", () => {
  it("mengambil semua nota, bukan hanya 200 atau 1000 pertama", async () => {
    const s = server(1287);
    expect(await fetchAllPages(s.page, 500)).toHaveLength(1287);
    expect(s.calls).toEqual([0, 500, 1000]);
  });
  it("jumlah tepat kelipatan halaman & kosong", async () => {
    expect(await fetchAllPages(server(1000).page, 500)).toHaveLength(1000);
    expect(await fetchAllPages(server(0).page, 500)).toEqual([]);
  });
  it("nota baru masuk di tengah pengambilan: tidak ada yang dobel/hilang", async () => {
    const s = server(700);
    const got = await fetchAllPages(async (o, l) => {
      const r = await s.page(o, l);
      if (o === 0) s.rows.unshift({ id: "baru" });
      return r;
    }, 500);
    expect(new Set(got.map((r) => r.id)).size).toBe(got.length);
    expect(got).toHaveLength(700);
  });
  it("server memotong hasil → error, bukan laporan kurang", async () => {
    await expect(
      fetchAllPages(async () => ({ data: [{ id: "a" }], error: null, count: 5 }), 500)
    ).rejects.toThrow("termuat 1 dari 5");
  });
  it("error halaman kedua diteruskan", async () => {
    const s = server(700);
    await expect(
      fetchAllPages(async (o, l) => (o ? { data: null, error: new Error("putus") } : s.page(o, l)), 500)
    ).rejects.toThrow("putus");
  });
});

describe("rentang tanggal", () => {
  it("batas hari lokal: awal inklusif, akhir = awal hari berikutnya", () => {
    expect(rangeBounds({ from: "2026-12-01", to: "2026-12-31" })).toEqual({ gte: local(2026, 12, 1), lt: local(2027, 1, 1) });
    expect(rangeBounds({ from: "", to: "" })).toEqual({});
  });
  it("inTxRange: tepi hari, toko, dan Mode Latihan", () => {
    const q = { from: "2026-12-01", to: "2026-12-25", storeId: "mj" };
    expect(inTxRange(tx("a", local(2026, 12, 1)), q)).toBe(true);
    expect(inTxRange(tx("a", local(2026, 12, 25, 23, 59, 59)), q)).toBe(true);
    expect(inTxRange(tx("a", local(2026, 12, 26)), q)).toBe(false);
    expect(inTxRange(tx("a", local(2026, 12, 5), { storeId: "ml" }), q)).toBe(false);
    expect(inTxRange(tx("a", local(2026, 12, 5), { training: true }), q)).toBe(false);
  });
});

describe("perubahan live", () => {
  const q = { from: "2026-12-01", to: "2026-12-31", storeId: null };
  it("status baru menimpa, nota baru ditambah di atas, luar rentang diabaikan", () => {
    const a = tx("a", local(2026, 12, 2), { hasProof: true });
    const b = tx("b", local(2026, 12, 3));
    const a2 = { ...a, status: "cancelled" as const, hasProof: false };
    const c = tx("c", local(2026, 12, 9));
    const changes = changedTx([c, a2, b, tx("z", local(2026, 11, 1))], [a, b]);
    const out = upsertTx([b, a], changes, q);
    expect(out.map((t) => t.id)).toEqual(["c", "b", "a"]);
    expect(out[2]).toMatchObject({ status: "cancelled", hasProof: true });
  });
  it("tidak ada perubahan relevan → referensi sama (tanpa render ulang)", () => {
    const rows = [tx("a", local(2026, 12, 2))];
    expect(upsertTx(rows, [], q)).toBe(rows);
  });
});
