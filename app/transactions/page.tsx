"use client";

import { useEffect, useMemo, useState } from "react";
import Link from "next/link";
import {
  formatRupiah,
  todayLocalKey,
  type Transaction,
  type TransactionItem,
  type PaymentMethod,
} from "@/lib/dummy";
import { useAuth } from "@/store/auth";
import { useData } from "@/store/data";
import { canManageTransactions, canSeeCost, canSeeProfit, canSeeSalesTotals } from "@/lib/roles";
import { useTxRange } from "@/lib/use-tx-range";
import { Icon } from "@/components/icons";
import TransferPanel from "@/components/TransferPanel";
import Receipt from "@/components/Receipt";

const METHOD_LABELS: Record<PaymentMethod, string> = {
  qris: "QRIS",
  cash: "Cash",
  transfer: "Transfer",
  shopee: "Shopee",
};
const METHODS: PaymentMethod[] = ["qris", "cash", "transfer", "shopee"];

interface ItemRow {
  tx: Transaction;
  item: TransactionItem;
  isFirstOfNota: boolean;
  isLastOfNota: boolean;
  gross: number; // G = qty × unitPrice
  lineCost: number; // E × D (cost×qty)
  margin: number; // J = G − I − lineCost
  runningTotal: number; // H = nota total (akumulasi)
}

/** Rentang panjang bisa ribuan baris: tabel ditampilkan bertahap, total tetap dari semua nota. */
const ROWS_STEP = 300;

function todayStr() {
  return todayLocalKey();
}

