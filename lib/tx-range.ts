// lib/tx-range.ts — pengambilan nota LENGKAP per rentang tanggal & toko untuk /reports dan /transactions.
// Latar (keluhan 26 Des 2026): kedua halaman membaca store global yang hanya memuat 200 nota terakhir
// (atau 30 nota sisa localStorage), sehingga periode lama tampil "Tidak ada transaksi" dan omzet kurang.
// Bagian murni (tanpa Supabase/React) ada di sini agar bisa diuji; hook-nya di lib/use-tx-range.ts.

import { toLocalDayKey, type Transaction } from "@/lib/dummy";

export interface TxRangeQuery {
  from: string; // YYYY-MM-DD hari lokal, "" = tanpa batas awal
  to: string; // YYYY-MM-DD hari lokal (inklusif), "" = tanpa batas akhir
  storeId: string | null; // null = semua toko yang diizinkan RLS
}

/** Di bawah batas baris PostgREST (1000), jadi satu halaman tidak pernah terpotong diam-diam. */
export const TX_PAGE_SIZE = 500;

/** Batas waktu UTC untuk hari lokal: awal inklusif, akhir eksklusif (awal hari berikutnya). */
export function rangeBounds(q: Pick<TxRangeQuery, "from" | "to">): { gte?: string; lt?: string } {
  const out: { gte?: string; lt?: string } = {};
  if (q.from) out.gte = new Date(q.from + "T00:00:00").toISOString();
  if (q.to) {
    const end = new Date(q.to + "T00:00:00");
    end.setDate(end.getDate() + 1);
    out.lt = end.toISOString();
  }
  return out;
}

export function inTxRange(t: Transaction, q: TxRangeQuery): boolean {
  if (t.training) return false; // Mode Latihan tidak pernah masuk laporan
  if (q.storeId && t.storeId !== q.storeId) return false;
  const day = toLocalDayKey(t.createdAt);
  if (q.from && day < q.from) return false;
  if (q.to && day > q.to) return false;
  return true;
}

/** Nota yang dibuat saat offline: id "local-…", belum ada di database. */
export const isLocalTx = (t: Pick<Transaction, "id">) => t.id.startsWith("local-");

/** Baris store yang berubah/baru antara dua keadaan (perbandingan referensi). */
export function changedTx(next: Transaction[], prev: Transaction[]): Transaction[] {
  const seen = new Set(prev);
  return next.filter((t) => !seen.has(t));
}

/** Timpa/tambah nota dalam rentang; nota yang tidak masuk rentang diabaikan. Terbaru di atas. */
export function upsertTx(rows: Transaction[], changes: Transaction[], q: TxRangeQuery): Transaction[] {
  const relevant = changes.filter((t) => inTxRange(t, q));
  if (relevant.length === 0) return rows;
  const byId = new Map(rows.map((t) => [t.id, t]));
  for (const t of relevant) {
    const old = byId.get(t.id);
    byId.set(t.id, old ? { ...t, hasProof: t.hasProof || old.hasProof } : t);
  }
  return [...byId.values()].sort((a, b) => b.createdAt.localeCompare(a.createdAt));
}

interface Page<T> {
  data: T[] | null;
  error: unknown;
  count?: number | null;
}

/**
 * Ambil semua halaman berurutan. Nota baru yang masuk di tengah proses hanya menggeser baris
 * (jadi dobel, dibuang lewat id). Kalau jumlah akhir kurang dari hitungan server → lempar error:
 * laporan tidak boleh diam-diam kurang.
 */
export async function fetchAllPages<T extends { id: string }>(
  getPage: (offset: number, limit: number) => PromiseLike<Page<T>>,
  size = TX_PAGE_SIZE
): Promise<T[]> {
  const byId = new Map<string, T>();
  let expected: number | null = null;
  for (let offset = 0; ; offset += size) {
    const { data, error, count } = await getPage(offset, size);
    if (error) throw error;
    if (expected === null && count != null) expected = count;
    for (const row of data ?? []) byId.set(row.id, row);
    if ((data?.length ?? 0) < size) break;
  }
  if (expected !== null && byId.size < expected) {
    throw new Error(`Data nota belum lengkap: termuat ${byId.size} dari ${expected}. Coba muat ulang.`);
  }
  return [...byId.values()];
}
