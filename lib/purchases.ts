// lib/purchases.ts — Purchasing: catatan belanja khusus superadmin (permintaan Cik Glori, 2026-12-28).
// Mandiri: tidak mengubah stok, modal produk, petty cash, atau laporan.

export interface Purchase {
  id: string;
  storeId: string | null; // null = umum / gabungan
  date: string; // 'YYYY-MM-DD'
  category: string;
  item: string;
  supplier: string | null;
  qty: number;
  unit: string;
  unitPrice: number;
  total: number;
  note: string | null;
  hasPhoto: boolean;
}

export const PURCHASE_CATEGORIES = ["Kulakan", "Kain", "Aksesoris", "Perlengkapan", "Lainnya"] as const;
export const PURCHASE_UNITS = ["pcs", "meter", "yard", "roll", "kodi", "lusin", "kg", "pack"] as const;

/** Kolom daftar; photo_url (base64, besar) sengaja tidak ikut. */
export const PURCHASE_COLUMNS =
  "id, store_id, date, category, item, supplier, qty, unit, unit_price, total, note, has_photo";

export function toPurchase(r: any): Purchase {
  return {
    id: r.id,
    storeId: r.store_id ?? null,
    date: r.date,
    category: r.category,
    item: r.item,
    supplier: r.supplier ?? null,
    qty: Number(r.qty),
    unit: r.unit,
    unitPrice: Number(r.unit_price),
    total: Number(r.total),
    note: r.note ?? null,
    hasPhoto: !!r.has_photo,
  };
}

/** Angka ketikan pengguna: koma desimal diterima ("2,5" meter). Tidak valid = 0. */
export function parseQty(raw: string): number {
  const n = Number(raw.trim().replace(",", "."));
  return Number.isFinite(n) && n > 0 ? Math.round(n * 100) / 100 : 0;
}

export function validatePurchase(p: { date: string; item: string; qty: number; unitPrice: number }): string | null {
  if (!p.date) return "Tanggal wajib diisi.";
  if (!p.item.trim()) return "Nama barang wajib diisi.";
  if (!(p.qty > 0)) return "Jumlah harus lebih dari 0.";
  if (!(p.unitPrice > 0)) return "Harga satuan harus lebih dari 0.";
  return null;
}

export function purchasesByCategory(list: Purchase[]): [string, number][] {
  const m = new Map<string, number>();
  for (const p of list) m.set(p.category, (m.get(p.category) ?? 0) + p.total);
  return [...m.entries()].sort((a, b) => b[1] - a[1]);
}
