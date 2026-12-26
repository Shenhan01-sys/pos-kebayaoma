"use client";

// lib/use-tx-range.ts — hook nota lengkap per rentang (lihat lib/tx-range.ts untuk latarnya).
// Data diambil langsung dari Supabase per rentang/toko; perubahan di store global (checkout, batal,
// pelunasan, realtime) ditimpakan ke hasilnya tanpa mengunduh ulang seluruh rentang.

import { useCallback, useEffect, useMemo, useState } from "react";
import { transactions as dummyTx, type Transaction } from "@/lib/dummy";
import { humanizeError } from "@/lib/errors";
import { mapTransactionItemRow, mapTransactionRow } from "@/lib/store-mappers";
import { isSupabaseReady, supabase } from "@/lib/supabase";
import {
  changedTx, fetchAllPages, inTxRange, isLocalTx, rangeBounds, upsertTx, type TxRangeQuery,
} from "@/lib/tx-range";
import { useData } from "@/store/data";

// Kolom eksplisit TANPA photo_proof (E21): foto bukti base64 terlalu berat untuk daftar.
const TX_COLUMNS = `
  id, number, store_id, cashier, customer_id, customer_name, status, payment_method, payment_status,
  subtotal, tax, discount, total, amount_paid, change, qris_ref, kind, due_date, dp_amount, dp_method, created_at,
  transaction_items (*)
`;

async function loadRange(q: TxRangeQuery, withProof: boolean): Promise<Transaction[]> {
  const { gte, lt } = rangeBounds(q);
  const scoped = (query: any) => {
    if (gte) query = query.gte("created_at", gte);
    if (lt) query = query.lt("created_at", lt);
    if (q.storeId) query = query.eq("store_id", q.storeId);
    return query.order("created_at", { ascending: false }).order("id", { ascending: false });
  };
  const [rows, proofs] = await Promise.all([
    fetchAllPages<any>((offset, limit) =>
      scoped(supabase.from("transactions").select(TX_COLUMNS, { count: "exact" })).range(offset, offset + limit - 1)
    ),
    withProof
      ? fetchAllPages<{ id: string }>((offset, limit) =>
          scoped(supabase.from("transactions").select("id").not("photo_proof", "is", null)).range(offset, offset + limit - 1)
        )
      : Promise.resolve([]),
  ]);
  const proofIds = new Set(proofs.map((p) => p.id));
  return rows.map((t) => ({
    ...mapTransactionRow(t, (t.transaction_items ?? []).map(mapTransactionItemRow)),
    hasProof: proofIds.has(t.id),
  }));
}

export interface TxRangeResult {
  rows: Transaction[];
  loading: boolean;
  /** Terisi = gagal memuat; `rows` hanya berisi nota yang kebetulan ada di perangkat (TIDAK lengkap). */
  error: string | null;
  reload: () => void;
}

const EMPTY: Transaction[] = [];

export function useTxRange(from: string, to: string, storeId: string | null, withProof = false): TxRangeResult {
  const [nonce, setNonce] = useState(0);
  const key = `${from}|${to}|${storeId ?? ""}|${withProof}|${nonce}`;
  const [state, setState] = useState<{ key: string; rows: Transaction[]; error: string | null }>({
    key: "", rows: EMPTY, error: null,
  });
  const storeTx = useData((s) => s.transactions);

  useEffect(() => {
    const q: TxRangeQuery = { from, to, storeId };
    if (!isSupabaseReady) {
      setState({ key, rows: EMPTY, error: null }); // mode demo: baris dari store + contoh, lihat di bawah
      return;
    }
    let active = true;
    let loaded = false;
    let pending: Transaction[] = []; // perubahan yang terjadi selagi mengunduh
    const unsub = useData.subscribe((next, prev) => {
      if (next.transactions === prev.transactions) return;
      const changes = changedTx(next.transactions, prev.transactions).filter((t) => !isLocalTx(t));
      if (changes.length === 0) return;
      if (!loaded) { pending = [...pending, ...changes]; return; }
      setState((s) => (s.key === key ? { ...s, rows: upsertTx(s.rows, changes, q) } : s));
    });
    // Jeda singkat: mengetik tanggal memicu beberapa perubahan beruntun.
    const timer = setTimeout(async () => {
      try {
        const rows = await loadRange(q, withProof);
        if (!active) return;
        loaded = true;
        setState({ key, rows: upsertTx(rows, pending, q), error: null });
      } catch (err) {
        if (!active) return;
        loaded = true;
        const local = useData.getState().transactions.filter((t) => !isLocalTx(t));
        setState({ key, rows: upsertTx([], local, q), error: humanizeError(err, { action: "memuat nota" }) });
      }
    }, 250);
    return () => { active = false; clearTimeout(timer); unsub(); };
  }, [key, from, to, storeId, withProof]);

  const loading = state.key !== key;
  const rows = useMemo(() => {
    if (loading) return EMPTY;
    const q: TxRangeQuery = { from, to, storeId };
    // Nota contoh HANYA untuk mode demo — dulu ikut terhitung di laporan produksi (2–3 Sep 2026).
    if (!isSupabaseReady) return upsertTx(EMPTY, [...dummyTx, ...storeTx], q);
    // Nota offline yang belum terkirim: ditampilkan selama masih ada di store.
    const offline = storeTx.filter((t) => isLocalTx(t) && inTxRange(t, q));
    return offline.length ? upsertTx(state.rows, offline, q) : state.rows;
  }, [loading, state.rows, storeTx, from, to, storeId]);

  const reload = useCallback(() => setNonce((n) => n + 1), []);
  return { rows, loading, error: loading ? null : state.error, reload };
}
