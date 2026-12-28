"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import {
  formatRupiah,
  type PaymentMethod,
  type Transaction,
  type TransactionItem,
} from "@/lib/dummy";
import { useCart, addTransaction, nextTxNumber } from "@/store/cart";
import { useSettings } from "@/store/settings";
import { useData } from "@/store/data";
import { useAuth } from "@/store/auth";
import { canSeeCost, canSeeProfit } from "@/lib/roles";
import GuardedAmount from "@/components/GuardedAmount";
import { printHtmlViaIframe } from "@/lib/print";
import { buildThermalReceiptHtml } from "@/lib/thermal-receipt";
import { buildEscposReceipt, bytesToBase64 } from "@/lib/escpos-receipt";
import { rawbtIntentUrl, shouldUseRawbt } from "@/lib/rawbt";
import { helperIntentUrl } from "@/lib/print-helper";
import { resolveReceiptStore } from "@/lib/store-info";
import Receipt from "@/components/Receipt";
import { inclusiveTax } from "@/lib/tax";
import { formatDateId, rentalDraftDeposit, renterPhone, toRentalSpec, validateRentalDraft } from "@/lib/rental";
import { Icon } from "@/components/icons";
import PhotoCapture from "@/components/PhotoCapture";
import { enqueueProof, sendProof } from "@/lib/proof-queue";
import { getPowerSyncDb } from "@/lib/powersync/client";
import { isSupabaseReady } from "@/lib/supabase";

const methodMeta: Record<PaymentMethod, { label: string; icon: "qris" | "cash" | "transfer" | "shopee" }> = {
  qris: { label: "QRIS (EDC)", icon: "qris" }, // 2026-11-20: bayar di mesin EDC, tanpa QR Midtrans
  cash: { label: "Tunai", icon: "cash" },
  transfer: { label: "Transfer", icon: "transfer" },
  shopee: { label: "Shopee", icon: "transfer" },
};

