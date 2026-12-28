"use client";

// Tujuan QR nota: dibuka pelanggan tanpa login. Data dari RPC verify_receipt (satu nota, kolom aman saja).

import Link from "next/link";
import { useParams } from "next/navigation";
import { useCallback, useEffect, useState } from "react";
import { formatRupiah } from "@/lib/dummy";
import { supabase, isSupabaseReady } from "@/lib/supabase";
import { useAuth } from "@/store/auth";
import { isReceiptId, verifyStatus, type VerifiedReceipt } from "@/lib/verify-receipt";
import { Icon } from "@/components/icons";
import { joinInfo } from "@/lib/label-text";

const TONE = {
  success: "bg-success/15 text-success",
  warning: "bg-apricot/15 text-apricot",
  danger: "bg-danger/15 text-danger",
} as const;

export default function VerifyPage() {
  const { id } = useParams<{ id: string }>();
  const isStaff = useAuth((a) => !!a.staff);
  const [state, setState] = useState<"loading" | "ok" | "notfound" | "error">("loading");
  const [r, setR] = useState<VerifiedReceipt | null>(null);

  const load = useCallback(async () => {
    if (!isReceiptId(id)) return setState("notfound");
    setState("loading");
    try {
      if (!isSupabaseReady) throw new Error("offline");
      const { data, error } = await supabase.rpc("verify_receipt", { p_id: id });
      if (error) throw error;
      setR(data as VerifiedReceipt | null);
      setState(data ? "ok" : "notfound");
    } catch {
      setState("error"); // gagal jaringan ≠ nota palsu
    }
  }, [id]);

  useEffect(() => { void load(); }, [load]);

  const st = r ? verifyStatus(r) : null;

  return (
    <div className="mx-auto max-w-md p-4">
      {isStaff && (
        <Link href="/transactions" className="btn-ghost mb-3 inline-flex text-xs">
          <Icon name="arrow-left" size={14} /> Kembali ke Transaksi
        </Link>
      )}

      {state === "loading" && <p className="p-6 text-center text-gray-600">Memverifikasi…</p>}

      {state === "notfound" && (
        <div className="p-6 text-center text-danger">
          <Icon name="alert" size={32} className="mx-auto" />
          <p className="mt-2 font-bold">Nota tidak ditemukan.</p>
          <p className="mt-1 text-sm text-gray-600">Tunjukkan nota ini ke toko untuk dicek.</p>
        </div>
      )}

      {state === "error" && (
        <div role="alert" className="p-6 text-center text-gray-600">
          <p>Belum bisa memeriksa nota. Cek koneksi internet, lalu coba lagi.</p>
          <button onClick={() => void load()} className="btn-primary mt-3">Coba lagi</button>
        </div>
      )}

      {state === "ok" && r && st && (
        <>
          <div className="card card-pad text-center">
            <div className={`mx-auto flex h-14 w-14 items-center justify-center rounded-full ${TONE[st.tone]}`}>
              <Icon name={st.tone === "success" ? "check" : st.tone === "danger" ? "alert" : "transactions"} size={30} />
            </div>
            <h1 className="mt-3 text-lg font-extrabold text-ink">{st.title}</h1>
            <div className="mt-1 text-sm text-gray-600">{r.number}</div>
          </div>

          <div className="card card-pad mt-3">
            {r.store && <Row label="Toko" value={r.store} />}
            <Row
              label="Tanggal"
              value={new Date(r.created_at).toLocaleString("id-ID", { timeZone: "Asia/Jakarta", dateStyle: "medium", timeStyle: "short" })}
            />
            <Row label="Metode" value={r.payment_method.toUpperCase()} />
            {r.kind === "rental" && <Row label="Jenis" value="Sewa" />}
            <div className="mt-2 space-y-1 border-t border-black/5 pt-2">
              {r.items.map((it, i) => {
                const info = joinInfo([it.size, it.color], "/");
                return (
                  <div key={i} className="flex justify-between gap-3 text-sm">
                    <span className="text-ink">
                      {it.name} <span className="text-gray-600">{info ? `(${info}) ` : ""}x{it.quantity}</span>
                    </span>
                    <span className="shrink-0 font-medium tnum">{formatRupiah(it.total)}</span>
                  </div>
                );
              })}
            </div>
            <div className="mt-2 border-t border-black/5 pt-2">
              {r.discount > 0 && <Row label="Diskon" value={`−${formatRupiah(r.discount)}`} />}
              <div className="flex justify-between text-base font-extrabold">
                <span>Total</span>
                <span className="text-olive tnum">{formatRupiah(r.total)}</span>
              </div>
              {st.tone === "warning" && <Row label="Sudah dibayar" value={formatRupiah(r.amount_paid)} />}
            </div>
          </div>
          <p className="mt-2 text-center text-xs text-gray-600">Verifikasi resmi Kebaya Oma</p>
        </>
      )}
    </div>
  );
}

function Row({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex justify-between gap-3 text-sm">
      <span className="text-gray-600">{label}</span>
      <span className="text-right font-medium text-ink">{value}</span>
    </div>
  );
}