export default function TransactionsPage() {
  const auth = useAuth();
  // E12: kasir & admin read-only; batal/refund = superadmin + manager.
  const isStaff = auth.staff?.role === "kasir" || auth.staff?.role === "admin";
  const canManage = canManageTransactions(auth.staff?.role);
  const showCost = canSeeCost(auth.staff?.role);
  const showProfit = canSeeProfit(auth.staff?.role);
  const showTotals = canSeeSalesTotals(auth.staff?.role);
  const colCount = 13 + (showCost ? 1 : 0) + (showProfit ? 1 : 0);
  // E26: rentang tanggal ala /reports (Dari–s.d–Sampai) menggantikan filter 1 hari.
  // Default hari ini; staff (kasir/admin) tetap terkunci hari berjalan (aturan E11).
  const [from, setFrom] = useState<string>(todayStr());
  const [to, setTo] = useState<string>(todayStr());
  const [methodFilter, setMethodFilter] = useState<PaymentMethod | "all">("all");
  // Default ikut toko aktif di switcher; "Semua" = benar-benar semua toko (data diambil per pilihan ini).
  const activeStoreId = useData((s) => s.activeStoreId);
  const [storeFilter, setStoreFilter] = useState<string | "all">(activeStoreId ?? "all");
  useEffect(() => { setStoreFilter(activeStoreId ?? "all"); }, [activeStoreId]);
  const stores = useData((s) => s.stores);
  const vendors = useData((s) => s.vendors);
  // Manager-all (storeId null) boleh filter per toko; staff terkunci ikut scope datanya.
  const canSeeAllStores = auth.staff?.storeId === null || auth.staff?.storeId === undefined;
  const storePrefixOf = (id?: string) =>
    stores.find((t) => t.id === id)?.prefix ?? "—";
  const [showVoided, setShowVoided] = useState(false);
  const [photoView, setPhotoView] = useState<string | null>(null);
  // 2026-11-24: klik baris → nota digital utuh (tabel lebar terpotong; mudah dilihat & di-screenshot)
  const [receiptTx, setReceiptTx] = useState<Transaction | null>(null);
  // E21: foto bukti tak ikut daftar — diambil saat tombol diklik
  const [proofLoadingId, setProofLoadingId] = useState<string | null>(null);
  const [proofMsg, setProofMsg] = useState<string | null>(null);
  async function openProof(tx: Transaction) {
    if (tx.photoProof) { setPhotoView(tx.photoProof); return; }
    if (proofLoadingId) return; // cegah klik ganda
    setProofLoadingId(tx.id);
    setProofMsg(null);
    useData.setState({ error: null });
    const proof = await useData.getState().fetchPhotoProof(tx.id);
    setProofLoadingId(null);
    if (proof) setPhotoView(proof);
    else setProofMsg(useData.getState().error ?? "Foto bukti tidak ditemukan.");
  }
  const [confirm, setConfirm] = useState<{
    tx: Transaction;
    action: "cancelled" | "refunded";
  } | null>(null);
  // E6: modal pelunasan pre-order
  const [settle, setSettle] = useState<Transaction | null>(null);
  const [settleMethod, setSettleMethod] = useState<PaymentMethod>("cash");
  const [settleBusy, setSettleBusy] = useState(false);
  const settlePreorder = useData((s) => s.settlePreorder);
  const [actionError, setActionError] = useState<string | null>(null);

  // Store global hanya memuat nota terbaru, sedangkan batal/refund/pelunasan mencari notanya di sana.
  // Tanpa ini, aksi pada nota lama hanya berubah di layar dan tidak pernah sampai ke database.
  function ensureInStore(tx: Transaction) {
    useData.setState((s) =>
      s.transactions.some((t) => t.id === tx.id) ? {} : { transactions: [...s.transactions, tx] }
    );
  }

  async function doSettle() {
    if (!settle) return;
    setSettleBusy(true);
    const remaining = Math.max(0, (settle.total ?? 0) - (settle.amountPaid ?? 0));
    ensureInStore(settle);
    const ok = await settlePreorder(settle.id, settleMethod, remaining);
    setSettleBusy(false);
    if (ok) setSettle(null);
  }

  const effectiveFrom = isStaff ? todayStr() : from;
  const effectiveTo = isStaff ? todayStr() : to;
  // Nota lengkap untuk rentang & toko terpilih, langsung dari database (bukan 200 nota terakhir di store).
  const {
    rows: all, loading, error: loadError, reload,
  } = useTxRange(
    effectiveFrom,
    effectiveTo,
    canSeeAllStores ? (storeFilter === "all" ? null : storeFilter) : activeStoreId,
    true
  );
  const [visibleRows, setVisibleRows] = useState(ROWS_STEP);
  useEffect(() => { setVisibleRows(ROWS_STEP); }, [effectiveFrom, effectiveTo, methodFilter, storeFilter]);

  const dayTx = useMemo(() => {
    return all
      .filter((t) => {
        if (!showVoided && (t.status === "cancelled" || t.status === "refunded"))
          return false;
        if (methodFilter !== "all" && t.paymentMethod !== methodFilter) return false;
        return true;
      })
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt)); // terbaru di atas
  }, [all, methodFilter, showVoided]);

  const rows = useMemo<ItemRow[]>(() => {
    const out: ItemRow[] = [];
    for (const tx of dayTx) {
      tx.items.forEach((item, idx) => {
        const gross = item.quantity * item.unitPrice;
        const lineCost = (item.costPrice || 0) * item.quantity;
        const margin = gross - (item.discount || 0) - lineCost;
        out.push({
          tx,
          item,
          isFirstOfNota: idx === 0,
          isLastOfNota: idx === tx.items.length - 1,
          gross,
          lineCost,
          margin,
          runningTotal: tx.total,
        });
      });
    }
    return out;
  }, [dayTx]);

  const recap = useMemo(() => {
    const byMethod: Record<PaymentMethod, number> = {
      qris: 0,
      cash: 0,
      transfer: 0,
      shopee: 0,
    };
    let omset = 0;
    let cost = 0;
    let count = 0;
    for (const tx of dayTx) {
      byMethod[tx.paymentMethod] += tx.total;
      omset += tx.total;
      cost += tx.items.reduce(
        (s, i) => s + (i.costPrice || 0) * i.quantity,
        0
      );
      count += 1;
    }
    return { byMethod, omset, cost, net: omset - cost, count };
  }, [dayTx]);

  async function doConfirm() {
    if (!confirm) return;
    const { tx, action } = confirm;
    setConfirm(null);
    setActionError(null);
    ensureInStore(tx);
    useData.setState({ error: null });
    // Status di layar baru berubah setelah database menerima (hook menimpa baris dari store).
    await useData.getState().setTransactionStatus(tx.id, action);
    const err = useData.getState().error;
    if (err) setActionError(`Nota ${tx.number} belum ${action === "refunded" ? "di-refund" : "dibatalkan"}: ${err}`);
  }

  return (
    <div>
      <div className="mb-4 flex flex-wrap items-end justify-between gap-3">
        <h1 className="text-2xl font-extrabold tracking-tight text-ink">
          Laporan Transaksi
        </h1>
        <div className="flex flex-wrap items-end gap-2">
          <label className="text-xs text-gray-600">
            Dari
            <input
              type="date"
              value={isStaff ? todayStr() : from}
              onChange={(e) => setFrom(e.target.value)}
              disabled={isStaff}
              className="input ml-2 py-1.5 text-sm disabled:opacity-60"
            />
          </label>
          <span className="pb-2 text-xs text-gray-500">s.d</span>
          <label className="text-xs text-gray-600">
            Sampai
            <input
              type="date"
              value={isStaff ? todayStr() : to}
              onChange={(e) => setTo(e.target.value)}
              disabled={isStaff}
              className="input ml-2 py-1.5 text-sm disabled:opacity-60"
            />
          </label>
          <label className="text-xs text-gray-600">
            Metode
            <select
              value={methodFilter}
              onChange={(e) =>
                setMethodFilter(e.target.value as PaymentMethod | "all")
              }
              className="input ml-2 py-1.5 text-sm"
            >
              <option value="all">Semua</option>
              {METHODS.map((m) => (
                <option key={m} value={m}>
                  {METHOD_LABELS[m]}
                </option>
              ))}
            </select>
          </label>
          {canSeeAllStores && stores.length > 0 && (
            <label className="text-xs text-gray-600">
              Toko
              <select
                value={storeFilter}
                onChange={(e) => setStoreFilter(e.target.value as string | "all")}
                className="input ml-2 py-1.5 text-sm"
              >
                <option value="all">Semua</option>
                {stores.map((t) => (
                  <option key={t.id} value={t.id}>
                    {t.prefix} · {t.name}
                  </option>
                ))}
              </select>
            </label>
          )}
          <label className="flex items-center gap-1.5 text-xs text-gray-600">
            <input
              type="checkbox"
              checked={showVoided}
              onChange={(e) => setShowVoided(e.target.checked)}
            />
            Tampilkan void/refund
          </label>
        </div>
      </div>

      {loadError && (
        <div className="mb-3 flex flex-wrap items-center gap-3 rounded-xl bg-danger/10 px-3 py-2 text-sm font-medium text-danger">
          <span>{loadError} Daftar dan total di bawah belum lengkap.</span>
          <button onClick={reload} className="btn-soft px-3 py-1 text-xs">Coba lagi</button>
        </div>
      )}
      {actionError && (
        <p className="mb-3 rounded-xl bg-danger/10 px-3 py-2 text-sm font-medium text-danger">{actionError}</p>
      )}

      <TransferPanel />

      <div className="flex flex-col gap-4 lg:flex-row">
        {/* Buku besar table B–K */}
        <div className="card flex-1 overflow-auto">
          <table className="w-full text-sm">
            <thead className="bg-beige/70 text-left text-olive">
              <tr>
                <th className="p-2.5 font-semibold">No. Nota</th>
                <th className="p-2.5 font-semibold">Toko</th>
                <th className="p-2.5 font-semibold">Waktu</th>
                <th className="p-2.5 font-semibold">Produk</th>
                <th className="p-2.5 text-right font-semibold">Qty</th>
                {showCost && <th className="p-2.5 text-right font-semibold">Cost</th>}
                <th className="p-2.5 text-right font-semibold">Price</th>
                <th className="p-2.5 text-right font-semibold">Total</th>
                <th className="p-2.5 text-right font-semibold">YT</th>
                <th className="p-2.5 text-right font-semibold">Disc</th>
                {showProfit && <th className="p-2.5 text-right font-semibold">Margin</th>}
                <th className="p-2.5 font-semibold">Ket</th>
                <th className="p-2.5 font-semibold">Method</th>
                <th className="p-2.5 font-semibold">Bukti</th>
                <th className="p-2.5 font-semibold">Aksi</th>
              </tr>
            </thead>
            <tbody>
              {rows.slice(0, visibleRows).map((r, i) => {
                const voided =
                  r.tx.status === "cancelled" || r.tx.status === "refunded";
                return (
                  <tr
                    key={i}
                    onClick={() => setReceiptTx(r.tx)}
                    title="Klik untuk lihat nota"
                    className={[
                      "cursor-pointer border-t border-black/5 hover:bg-beige/40",
                      r.isFirstOfNota ? "border-t-2 border-t-olive/20" : "",
                      voided ? "opacity-50 line-through" : "",
                    ].join(" ")}
                  >
                    <td className="p-2.5 align-top">
                      {r.isFirstOfNota ? (
                        <Link
                          href={`/verify/${r.tx.id}`}
                          onClick={(e) => e.stopPropagation()}
                          className="font-semibold text-apricot hover:underline"
                        >
                          {r.tx.number}
                        </Link>
                      ) : (
                        ""
                      )}
                      {r.isFirstOfNota && r.tx.kind === "rental" ? (
                        <span className="pill-violet ml-1 text-[10px]" title="Transaksi sewa — kelola di menu Sewa">Sewa</span>
                      ) : null}
                      {r.isFirstOfNota && r.tx.kind === "preorder" ? (
                        <span className="pill-apricot ml-1 text-[10px]" title={r.tx.dueDate ? `Tempo ${r.tx.dueDate}` : "Pre-order"}>PO</span>
                      ) : null}
                      {r.isFirstOfNota && r.tx.status === "partial" ? (
                        <span className="pill-warning ml-1 text-[10px]">kurang {formatRupiah(Math.max(0, (r.tx.total ?? 0) - (r.tx.amountPaid ?? 0)))}</span>
                      ) : null}
                    </td>
                    <td className="p-2.5 align-top text-xs text-gray-600">
                      {r.isFirstOfNota
                        ? new Date(r.tx.createdAt).toLocaleString("id-ID", {
                            hour: "2-digit",
                            minute: "2-digit",
                            day: "2-digit",
                            month: "short",
                          })
                        : ""}
                    </td>
                    <td className="p-2.5 align-top">
                      {r.isFirstOfNota ? (
                        <span className="pill pill-soft">{storePrefixOf(r.tx.storeId)}</span>
                      ) : (
                        ""
                      )}
                    </td>
                    <td className="p-2.5 align-top font-medium text-ink">
                      {r.item.name}
                      {r.item.size && r.item.size !== "One Size" ? (
                        <span className="ml-1 text-xs text-gray-500">
                          · {r.item.size}
                          {r.item.color ? ` · ${r.item.color}` : ""}
                        </span>
                      ) : null}
                      {r.item.vendorId ? (
                        <span className="pill-violet ml-1.5 text-[10px]">
                          {vendors.find((v) => v.id === r.item.vendorId)?.name ?? "vendor"}
                        </span>
                      ) : null}
                    </td>
                    <td className="p-2.5 text-right align-top tnum">
                      {r.item.quantity}
                    </td>
                    {showCost && (
                      <td className="p-2.5 text-right align-top tnum text-gray-600">
                        {formatRupiah(r.item.costPrice)}
                      </td>
                    )}
                    <td className="p-2.5 text-right align-top tnum">
                      {formatRupiah(r.item.unitPrice)}
                    </td>
                    <td className="p-2.5 text-right align-top tnum font-medium">
                      {formatRupiah(r.gross)}
                    </td>
                    <td className="p-2.5 text-right align-top tnum font-bold text-olive">
                      {r.isLastOfNota ? formatRupiah(r.runningTotal) : ""}
                    </td>
                    <td className="p-2.5 text-right align-top tnum text-danger">
                      {r.item.discount ? `−${formatRupiah(r.item.discount)}` : "—"}
                    </td>
                    {showProfit && (
                      <td
                        className={[
                          "p-2.5 text-right align-top tnum font-semibold",
                          r.margin < 0 ? "text-danger" : "text-olive",
                        ].join(" ")}
                      >
                        {formatRupiah(r.margin)}
                      </td>
                    )}
                    <td className="p-2.5 align-top">
                      {r.item.unitPrice === 0 ? (
                        <span className="pill pill-info">bonus</span>
                      ) : (
                        ""
                      )}
                    </td>
                    <td className="p-2.5 align-top">
                      {r.isFirstOfNota ? (
                        <span
                          className={[
                            "pill",
                            r.tx.paymentMethod === "qris"
                              ? "pill-info"
                              : r.tx.paymentMethod === "cash"
                              ? "pill-success"
                              : r.tx.paymentMethod === "shopee"
                              ? "pill-warning"
                              : "pill-soft",
                          ].join(" ")}
                        >
                          {METHOD_LABELS[r.tx.paymentMethod]}
                        </span>
                      ) : (
                        ""
                      )}
                    </td>
                    <td className="p-2.5 align-top" onClick={(e) => e.stopPropagation()}>
                      {r.isFirstOfNota ? (
                        r.tx.photoProof || r.tx.hasProof ? (
                          <button
                            onClick={() => openProof(r.tx)}
                            disabled={proofLoadingId === r.tx.id}
                            className="inline-flex h-7 w-7 items-center justify-center rounded-full bg-violet/10 text-violet transition hover:bg-violet/20 disabled:opacity-50"
                            title={proofLoadingId === r.tx.id ? "Memuat foto…" : "Lihat foto bukti"}
                            aria-label="Lihat foto bukti"
                          >
                            <Icon name="photo" size={14} />
                          </button>
                        ) : (
                          <span className="text-xs text-gray-400">—</span>
                        )
                      ) : (
                        ""
                      )}
                    </td>
                    <td className="p-2.5 align-top" onClick={(e) => e.stopPropagation()}>
                      {r.isFirstOfNota && r.tx.status === "partial" && canManage ? (
                        <div className="flex gap-1">
                          <button
                            onClick={() => { setSettleMethod((r.tx.paymentMethod === "qris" ? "cash" : r.tx.paymentMethod) as PaymentMethod); setSettle(r.tx); }}
                            className="btn-primary px-2 py-0.5 text-[10px]"
                          >
                            Lunas
                          </button>
                          <button
                            onClick={() => setConfirm({ tx: r.tx, action: "cancelled" })}
                            className="btn-danger px-2 py-0.5 text-[10px]"
                          >
                            Batal
                          </button>
                        </div>
                      ) : r.isFirstOfNota && r.tx.status === "paid" && canManage ? (
                        <div className="flex gap-1">
                          <button
                            onClick={() =>
                              setConfirm({ tx: r.tx, action: "cancelled" })
                            }
                            className="btn-danger px-2 py-0.5 text-[10px]"
                          >
                            Batal
                          </button>
                          <button
                            onClick={() =>
                              setConfirm({ tx: r.tx, action: "refunded" })
                            }
                            className="btn-soft px-2 py-0.5 text-[10px]"
                          >
                            Refund
                          </button>
                        </div>
                      ) : (
                        ""
                      )}
                    </td>
                  </tr>
                );
              })}
              {rows.length > visibleRows && (
                <tr>
                  <td className="p-3" colSpan={colCount}>
                    <button onClick={() => setVisibleRows((n) => n + ROWS_STEP)} className="btn-soft px-3 py-1 text-xs">
                      Tampilkan {Math.min(ROWS_STEP, rows.length - visibleRows)} baris lagi ({visibleRows} dari {rows.length})
                    </button>
                  </td>
                </tr>
              )}
              {rows.length === 0 && (
                <tr>
                  <td
                    className="p-4 text-center text-gray-600"
                    colSpan={colCount}
                  >
                    {loading
                      ? "Memuat transaksi…"
                      : loadError
                      ? "Data belum bisa dimuat."
                      : `Tidak ada transaksi pada rentang ${effectiveFrom || "…"} s.d. ${effectiveTo || "…"}.`}
                  </td>
                </tr>
              )}
            </tbody>
            {rows.length > 0 && showTotals && (
              <tfoot className="bg-beige/60 text-olive">
                <tr className="border-t-2 border-olive/30">
                  <td className="p-2.5 font-bold" colSpan={4}>
                    Total {recap.count} nota
                  </td>
                  <td className="p-2.5" colSpan={showCost ? 4 : 3}></td>
                  <td className="p-2.5 text-right font-bold tnum">
                    {formatRupiah(recap.omset)}
                  </td>
                  <td className="p-2.5"></td>
                  {showProfit && (
                    <td className="p-2.5 text-right font-bold tnum text-olive">
                      {formatRupiah(recap.net)}
                    </td>
                  )}
                  <td className="p-2.5" colSpan={4}></td>
                </tr>
              </tfoot>
            )}
          </table>
        </div>

        {/* Sidebar rekap metode bayar */}
        <aside className="w-full lg:w-72 shrink-0 space-y-3">
          {showTotals && <div className="card p-4">
            <h2 className="mb-3 text-sm font-bold uppercase tracking-wide text-olive">
              Rekap Metode Bayar
            </h2>
            <ul className="space-y-2 text-sm">
              {METHODS.map((m) => (
                <li
                  key={m}
                  className="flex items-center justify-between border-b border-black/5 pb-1.5"
                >
                  <span className="text-gray-700">{METHOD_LABELS[m]}</span>
                  <span className="tnum font-semibold text-ink">
                    {formatRupiah(recap.byMethod[m])}
                  </span>
                </li>
              ))}
              <li className="flex items-center justify-between pt-1.5 text-base font-bold">
                <span>Total</span>
                <span className="tnum text-olive">
                  {formatRupiah(recap.omset)}
                </span>
              </li>
            </ul>
          </div>}

          {showProfit && <div className="card p-4">
            <h2 className="mb-3 text-sm font-bold uppercase tracking-wide text-olive">
              Ringkasan
            </h2>
            <dl className="space-y-2 text-sm">
              <div className="flex items-center justify-between">
                <dt className="text-gray-700">Omset</dt>
                <dd className="tnum font-semibold text-ink">
                  {formatRupiah(recap.omset)}
                </dd>
              </div>
              <div className="flex items-center justify-between">
                <dt className="text-gray-700">Cost</dt>
                <dd className="tnum font-semibold text-danger">
                  −{formatRupiah(recap.cost)}
                </dd>
              </div>
              <div className="flex items-center justify-between border-t border-black/10 pt-2 text-base font-bold">
                <dt>Net Income</dt>
                <dd
                  className={[
                    "tnum",
                    recap.net < 0 ? "text-danger" : "text-olive",
                  ].join(" ")}
                >
                  {formatRupiah(recap.net)}
                </dd>
              </div>
            </dl>
          </div>}

          <div className="card p-4 text-xs text-gray-600">
            <p className="mb-1.5 font-semibold text-olive">Kolom Buku Besar</p>
            <ul className="space-y-0.5">
              {showCost && <li><b>Cost</b> = harga modal/unit · snapshot variant</li>}
              <li><b>Price</b> = harga jual/unit</li>
              <li><b>Total</b> = Qty × Price (gross)</li>
              <li><b>YT</b> = akumulasi total per nota</li>
              {showProfit && <li><b>Margin</b> = Total − Disc − Cost×Qty</li>}
              <li><b>Ket</b> = "bonus" bila Price 0 (FE-only, tidak disimpan di DB)</li>
              <li><b>Toko</b> = prefix toko nota (MJ/ML); filter Toko untuk manager lintas-toko</li>
            </ul>
          </div>
        </aside>
      </div>

      {proofMsg && (
        <div role="alert" className="fixed bottom-4 left-1/2 z-50 -translate-x-1/2 rounded-2xl bg-danger px-4 py-2 text-sm text-white shadow-soft-lg" onClick={() => setProofMsg(null)}>
          {proofMsg}
        </div>
      )}

      {/* Photo proof viewer */}
      {receiptTx && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4"
          onClick={() => setReceiptTx(null)}
        >
          <div
            className="relative max-h-[92vh] w-full max-w-sm overflow-y-auto rounded-3xl bg-white p-5 shadow-soft-xl"
            onClick={(e) => e.stopPropagation()}
          >
            <button
              onClick={() => setReceiptTx(null)}
              className="absolute right-3 top-3 z-10 flex h-9 w-9 items-center justify-center rounded-full bg-beige text-ink"
              aria-label="Tutup"
            >
              <Icon name="close" size={18} />
            </button>
            <div className="mb-3 pr-10 text-sm font-bold text-olive">
              Nota {receiptTx.number}
              {receiptTx.status === "cancelled" || receiptTx.status === "refunded" ? (
                <span className="pill-danger ml-2 text-[10px]">
                  {receiptTx.status === "cancelled" ? "DIBATALKAN" : "REFUND"}
                </span>
              ) : receiptTx.status === "partial" ? (
                <span className="pill-warning ml-2 text-[10px]">BELUM LUNAS</span>
              ) : null}
            </div>
            <Receipt tx={receiptTx} />
          </div>
        </div>
      )}

      {photoView && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4"
          onClick={() => setPhotoView(null)}
        >
          <div
            className="relative max-h-full max-w-lg"
            onClick={(e) => e.stopPropagation()}
          >
            <button
              onClick={() => setPhotoView(null)}
              className="absolute -right-3 -top-3 z-10 flex h-9 w-9 items-center justify-center rounded-full bg-white text-ink shadow-soft-lg"
              aria-label="Tutup"
            >
              <Icon name="close" size={18} />
            </button>
            <img
              src={photoView}
              alt="Bukti Pembayaran"
              className="max-h-[80vh] rounded-2xl shadow-soft-xl"
            />
          </div>
        </div>
      )}

      {/* Cancel / Refund confirmation */}
      {confirm && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4">
          <div className="w-full max-w-[360px] rounded-3xl bg-white p-5 text-center shadow-soft-xl">
            <span className="mx-auto mb-3 flex h-12 w-12 items-center justify-center rounded-full bg-danger/15 text-danger">
              <Icon name="alert" size={24} />
            </span>
            <h3 className="mb-1 text-lg font-bold text-ink">
              {confirm.action === "cancelled"
                ? "Batalkan Transaksi?"
                : "Refund Transaksi?"}
            </h3>
            <p className="mb-1 text-sm text-gray-600">
              {confirm.tx.number} · {formatRupiah(confirm.tx.total)}
            </p>
            <p className="mb-4 text-xs text-gray-500">
              Stok akan dikembalikan dan statistik pelanggan diperbarui.
            </p>
            <div className="flex gap-2">
              <button onClick={() => setConfirm(null)} className="btn-ghost flex-1">
                Tidak
              </button>
              <button
                onClick={doConfirm}
                className={
                  confirm.action === "cancelled"
                    ? "btn-danger flex-1"
                    : "btn-violet flex-1"
                }
              >
                Ya, {confirm.action === "cancelled" ? "Batalkan" : "Refund"}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* E6: Pelunasan Pre-order */}
      {settle && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4">
          <div className="w-full max-w-[360px] rounded-3xl bg-white p-5 shadow-soft-xl">
            <h3 className="mb-1 text-lg font-bold text-ink">Lunasi Pre-order</h3>
            <p className="mb-3 text-sm text-gray-600">
              {settle.number} · total {formatRupiah(settle.total)} · DP {formatRupiah(settle.dpAmount ?? settle.amountPaid)}
            </p>
            <div className="mb-3 rounded-2xl bg-beige/60 px-3 py-2.5 text-sm">
              <div className="flex justify-between">
                <span className="text-gray-600">Sisa kurang bayar</span>
                <b className="tnum text-ink">{formatRupiah(Math.max(0, (settle.total ?? 0) - (settle.amountPaid ?? 0)))}</b>
              </div>
            </div>
            <label className="mb-1 block text-sm text-olive">Metode pelunasan</label>
            <div className="seg mb-4">
              {(["cash", "transfer", "qris"] as PaymentMethod[]).map((m) => (
                <button
                  key={m}
                  onClick={() => setSettleMethod(m)}
                  className={`seg-item flex-1 ${settleMethod === m ? "seg-item-active" : ""}`}
                >
                  {METHOD_LABELS[m]}
                </button>
              ))}
            </div>
            <p className="mb-3 text-xs text-gray-500">
              Stok sudah dicadangkan saat DP — pelunasan tidak mengubah stok.
            </p>
            <div className="flex gap-2">
              <button onClick={() => setSettle(null)} disabled={settleBusy} className="btn-ghost flex-1 disabled:opacity-40">Batal</button>
              <button onClick={doSettle} disabled={settleBusy} className="btn-primary flex-1 disabled:opacity-40">
                {settleBusy ? "Menyimpan…" : "Konfirmasi Lunas"}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