export default function CheckoutModal({ onClose }: { onClose: () => void }) {
  const { lines, discount, setDiscount, setUnitPrice, customerName, clear, rental } = useCart();
  // E18: mode sewa — keranjang berisi baris-baris sewa dari /sewa (satu nota, N barang); bayar lewat modal yang sama (tanpa diskon/nego/PO)
  const router = useRouter();
  const isRental = !!rental;
  const s = useSettings();
  const auth = useAuth();
  const cashierName = auth.staff?.name ?? s.cashierName;
  const { products, recordCustomItem } = useData();
  const activeStoreId = useData((s) => s.activeStoreId);
  const stores = useData((s) => s.stores);
  const storePrefix =
    stores.find((t) => t.id === activeStoreId)?.prefix ?? "TRX-";

  const [method, setMethod] = useState<PaymentMethod>("cash");
  const [paid, setPaid] = useState<Transaction | null>(null);
  // cegah transaksi dobel: tombol Konfirmasi terkunci selama penyimpanan berjalan
  const [busy, setBusy] = useState(false);
  const busyRef = useRef(false);
  const autoPrinted = useRef(false);
  const [txNumber] = useState(() => nextTxNumber(storePrefix));
  const [customPrompt, setCustomPrompt] = useState<TransactionItem[]>([]);
  // E6: Pre-order DP
  const [po, setPo] = useState(false);
  const [dueDate, setDueDate] = useState(() => {
    const d = new Date();
    d.setDate(d.getDate() + 7);
    return d.toISOString().slice(0, 10);
  });
  const [dpStr, setDpStr] = useState("");

  const rawSubtotal = useMemo(
    () => lines.reduce((sum, l) => sum + l.unitPrice * l.quantity, 0),
    [lines]
  );
  const lineDiscounts = useMemo(
    () => lines.reduce((sum, l) => sum + l.discount, 0),
    [lines]
  );
 const disc = discount + lineDiscounts;
 const net = Math.max(0, rawSubtotal - disc);
 // Diskon maximum = pendapatan (setelah diskon per baris) dikurangi total modal.
 // Baris bonus (unitPrice === 0) dikecualikan dari total modal.
 const showCost = canSeeCost(auth.staff?.role);
 const discMax = Math.max(
 0,
 lines.reduce((a, l) => a + l.unitPrice * l.quantity - l.discount, 0) -
 lines.reduce((a, l) => a + (l.unitPrice === 0 ? 0 : l.costPrice * l.quantity), 0)
 );
  // E4: model INCLUSIVE — harga sudah termasuk pajak. grand = net (TANPA ditambah).
  // taxAmt = PPn TERSIRAT yang disimpan di kolom transactions.tax (bukan penambah).
  const { grand, impliedTax: taxAmt } = inclusiveTax(net, s.taxRate);

  const [cashPaid, setCashPaid] = useState(String(grand));
  useEffect(() => setCashPaid(String(grand)), [grand]);

  const [error, setError] = useState<string | null>(null);
  const [photo, setPhoto] = useState<string | null>(null);
  const [camOpen, setCamOpen] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);
  // 2026-11-20: foto diunggah sesudah transaksi tersimpan (lib/proof-queue) — diputuskan sekali per simpan
  const photoLaterRef = useRef(false);
  const [proofState, setProofState] = useState<"idle" | "uploading" | "done" | "failed">("idle");
  const [negoOpen, setNegoOpen] = useState(false);

  function handlePhoto(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    if (!file) return;
    // Kompres ke max 1024px JPEG 0.7 — foto HP mentah (3-5MB base64) adalah
    // penyebab utama QuotaExceededError di localStorage 'kebaya-oma-data'.
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => {
      try {
        const MAX = 1024;
        const scale = Math.min(1, MAX / Math.max(img.width, img.height));
        const w = Math.max(1, Math.round(img.width * scale));
        const h = Math.max(1, Math.round(img.height * scale));
        const canvas = document.createElement("canvas");
        canvas.width = w;
        canvas.height = h;
        canvas.getContext("2d")?.drawImage(img, 0, 0, w, h);
        setPhoto(canvas.toDataURL("image/jpeg", 0.7));
      } catch {
        // Fallback: baca mentah bila canvas gagal
        const reader = new FileReader();
        reader.onload = () => setPhoto(reader.result as string);
        reader.readAsDataURL(file);
      } finally {
        URL.revokeObjectURL(url);
      }
    };
    img.onerror = () => {
      URL.revokeObjectURL(url);
      const reader = new FileReader();
      reader.onload = () => setPhoto(reader.result as string);
      reader.readAsDataURL(file);
    };
    img.src = url;
  }

  function buildTx(
    status: Transaction["status"],
    paymentStatus: Transaction["paymentStatus"],
    amountPaid: number
  ): Transaction {
    const now = new Date().toISOString();
    return {
      id: "t" + Date.now(),
      number: txNumber,
      cashier: cashierName,
      customerName: customerName ?? undefined,
      status,
      paymentMethod: method,
      paymentStatus,
      subtotal: rawSubtotal,
      tax: taxAmt,
      discount: disc,
      total: grand,
      amountPaid,
      change: Math.max(0, amountPaid - grand),
      createdAt: now,
      photoProof: photoLaterRef.current ? undefined : photo ?? undefined,
      ...(rental ? { kind: "rental" as const, dueDate: rental.dueDate, rental: toRentalSpec(rental) } : {}),
      items: lines.map((l) => ({
        productId: l.productId,
        variantId: l.variantId,
        name: l.name,
        sku: l.sku,
        size: l.size,
        color: l.color,
        quantity: l.quantity,
        unitPrice: l.unitPrice,
        costPrice: l.costPrice,
        discount: l.discount,
        total: l.unitPrice * l.quantity - l.discount,
        vendorId: l.vendorId ?? null,
      })),
    };
  }

  async function uploadProof(txId: string, data: string) {
    setProofState("uploading");
    const ok = await sendProof({ txId, photo: data }, (id, ph) => useData.getState().attachPhotoProof(id, ph));
    setProofState(ok ? "done" : "failed");
  }

  async function saveTx(tx: Transaction): Promise<Transaction | null> {
    // 2026-11-20 Mode Latihan: simulasi di perangkat — TIDAK ada tulisan ke DB (transaksi, stok, nomor nota,
    // pelanggan, foto). Nota tetap bisa dicetak, bertanda LATIHAN tanpa QR verifikasi.
    if (useSettings.getState().trainingMode) {
      const d = new Date();
      const hh = (n: number) => String(n).padStart(2, "0");
      const sim: Transaction = {
        ...tx,
        id: `latihan-${d.getTime()}`,
        number: `LATIHAN-${hh(d.getHours())}${hh(d.getMinutes())}${hh(d.getSeconds())}`,
        storeId: useData.getState().activeStoreId ?? undefined,
        createdAt: d.toISOString(),
        photoProof: undefined,
        training: true,
      };
      clear();
      return sim;
    }
    const saved = await addTransaction(tx);
    if (saved) {
      // 2026-11-20: keranjang dikosongkan SAAT tersimpan (bukan saat "Selesai") — keranjang kini tersimpan
      // di perangkat; bila PWA termuat ulang (mis. saat RawBT mencetak) item yang sudah dibayar tidak boleh muncul lagi.
      clear();
      if (photoLaterRef.current && photo) {
        enqueueProof(saved.id, photo); // tetap terkirim walau PWA dimatikan sebelum unggahan selesai
        void uploadProof(saved.id, photo);
      }
    }
    if (!saved) {
      // saveTransaction gagal (misal toko operasional belum dipilih) — tampilkan,
      // jangan stuck diam. Transaksi offline tetap antre via saveTransaction.
      setError(useData.getState().error ?? "Gagal menyimpan transaksi.");
    }
    return saved;
  }

  async function finish() {
    if (busyRef.current) return; // ketukan kedua saat menyimpan diabaikan (penyebab transaksi dobel)
    busyRef.current = true;
    setBusy(true);
    try {
      await finishInner();
    } finally {
      busyRef.current = false;
      setBusy(false);
    }
  }

  async function finishInner() {
    setError(null);
    // online & tanpa PowerSync → simpan transaksi tanpa foto, foto menyusul; offline → foto ikut antrean transaksi
    photoLaterRef.current =
      !!photo && isSupabaseReady && typeof navigator !== "undefined" && navigator.onLine && !getPowerSyncDb();

    // E18: sewa wajib online (baris rentals disisipkan di tengah penyimpanan; tidak ada antrean offline)
    if (isRental && typeof navigator !== "undefined" && !navigator.onLine) {
      setError("Sewa butuh koneksi internet. Sambungkan dulu lalu coba lagi.");
      return;
    }

    const lacking = lines.filter((l) => {
      const p = products.find((p) => p.id === l.productId);
      return p ? l.quantity > p.stock : false;
    });
    if (lacking.length > 0) {
      setError(
        `Stok tidak cukup: ${lacking
          .map((l) => {
            const s = products.find((p) => p.id === l.productId)?.stock ?? 0;
            return `${l.name} (minta ${l.quantity}, sisa ${s})`;
          })
          .join("; ")}. Kurangi qty di keranjang dulu.`
      );
      return;
    }
    // E18 multi-barang: stok per PRODUK — qty beberapa varian produk yang sama dijumlah (cek per baris di atas tak cukup)
    if (rental) {
      const problem = validateRentalDraft(
        rental,
        (id) => products.find((p) => p.id === id)?.stock,
        (id) => products.find((p) => p.id === id)?.name
      );
      if (problem) {
        setError(problem);
        return;
      }
    }

    // 2026-11-20: foto bukti opsional untuk semua metode (permintaan toko)

    // ===== E6 PRE-ORDER (DP) : status partial → trigger pending->partial reserve stok =====
    if (po) {
      const dp = Number(dpStr) || 0;
      if (dp <= 0 || dp >= grand) {
        setError("DP harus > 0 dan kurang dari total. Sisa bayar dicatat saat pelunasan.");
        return;
      }
      if (!dueDate) {
        setError("Isi tanggal jatuh tempo pelunasan.");
        return;
      }
      const tx: Transaction = {
        ...buildTx("partial", "paid", dp),
        kind: "preorder",
        dueDate,
        dpAmount: dp,
        dpMethod: method,
        change: 0,
      };
      const saved = await saveTx(tx);
      if (saved) {
        setCustomPrompt(saved.items.filter((i) => i.productId === "custom"));
        setPaid(saved);
      }
      return;
    }

    if (method === "cash") {
      const amt = Number(cashPaid) || 0;
      if (amt < grand) {
        setError("Uang diterima kurang dari total bayar.");
        return;
      }
      const tx = buildTx("paid", "paid", amt);
      const saved = await saveTx(tx);
      if (saved) {
        setCustomPrompt(saved.items.filter((i) => i.productId === "custom"));
        setPaid(saved);
      }
      return;
    }

    // Transfer & QRIS (EDC): kasir mengonfirmasi setelah pembayaran masuk → langsung lunas
    const tx = buildTx("paid", "paid", grand);
    const saved = await saveTx(tx);
    if (saved) {
      setCustomPrompt(saved.items.filter((i) => i.productId === "custom"));
      setPaid(saved);
    }
  }

  // E-print (2026-09-18, revisi 2): struk thermal via hidden iframe — bukan window.print()
  // (yang mencetak A4 nonstop di printer portable Rongta). QR dari preview di-
  // RASTERISASI ke PNG: sebagian driver thermal mencetak SVG vektor sebagai
  // karakter acak (temuan uji fisik user) — bitmap aman di semua driver.
  async function printThermal() {
    if (!paid) return;
    // 2026-11-20: tablet Android → nota ESC/POS langsung ke RawBT (printer default RawBT = RPP02N),
    // tanpa dialog cetak Android. PC/desktop tetap lewat dialog cetak (HTML) di bawah.
    if (typeof navigator !== "undefined" && shouldUseRawbt(navigator.userAgent, navigator.maxTouchPoints ?? 0)) {
      const st = useData.getState();
      const bytes = buildEscposReceipt(
        paid,
        resolveReceiptStore(s, st.stores, paid.storeId ?? st.activeStoreId),
        { width: s.receiptWidth, renterPhone: renterPhone(paid, st.customers), verifyUrl: `${window.location.origin}/verify/${paid.id}` }
      );
      // 2026-11-21: app pembantu → langsung ke printer NOTA yang dipilih di app (tanpa RawBT)
      window.location.href = s.printHelper ? helperIntentUrl("nota", bytesToBase64(bytes)) : rawbtIntentUrl(bytesToBase64(bytes));
      return;
    }
    let qrPng = "";
    const svgEl = document.querySelector("#print-area svg") as SVGSVGElement | null;
    if (svgEl) {
      try {
        const xml = new XMLSerializer().serializeToString(svgEl);
        const svgUrl = "data:image/svg+xml;charset=utf-8," + encodeURIComponent(xml);
        const img = new Image();
        await new Promise<void>((res) => {
          img.onload = () => res();
          img.onerror = () => res();
          img.src = svgUrl;
        });
        const size = 340; // ~34mm @ 254dpi — QR tajam di thermal
        const c = document.createElement("canvas");
        c.width = size;
        c.height = size;
        const ctx = c.getContext("2d");
        if (ctx && img.width) {
          ctx.fillStyle = "#fff";
          ctx.fillRect(0, 0, size, size);
          ctx.drawImage(img, 0, 0, size, size);
          qrPng = c.toDataURL("image/png");
        }
      } catch {
        qrPng = ""; // fallback aman: struk tanpa QR
      }
    }
    const st = useData.getState();
    const html = buildThermalReceiptHtml(
      paid,
      resolveReceiptStore(s, st.stores, paid.storeId ?? st.activeStoreId),
      qrPng || undefined,
      { renterPhone: renterPhone(paid, st.customers) }
    );
    printHtmlViaIframe(html);
  }

  // 2026-11-20: nota langsung dicetak sekali setelah transaksi tersimpan (tombol Print Nota tetap ada untuk cetak ulang)
  useEffect(() => {
    if (!paid || autoPrinted.current) return;
    autoPrinted.current = true;
    const t = setTimeout(() => void printThermal(), 300); // tunggu struk (QR verifikasi) ter-render
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [paid]);

  if (paid) {
    return (
      <div className="fixed inset-0 z-50 flex items-end justify-center bg-black/60 p-0 sm:items-center sm:p-4">
        {/* E23a: panel muat viewport, tombol pinned, struk yang scroll */}
        <div className="flex max-h-full w-full max-w-[380px] flex-col overflow-hidden rounded-t-4xl bg-white shadow-soft-xl sm:rounded-3xl">
          <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain p-5">
            <div className="mb-3 flex flex-col items-center text-center">
              <span className="flex h-14 w-14 items-center justify-center rounded-full bg-success text-white shadow-glow">
                <Icon name="check" size={30} />
              </span>
              <div className="mt-2 text-lg font-extrabold text-ink">Transaksi Berhasil</div>
              {paid.training ? (
                <div className="text-xs font-bold text-orange-600">MODE LATIHAN · tidak disimpan · nota bertanda LATIHAN</div>
              ) : (
                <div className="text-xs font-semibold text-success">Tersimpan ✓ · nota dikirim ke printer</div>
              )}
              <div className="text-sm text-gray-600 tnum">{formatRupiah(paid.total)}</div>
              {proofState === "uploading" && <div className="mt-1 text-xs text-gray-500">Foto bukti sedang dikirim…</div>}
              {proofState === "done" && <div className="mt-1 text-xs text-success">Foto bukti terkirim ✓</div>}
              {proofState === "failed" && (
                <div className="mt-1 text-xs text-red-600">
                  Foto bukti belum terkirim — dikirim ulang otomatis saat app dibuka lagi.
                  {photo && (
                    <button onClick={() => void uploadProof(paid.id, photo)} className="ml-1 font-semibold underline">
                      Coba lagi
                    </button>
                  )}
                </div>
              )}
            </div>
            <Receipt tx={paid} />

            {customPrompt.length > 0 && (
              <div className="mt-4 rounded-2xl bg-apricot/10 p-3">
                <div className="mb-2 flex items-center gap-2 text-sm font-bold text-olive">
                  <Icon name="alert" size={16} /> Simpan item custom ke catalog?
                </div>
                <p className="mb-3 text-xs text-gray-600">
                  Item berikut tidak ada di catalog. Transaksi sudah tersimpan. Mau simpan untuk pakai lagi?
                </p>
                <div className="space-y-2">
                  {customPrompt.map((item, idx) => (
                    <div key={idx} className="flex items-center justify-between rounded-2xl bg-white p-2.5 shadow-soft">
                      <div className="min-w-0 flex-1">
                        <div className="truncate text-sm font-semibold text-ink">{item.name}</div>
                        <div className="text-xs text-gray-600 tnum">{formatRupiah(item.unitPrice)} · qty {item.quantity}</div>
                      </div>
                      <div className="flex shrink-0 gap-1.5">
                        <button
                          onClick={async () => {
                            await recordCustomItem(item);
                            setCustomPrompt((prev) => prev.filter((_, i) => i !== idx));
                          }}
                          className="btn-violet px-3 py-1.5 text-xs"
                        >
                          Simpan
                        </button>
                        <button
                          onClick={() => setCustomPrompt((prev) => prev.filter((_, i) => i !== idx))}
                          className="btn-ghost px-3 py-1.5 text-xs"
                        >
                          Lewati
                        </button>
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            )}
          </div>

          <div className="shrink-0 border-t border-black/5 p-5">
            <div className="flex gap-2">
              <button onClick={printThermal} className="btn-violet flex-1">
                <Icon name="printer" size={16} /> Print Nota
              </button>
              <button
                onClick={() => {
                  clear();
                  onClose();
                  if (paid.kind === "rental") router.push("/sewa");
                }}
                className="btn-ghost flex-1"
              >
                Selesai
              </button>
            </div>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="fixed inset-0 z-50 flex items-end justify-center bg-black/60 p-0 sm:items-center sm:p-4">
      {/* E23a: panel maksimum setinggi viewport (ikut dvh saat keyboard virtual muncul);
          header & tombol aksi pinned, konten tengah yang scroll */}
      <div className="flex max-h-full w-full max-w-[440px] flex-col overflow-hidden rounded-t-4xl bg-white shadow-soft-xl sm:rounded-3xl">
        <div className="flex shrink-0 items-center justify-between bg-beige px-5 py-4">
          <div>
            <div className="text-xs font-medium text-olive">Total Bayar</div>
            <div className="text-2xl font-extrabold text-ink tnum">{formatRupiah(grand)}</div>
          </div>
          <button
            onClick={onClose}
            className="flex h-9 w-9 items-center justify-center rounded-full bg-black/5 text-ink"
            aria-label="Tutup"
          >
            <Icon name="close" size={18} />
          </button>
        </div>

        <div className="card-pad min-h-0 flex-1 overflow-y-auto overscroll-contain">
          {customerName && (
            <div className="mb-3 flex items-center gap-2 rounded-2xl bg-beige/60 px-3 py-2 text-sm text-olive">
              <Icon name="customers" size={16} /> Pelanggan: {customerName}
            </div>
          )}

          {rental && (
            <div className="mb-3 rounded-2xl bg-violet/5 p-3 text-sm text-ink ring-1 ring-violet/15">
              <div className="mb-1 flex items-center gap-2 font-semibold text-violet">
                <Icon name="rental" size={16} /> Sewa {rental.days} hari
              </div>
              <div className="text-xs text-gray-700">
                Mulai {formatDateId(rental.startDate)} · harus kembali <b>{formatDateId(rental.dueDate)}</b>
                {rental.customerPhone ? <> · HP {rental.customerPhone}</> : null}
              </div>
              {rentalDraftDeposit(rental) > 0 && (
                <div className="mt-1.5 rounded-xl bg-warning/10 px-2.5 py-1.5 text-xs text-warning">
                  Deposit {formatRupiah(rentalDraftDeposit(rental))} diterima kasir <b>terpisah</b> (tidak termasuk total bayar) — dicatat di data sewa.
                </div>
              )}
            </div>
          )}

          {/* Breakdown */}
          <div className="mb-3 space-y-1 rounded-2xl bg-beige/60 p-3 text-sm">
            <div className="flex justify-between text-gray-600">
              <span>Subtotal</span>
              <span className="tnum">{formatRupiah(rawSubtotal)}</span>
            </div>
            {disc > 0 && (
              <div className="flex justify-between text-gray-600">
                <span>Diskon</span>
                <span className="tnum">-{formatRupiah(disc)}</span>
              </div>
            )}
            {taxAmt > 0 && (
              <div className="flex justify-between text-gray-500 text-xs">
                <span>Sudah termasuk pajak {s.taxRate}%</span>
                <span className="tnum">({formatRupiah(taxAmt)})</span>
              </div>
            )}
            <div className="flex justify-between border-t border-black/10 pt-1 font-semibold text-ink">
              <span>Total</span>
              <span className="tnum">{formatRupiah(grand)}</span>
            </div>
          </div>

 {!isRental && (
<>
<div className="mb-1 flex items-center gap-2">
 <label className="text-sm font-medium text-gray-600">Diskon Tambahan</label>
 <div className="relative ml-auto w-36">
 <span className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-sm text-gray-600">
 Rp
 </span>
 {showCost ? (
 <input
 type="number"
 min={0}
 max={discMax}
 value={discount}
 onChange={(e) => setDiscount(Number(e.target.value) || 0)}
 className="input pl-9 text-right tnum"
 />
 ) : (
 <GuardedAmount
 value={discount}
 isAllowed={(v) => v <= discMax}
 onCommit={setDiscount}
 message="Diskon terlalu besar, belum dipakai."
 className="input pl-9 text-right tnum"
 />
 )}
 </div>
 </div>
 {showCost && disc > 0 && discount >= discMax && (
 <p className="mb-3 flex items-center gap-1.5 text-xs text-danger">
 <Icon name="alert" size={12} /> Diskon dibatasi — tidak boleh membuat pendapatan di bawah total modal.
 </p>
 )}

          </>
)}

          {!isRental && (
<>
{/* Price negotiation */}
          <button
            onClick={() => setNegoOpen((v) => !v)}
            className="mb-3 flex w-full items-center gap-2 rounded-2xl bg-violet/5 px-3 py-2.5 text-sm font-semibold text-violet transition hover:bg-violet/10"
          >
            <Icon name="tag" size={16} /> Nego Harga per Item
            <Icon name={negoOpen ? "minus" : "plus"} size={14} className="ml-auto" />
          </button>
          {negoOpen && (
            <div className="mb-3 space-y-2">
 {lines.map((l) => {
 const isBonus = l.unitPrice === 0;
 // Konvensi UMKM: % untung = untung ÷ modal (sama dengan ProductForm).
 const hasCost = l.costPrice > 0;
 const margin = hasCost ? Math.round(((l.unitPrice - l.costPrice) / l.costPrice) * 100) : null;
 const atCost = !isBonus && hasCost && l.unitPrice <= l.costPrice;
                return (
                  <div key={l.key} className="rounded-2xl bg-beige/60 p-2.5">
                    <div className="mb-1.5 flex items-center justify-between gap-2">
                      <span className="truncate text-sm font-semibold text-ink">{l.name} <span className="text-xs text-gray-600">· {l.seriesName}</span></span>
                    </div>
                    <div className="flex items-center gap-2">
                      <div className="relative flex-1">
                        <span className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-sm text-gray-600">Rp</span>
                        {showCost ? (
                        <input
                          type="number"
                          min={l.costPrice}
                          value={l.unitPrice}
                          onChange={(e) => {
                            const val = Number(e.target.value) || 0;
                            if (val === 0) {
                              // Bonus Rp0 disengaja — jangan clamp ke modal
                              setUnitPrice(l.key, 0);
                            } else if (l.costPrice > 0 && val < l.costPrice) {
                              setUnitPrice(l.key, l.costPrice);
                            } else {
                              setUnitPrice(l.key, val);
                            }
                          }}
                          className="input pl-9 text-right text-sm font-semibold tnum"
                        />
                        ) : (
                          <GuardedAmount
                            value={l.unitPrice}
                            isAllowed={(v) => v === 0 || l.costPrice <= 0 || v >= l.costPrice}
                            onCommit={(v) => setUnitPrice(l.key, v)}
                            message="Harga terlalu rendah, belum dipakai."
                            className="input pl-9 text-right text-sm font-semibold tnum"
                          />
                        )}
                      </div>
  {isBonus || (atCost && showCost) || canSeeProfit(auth.staff?.role) ? (
    <span className={`text-xs font-bold ${isBonus ? "text-violet" : atCost ? "text-danger" : margin === null ? "text-gray-500" : margin < 20 ? "text-warning" : "text-success"}`}>
    {isBonus ? "🎁 Bonus" : atCost ? "⚠ Modal pas-pasan" : margin === null ? "Tanpa modal" : `Untung ${margin}% dr modal`}
    </span>
  ) : null}
                    </div>
                    {atCost && l.costPrice > 0 && canSeeProfit(auth.staff?.role) && (
                      <div className="mt-1.5 flex items-center gap-1.5 text-xs text-danger">
                        <Icon name="alert" size={12} /> Harga tidak boleh di bawah modal
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          )}

          </>
)}

          {/* Method segmented control */}
          <div className="seg mb-4 w-full">
            {(["qris", "cash", "transfer"] as PaymentMethod[]).map((m) => (
              <button
                key={m}
                onClick={() => setMethod(m)}
                className={`seg-item flex flex-1 items-center justify-center gap-1.5 ${
                  method === m ? "seg-item-active" : ""
                }`}
              >
                <Icon name={methodMeta[m].icon} size={16} />
                {methodMeta[m].label}
              </button>
            ))}
          </div>

          {method === "qris" && (
            <p className="rounded-2xl bg-beige/60 p-4 text-sm text-gray-600">
              Pelanggan bayar QRIS di <b>mesin EDC</b>. Konfirmasi setelah pembayaran berhasil di EDC — foto struk EDC boleh dilampirkan di bawah (opsional).
            </p>
          )}

          {method === "cash" && (
            <div className="space-y-2 rounded-2xl bg-beige/60 p-4">
              <label className="block text-sm font-medium text-gray-600">Uang Diterima</label>
              <input
                type="number"
                value={cashPaid}
                onChange={(e) => setCashPaid(e.target.value)}
                className="input text-right text-lg font-semibold tnum"
              />
              <div className="flex items-center justify-between text-sm">
                <span className="text-gray-600">Kembali</span>
                <span className="font-bold text-success tnum">
                  {formatRupiah(Math.max(0, (Number(cashPaid) || 0) - grand))}
                </span>
              </div>
            </div>
          )}

          {method === "transfer" && (
            <p className="rounded-2xl bg-beige/60 p-4 text-sm text-gray-600">
              Konfirmasi setelah transfer masuk. Sistem akan mencatat sebagai lunas.
            </p>
          )}

          {!isRental && (
<>
{/* E6 Pre-order */}
          <button
            onClick={() => setPo((v) => !v)}
            className={`mb-3 flex w-full items-center gap-2 rounded-2xl px-3 py-2.5 text-sm font-semibold transition ${
              po ? "bg-apricot/20 text-ink ring-1 ring-apricot" : "bg-beige/60 text-gray-600 hover:bg-beige"
            }`}
          >
            <Icon name="shifts" size={16} /> Pre-order (bayar DP dulu)
            <span className={`ml-auto inline-flex h-5 w-9 items-center rounded-full p-0.5 transition ${po ? "justify-end bg-apricot" : "justify-start bg-black/15"}`}>
              <span className="block h-4 w-4 rounded-full bg-white shadow" />
            </span>
          </button>
          {po && (
            <div className="mb-3 space-y-2 rounded-2xl bg-apricot/10 p-3">
              <div className="flex items-center justify-between gap-2 text-sm">
                <label className="text-olive">Jatuh tempo pelunasan</label>
                <input type="date" value={dueDate} min={new Date().toISOString().slice(0, 10)} onChange={(e) => setDueDate(e.target.value)} className="input w-auto" />
              </div>
              <div className="flex items-center justify-between gap-2 text-sm">
                <label className="text-olive">Uang muka (DP)</label>
                <input type="number" min={0} value={dpStr} onChange={(e) => setDpStr(e.target.value)} className="input w-32 text-right tnum" placeholder={`${Math.round(grand / 2)}`} />
              </div>
              <p className="text-xs text-gray-600">
                Stok dicadangkan saat DP. Sisa <b className="tnum">{formatRupiah(Math.max(0, grand - (Number(dpStr) || 0)))}</b> dilunasi lewat tombol Lunas di /transactions. Metode DP ikut tercatat.
              </p>
            </div>
          )}

          </>
)}

          {error && (
            <div className="mt-3 flex items-center gap-2 rounded-2xl bg-danger/10 p-3 text-sm text-danger">
              <Icon name="alert" size={16} />
              {error}
            </div>
          )}

          {/* Photo proof */}
          <div className="mt-3 rounded-2xl bg-beige/60 p-3">
            <label className="mb-2 flex items-center gap-1.5 text-sm font-medium text-olive">
              <Icon name="camera" size={16} /> Foto Bukti Pembayaran
              <span className="text-xs font-normal text-gray-500">(opsional)</span>
            </label>
            {photo ? (
              <div className="relative">
                <img src={photo} alt="Bukti" className="max-h-40 w-full rounded-2xl object-cover" />
                <button
                  onClick={() => setPhoto(null)}
                  className="absolute right-2 top-2 flex h-8 w-8 items-center justify-center rounded-full bg-black/50 text-white"
                  aria-label="Hapus foto"
                >
                  <Icon name="close" size={16} />
                </button>
              </div>
            ) : (
              <button
                type="button"
                onClick={() => setCamOpen(true)}
                className="flex w-full cursor-pointer flex-col items-center gap-2 rounded-2xl border-2 border-dashed border-black/15 p-5 text-center text-sm text-gray-500 transition hover:border-apricot hover:text-apricot"
              >
                <Icon name="camera" size={28} className="text-olive" />
                <span>Ketuk untuk ambil foto</span>
              </button>
            )}
            {/* cadangan: app kamera / galeri HP (dipakai bila kamera di halaman gagal atau dipilih) */}
            <input ref={fileRef} type="file" accept="image/*" onChange={handlePhoto} className="hidden" />
            {camOpen && (
              <PhotoCapture
                onCapture={(d) => {
                  setPhoto(d);
                  setCamOpen(false);
                }}
                onClose={() => setCamOpen(false)}
                onFallback={() => {
                  setCamOpen(false);
                  fileRef.current?.click();
                }}
              />
            )}
          </div>
        </div>

        <div className="shrink-0 border-t border-black/5 bg-white px-5 pb-5 pt-3">
          <button onClick={finish} disabled={busy} className="btn-primary w-full py-3 text-base disabled:opacity-60">
            {busy ? "Menyimpan…" : "Konfirmasi"}
          </button>
        </div>
      </div>
    </div>
  );
}
