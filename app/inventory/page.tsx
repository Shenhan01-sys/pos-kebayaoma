"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { useData } from "@/store/data";
import { useAuth } from "@/store/auth";
import { canSeeCost } from "@/lib/roles";
import { useSettings } from "@/store/settings";
import { formatRupiah, toLocalDayKey } from "@/lib/dummy";
import { encodeVoBarcode } from "@/lib/barcode";
import { canSendTransfer, canCancelTransfer, groupBySku } from "@/lib/transfer";
import { maxTransferMsg } from "@/lib/errors";
import { compressImageToDataUrl } from "@/lib/photo";
import { Icon } from "@/components/icons";
import PrintBarcodeModal from "@/components/PrintBarcodeModal";

type Reason = "Rusak/Hilang" | "Penyesuaian" | "Stok Opname" | "Lainnya";

export default function InventoryPage() {
  const { products, movements, vendors, stores, transfers, adjustStock, addVendor, requestTransfer, sendTransfer, cancelTransfer, getTransferProof } = useData();
  const activeStoreId = useData((s) => s.activeStoreId);
  const auth = useAuth();
  const showCost = canSeeCost(auth.staff?.role);
  const s = useSettings();
  const cashierName = auth.staff?.name ?? s.cashierName;
  // E11+E12: kasir hanya boleh tab Transfer — Stok/Adjust/Riwayat/Gabungan tidak dirender sama sekali.
  const isStaff = auth.staff?.role === "kasir";
  const [stockOpen, setStockOpen] = useState<{ productId: string; productName: string; sku: string; current: number } | null>(null);
  const [mode, setMode] = useState<"in" | "out">("in");
  const [qty, setQty] = useState(1);
  const [reason, setReason] = useState<Reason>("Penyesuaian");
  const [note, setNote] = useState("");
  const [tab, setTab] = useState<"stock" | "log" | "transfer">("stock");
  const [busy, setBusy] = useState(false);
  const [applyError, setApplyError] = useState<string | null>(null);
  const [vendorId, setVendorId] = useState("");
  const [newVendor, setNewVendor] = useState("");
  const [unitCost, setUnitCost] = useState("");
  const [printPreset, setPrintPreset] = useState<{ productId: string; variantId: string; copies: number; content: string; vendorName: string } | null>(null);
  // E26: rentang tanggal riwayat pergerakan stok (ala /reports) — kosong = tanpa batas
  const [logFrom, setLogFrom] = useState("");
  const [logTo, setLogTo] = useState("");
  const logRows = useMemo(() => {
    return movements
      .filter((m) => {
        const day = toLocalDayKey(m.createdAt);
        if (logFrom && day < logFrom) return false;
        if (logTo && day > logTo) return false;
        return true;
      })
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt)); // terbaru di atas
  }, [movements, logFrom, logTo]);
  const busyRef = useRef(false);
  // Transfer (E1)
  const [trFrom, setTrFrom] = useState("");
  const [trTo, setTrTo] = useState("");
  const [trProduct, setTrProduct] = useState("");
  const [trQty, setTrQty] = useState(1);
  const [trNote, setTrNote] = useState("");
  const [trFormOpen, setTrFormOpen] = useState(false);
  const [trBusy, setTrBusy] = useState<string | null>(null);
  const [trError, setTrError] = useState<string | null>(null);
  // Kirim transfer WAJIB foto bukti: modal ambil foto dulu, baru RPC send_transfer_with_proof
  const [sendFor, setSendFor] = useState<{ id: string; label: string } | null>(null);
  const [sendPhoto, setSendPhoto] = useState<string | null>(null);
  const [sendErr, setSendErr] = useState<string | null>(null);
  const [proofView, setProofView] = useState<{ label: string; src: string | null; loading: boolean } | null>(null);
  // E11: katalog toko asal via RPC masked (nama+sku saja — stok toko sebelah tak pernah dikirim ke FE)
  const [trProducts, setTrProducts] = useState<{ id: string; name: string; sku: string }[]>([]);
  const transferStoreId = auth.staff?.storeId ?? null; // toko staff (locked)

  useEffect(() => {
    useData.getState().fetchProducts();
    useData.getState().fetchMovements();
    useData.getState().fetchVendors();
    useData.getState().fetchTransfers();
    useData.getState().fetchStores();
  }, []);

  const active = products.filter((p) => p.active);
  const low = active.filter((p) => p.stock <= 5);

  function openStock(productId: string, productName: string, sku: string, current: number) {
    setStockOpen({ productId, productName, sku, current });
    setMode("in");
    setQty(1);
    setReason("Penyesuaian");
    setNote("");
    setBusy(false);
    setApplyError(null);
    setVendorId("");
    setNewVendor("");
    setUnitCost("");
    busyRef.current = false;
  }
  async function apply() {
    if (!stockOpen || qty <= 0 || busyRef.current) return; // AC-E2a#2: guard ref — state busy belum ter-render saat dobel-klik < 1 frame
    if (mode === "out" && qty > stockOpen.current) {
      const ok = confirm(
        `Stok ${stockOpen.productName} hanya ${stockOpen.current}, mau kurangi ${qty}? Kelebihan akan diabaikan (stok jadi 0).`
      );
      if (!ok) return;
    }
    if (mode === "in" && !vendorId && !newVendor.trim() && unitCost.trim()) {
      setApplyError("Pilih / tulis vendor dulu untuk menyimpan harga modal.");
      return;
    }
    const delta = mode === "in" ? qty : -qty;
    const type = mode === "in" ? "restock" : "adjustment";
    setBusy(true);
    busyRef.current = true;
    setApplyError(null);
    try {
      // E2: vendor baru inline → auto-insert ke daftar vendor
      let finalVendorId: string | null = vendorId || null;
      let finalVendorName = vendors.find((v) => v.id === vendorId)?.name ?? "";
      if (mode === "in" && newVendor.trim()) {
        const v = await addVendor(newVendor.trim());
        if (!v) {
          setApplyError(useData.getState().error ?? "Gagal menambah vendor.");
          return;
        }
        finalVendorId = v.id;
        finalVendorName = v.name;
      }
      const finalUnitCost = mode === "in" && unitCost.trim() ? Number(unitCost) : null;

      const ok = await adjustStock(stockOpen.productId, delta, type, cashierName, reason, note, finalVendorId, finalUnitCost);
      if (!ok) {
        setApplyError(useData.getState().error ?? "Gagal menyimpan penyesuaian stok.");
        return;
      }
      const closedProduct = stockOpen;
      setStockOpen(null);
      // AC-E2c#1: restock dengan vendor → auto-trigger print stiker barcode (qty = jumlah restock)
      if (mode === "in" && finalVendorId) {
        const prod = useData.getState().products.find((p) => p.id === closedProduct.productId);
        const v0 = prod?.variants[0];
        if (v0) {
          setPrintPreset({
            productId: closedProduct.productId,
            variantId: v0.id,
            copies: qty,
            // konten VO: varian (jika tunggal) agar scan langsung presisi; multi-varian → ref produk
            content: encodeVoBarcode(prod && prod.variants.length === 1 ? v0.id : closedProduct.productId, finalVendorId),
            vendorName: finalVendorName || newVendor.trim(),
          });
        }
      }
    } finally {
      setBusy(false);
      busyRef.current = false;
    }
  }
  const newStock = stockOpen ? Math.max(0, stockOpen.current + (mode === "in" ? qty : -qty)) : 0;
  const vendorNameOf = (id?: string | null) => (id ? vendors.find((v) => v.id === id)?.name ?? "—" : null);

  // ===== E1: view Gabungan (manager, scope "Semua") — 1 baris per SKU, kolom per toko =====
  const isManagerAll = activeStoreId === null && auth.staff?.role === "manager";
  const storePrefix = (id: string) => stores.find((t) => t.id === id)?.prefix ?? "?";
  const combined = groupBySku(products, stores.map((s) => s.id));

  // ===== E1: Transfer (E11: mode staff = ajukan LINTAS toko ke tokonya sendiri) =====
  const pending = transfers.filter((t) => t.status === "pending");
  const historyTr = transfers.filter((t) => t.status !== "pending");
  function openTransferForm() {
    if (isStaff) {
      // staff: Ke = tokonya sendiri (terkunci), Dari = dipilih; produk via RPC masked
      setTrTo(transferStoreId ?? "");
      setTrFrom("");
    } else {
      setTrFrom(activeStoreId ?? stores[0]?.id ?? "");
      setTrTo(stores.find((t) => t.id !== (activeStoreId ?? stores[0]?.id))?.id ?? "");
    }
    setTrProduct("");
    setTrProducts([]);
    setTrQty(1);
    setTrNote("");
    setTrError(null);
    setTrFormOpen(true);
  }
  // E11: isi katalog toko asal lewat RPC TERSEMBUNYI-STOK (nama+sku saja) — privasi stok toko sebelah
  useEffect(() => {
    if (trFormOpen && trFrom) {
      useData.getState().transferProducts(trFrom).then(setTrProducts);
    } else {
      setTrProducts([]);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [trFormOpen, trFrom]);
  async function submitTransfer() {
    if (!trFrom || !trTo || trFrom === trTo || !trProduct || trQty <= 0) {
      setTrError("Lengkapi asal/tujuan (berbeda), produk, dan qty > 0.");
      return;
    }
    // produk harus ada di katalog toko asal (daftar masked dari server)
    if (!trProducts.some((x) => x.id === trProduct)) {
      setTrError("Produk harus berasal dari toko pengirim.");
      return;
    }
    // AC-E10#1: tolak langsung di form HANYA bila stok toko asal diketahui si pengguna
    // (staff lintas toko tidak tahu & tidak boleh tahu → server validasi saat Kirim).
    const p = products.find((x) => x.id === trProduct);
    if (p && trQty > p.stock) {
      setTrError(maxTransferMsg(p.stock));
      return;
    }
    setTrBusy("form");
    setTrError(null);
    const ok = await requestTransfer(trFrom, trTo, trProduct, trQty, cashierName, trNote);
    setTrBusy(null);
    if (ok) setTrFormOpen(false);
    else setTrError(useData.getState().error ?? "Gagal mengajukan transfer.");
  }
  function openSend(t: { id: string; productName?: string | null; qty: number }) {
    setSendFor({ id: t.id, label: `${t.productName ?? "Transfer"} × ${t.qty}` });
    setSendPhoto(null);
    setSendErr(null);
  }
  async function pickSendPhoto(file: File | undefined) {
    if (!file) return;
    setSendErr(null);
    try {
      setSendPhoto(await compressImageToDataUrl(file));
    } catch (e: any) {
      setSendErr(e?.message ?? "Gagal membaca foto.");
    }
  }
  async function doSend() {
    if (!sendFor || trBusy !== null) return;
    if (!sendPhoto) {
      setSendErr("Foto bukti pengiriman wajib dilampirkan.");
      return;
    }
    setTrBusy(sendFor.id);
    setSendErr(null);
    useData.setState({ error: null });
    const ok = await sendTransfer(sendFor.id, sendPhoto);
    setTrBusy(null);
    if (ok) {
      setSendFor(null);
      setSendPhoto(null);
    } else {
      setSendErr(useData.getState().error ?? "Gagal mengirim transfer.");
    }
  }
  async function viewProof(t: { id: string; productName?: string | null; qty: number }) {
    const label = `${t.productName ?? "Transfer"} × ${t.qty}`;
    setProofView({ label, src: null, loading: true });
    const src = await getTransferProof(t.id);
    setProofView({ label, src, loading: false });
  }
  async function doCancel(id: string) {
    setTrBusy(id);
    setTrError(null);
    const ok = await cancelTransfer(id);
    setTrBusy(null);
    if (!ok) setTrError(useData.getState().error ?? "Gagal membatalkan transfer.");
  }

  return (
    <div>
      <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
        <h1 className="text-2xl font-extrabold tracking-tight text-ink">Inventori & Stok</h1>
        <div className="seg">
          <button onClick={() => setTab("stock")} className={`seg-item ${tab === "stock" ? "seg-item-active" : ""}`}>Stok</button>
          {!isStaff && <button onClick={() => setTab("log")} className={`seg-item ${tab === "log" ? "seg-item-active" : ""}`}>Riwayat</button>}
          <button onClick={() => setTab("transfer")} className={`seg-item ${tab === "transfer" ? "seg-item-active" : ""}`}>
            Transfer{pending.length > 0 ? ` (${pending.length})` : ""}
          </button>
        </div>
      </div>

      {tab === "stock" && isManagerAll && (
        <>
          <div className="mb-3 flex items-center gap-2 rounded-2xl bg-violet/10 px-3 py-2.5 text-sm font-medium text-violet">
            <Icon name="box" size={16} /> Tampilan Gabungan semua toko — tombol per kolom toko menyesuaikan stok toko itu.
          </div>
          <div className="card overflow-auto">
            <table className="w-full text-sm">
              <thead className="bg-beige/70 text-left text-olive">
                <tr>
                  <th className="p-3 font-semibold">Produk</th>
                  <th className="p-3 font-semibold">SKU</th>
                  {stores.map((t) => (
                    <th key={t.id} className="p-3 text-right font-semibold">{t.prefix}</th>
                  ))}
                  <th className="p-3 text-right font-semibold">Total</th>
                </tr>
              </thead>
              <tbody>
                {combined.map((row) => (
                  <tr key={row.sku} className="border-t border-black/5 hover:bg-beige/40">
                    <td className="p-3 font-medium text-ink">{row.name}</td>
                    <td className="p-3 text-xs text-gray-600">{row.sku}</td>
                    {stores.map((t) => {
                      const pid = row.productIds[t.id];
                      return (
                        <td key={t.id} className="p-3 text-right">
                          <span className={`tnum ${!row.byStore[t.id] ? "text-gray-400" : row.byStore[t.id] <= 5 ? "text-warning font-bold" : ""}`}>
                            {row.byStore[t.id] ?? "—"}
                          </span>
                          {pid && (
                            <button
                              onClick={() => {
                                const prod = products.find((x) => x.id === pid);
                                if (prod) openStock(prod.id, prod.name, prod.sku, prod.stock);
                              }}
                              className="btn-primary ml-2 px-2 py-0.5 text-[10px]"
                              title={`Restock / Adjust stok ${t.prefix}`}
                            >
                              Adjust
                            </button>
                          )}
                        </td>
                      );
                    })}
                    <td className={`p-3 text-right font-extrabold tnum ${row.total === 0 ? "text-danger" : "text-ink"}`}>{row.total}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      )}

      {tab === "stock" && !isManagerAll && (
        <>
          <div className="mb-3 flex items-center gap-2 rounded-2xl bg-warning/10 px-3 py-2.5 text-sm font-medium text-warning">
            <Icon name="alert" size={16} /> {low.length} produk stok menipis (≤5)
          </div>
          {isStaff && (
            <div className="mb-3 flex items-center gap-2 rounded-2xl bg-violet/10 px-3 py-2.5 text-sm font-medium text-violet">
              <Icon name="box" size={16} /> Stok tokomu — lihat & ajukan lewat tab Transfer; penyesuaian stok (restock/adjust) wewenang manager.
            </div>
          )}
          <div className="card overflow-auto">
            <table className="w-full text-sm">
              <thead className="bg-beige/70 text-left text-olive">
                <tr>
                  <th className="p-3 font-semibold">Produk</th>
                  <th className="p-3 text-center font-semibold">Series</th>
                  <th className="p-3 text-right font-semibold">Stok</th>
                  {!isStaff && <th className="p-3 font-semibold">Aksi</th>}
                </tr>
              </thead>
              <tbody>
                {active.map((p) => (
                  <tr key={p.id} className="border-t border-black/5 hover:bg-beige/40">
                    <td className="p-3 font-medium text-ink">{p.name}</td>
                    <td className="p-3 text-center text-xs text-gray-600">{p.variants.length}</td>
                    <td className={`p-3 text-right font-bold tnum ${p.stock === 0 ? "text-danger" : p.stock <= 5 ? "text-warning" : ""}`}>{p.stock}</td>
                    {!isStaff && (
                      <td className="p-3">
                        <button onClick={() => openStock(p.id, p.name, p.sku, p.stock)} className="btn-primary px-2.5 py-1 text-xs">
                          Restock / Adjust
                        </button>
                      </td>
                    )}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      )}

      {tab === "log" && (
        <div className="card overflow-auto">
          {/* E26: rentang tanggal ala /reports — kosong = tanpa batas */}
          <div className="flex flex-wrap items-center gap-2 border-b border-black/5 px-3 py-2.5">
            <Icon name="shifts" size={16} className="text-gray-600" />
            <label className="flex items-center gap-1 text-xs text-gray-600">
              Dari
              <input type="date" value={logFrom} onChange={(e) => setLogFrom(e.target.value)} className="input w-auto border-0 bg-transparent px-1 py-0.5" aria-label="Tanggal mulai riwayat" />
            </label>
            <span className="text-xs text-gray-500">s.d</span>
            <label className="flex items-center gap-1 text-xs text-gray-600">
              Sampai
              <input type="date" value={logTo} onChange={(e) => setLogTo(e.target.value)} className="input w-auto border-0 bg-transparent px-1 py-0.5" aria-label="Tanggal akhir riwayat" />
            </label>
            {(logFrom || logTo) && (
              <button onClick={() => { setLogFrom(""); setLogTo(""); }} className="btn-ghost px-2 py-1 text-xs">
                Reset
              </button>
            )}
            <span className="ml-auto text-xs text-gray-500">{logRows.length} pergerakan</span>
          </div>
          <table className="w-full text-sm">
            <thead className="bg-beige/70 text-left text-olive">
              <tr>
                <th className="p-3 font-semibold">Waktu</th>
                <th className="p-3 font-semibold">Produk</th>
                <th className="p-3 font-semibold">Tipe</th>
                <th className="p-3 text-right font-semibold">Qty</th>
                <th className="p-3 font-semibold">Alasan</th>
                <th className="p-3 font-semibold">Vendor</th>
                {showCost && <th className="p-3 text-right font-semibold">Modal/unit</th>}
                <th className="p-3 font-semibold">Staff</th>
              </tr>
            </thead>
            <tbody>
              {logRows.length === 0 && (
                <tr><td className="p-4 text-center text-gray-600" colSpan={showCost ? 8 : 7}>Belum ada pergerakan stok pada rentang ini.</td></tr>
              )}
              {logRows.map((m) => (
                <tr key={m.id} className="border-t border-black/5">
                  <td className="p-3 text-xs text-gray-600">{new Date(m.createdAt).toLocaleString("id-ID")}</td>
                  <td className="p-3 font-medium text-ink">{m.productName} <span className="text-gray-600">({m.sku})</span></td>
                  <td className="p-3"><span className="pill-muted">{m.type}</span></td>
                  <td className={`p-3 text-right font-bold tnum ${m.quantity < 0 ? "text-danger" : "text-success"}`}>{m.quantity > 0 ? "+" : ""}{m.quantity}</td>
                  <td className="p-3">{m.reason ?? "—"}</td>
                  <td className="p-3">{vendorNameOf(m.vendorId) ?? "—"}</td>
                  {showCost && <td className="p-3 text-right tnum">{m.unitCost != null ? formatRupiah(m.unitCost) : "—"}</td>}
                  <td className="p-3">{m.staff}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {tab === "transfer" && (
        <>
          <div className="mb-3 flex items-center justify-between gap-2">
            <div className="text-sm text-gray-600">Ajukan pengiriman antar toko, lalu pihak pengirim menekan Kirim (stok keluar saat dikirim).</div>
            <button onClick={openTransferForm} className="btn-violet shrink-0 px-3 py-1.5 text-xs">+ Ajukan Transfer</button>
          </div>
          {trError && !trFormOpen && (
            <p className="mb-3 rounded-xl bg-danger/10 px-3 py-2 text-sm font-medium text-danger">{trError}</p>
          )}

          <div className="card mb-4 overflow-auto">
            <div className="border-b border-black/5 p-3 font-bold text-ink">Menunggu dikirim ({pending.length})</div>
            {pending.length === 0 && <p className="p-4 text-center text-sm text-gray-600">Tidak ada pengajuan pending.</p>}
            {pending.map((t) => (
              <div key={t.id} className="flex flex-wrap items-center gap-2 border-t border-black/5 p-3">
                <span className="pill-violet">{storePrefix(t.fromStore)} → {storePrefix(t.toStore)}</span>
                <span className="font-medium text-ink">{t.productName}</span>
                <span className="text-xs text-gray-600">({t.sku}) × {t.qty}</span>
                <span className="text-xs text-gray-500">oleh {t.requestedBy}</span>
                {t.note && <span className="text-xs text-gray-500">· {t.note}</span>}
                <div className="ml-auto flex gap-2">
                  {canSendTransfer(t, activeStoreId, isManagerAll) && (
                    <button onClick={() => openSend(t)} disabled={trBusy !== null} className="btn-primary px-3 py-1 text-xs disabled:opacity-40">
                      {trBusy === t.id ? "Mengirim…" : "Kirim"}
                    </button>
                  )}
                  {canCancelTransfer(t, activeStoreId, isManagerAll) && (
                    <button onClick={() => doCancel(t.id)} disabled={trBusy !== null} className="btn-ghost px-3 py-1 text-xs disabled:opacity-40">Batal</button>
                  )}
                </div>
              </div>
            ))}
          </div>

          {historyTr.length > 0 && (
            <div className="card overflow-auto">
              <div className="border-b border-black/5 p-3 font-bold text-ink">Riwayat Transfer</div>
              {historyTr.map((t) => (
                <div key={t.id} className="flex flex-wrap items-center gap-2 border-t border-black/5 p-3 text-sm">
                  <span className="pill-muted">{t.status === "sent" ? "Terkirim" : "Dibatalkan"}</span>
                  <span className="text-ink">{storePrefix(t.fromStore)} → {storePrefix(t.toStore)}</span>
                  <span className="text-gray-600">{t.productName} × {t.qty}</span>
                  <span className="text-xs text-gray-500">{new Date(t.sentAt ?? t.createdAt).toLocaleString("id-ID")}</span>
                  {t.sentBy && <span className="text-xs text-gray-500">dikirim {t.sentBy}</span>}
                  {t.status === "sent" && (
                    <button onClick={() => viewProof(t)} className="btn-ghost ml-auto px-3 py-1 text-xs">Lihat bukti</button>
                  )}
                </div>
              ))}
            </div>
          )}
        </>
      )}

      {sendFor && (
        <div className="fixed inset-0 z-50 flex items-end justify-center bg-black/60 p-0 sm:items-center sm:p-4">
          <div className="flex max-h-full w-full max-w-[380px] flex-col overflow-hidden rounded-t-4xl bg-white shadow-soft-xl sm:rounded-3xl">
            <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain p-5">
              <h3 className="mb-1 text-lg font-bold text-ink">Kirim transfer</h3>
              <p className="mb-3 text-sm text-gray-600">{sendFor.label}</p>
              <p className="mb-3 rounded-2xl bg-warning/10 px-3 py-2 text-xs text-warning">
                Foto bukti pengiriman wajib (barang yang dikirim). Transfer tidak bisa dikirim tanpa foto.
              </p>
              {sendPhoto ? (
                <div className="mb-3">
                  {/* eslint-disable-next-line @next/next/no-img-element */}
                  <img src={sendPhoto} alt="Bukti pengiriman" className="max-h-56 w-full rounded-2xl object-cover" />
                  <button type="button" onClick={() => setSendPhoto(null)} disabled={trBusy !== null} className="btn-ghost mt-2 w-full py-2 text-xs">Ganti foto</button>
                </div>
              ) : (
                <label className="mb-3 flex cursor-pointer flex-col items-center gap-2 rounded-2xl border-2 border-dashed border-black/15 p-6 text-center text-sm text-gray-500 transition hover:border-black/30">
                  <Icon name="camera" size={22} />
                  Ambil / pilih foto bukti
                  <input type="file" accept="image/*" capture="environment" className="hidden" onChange={(e) => { void pickSendPhoto(e.target.files?.[0]); e.target.value = ""; }} />
                </label>
              )}
              {sendErr && <p role="alert" className="rounded-xl bg-danger/10 px-3 py-2 text-sm font-medium text-danger">{sendErr}</p>}
            </div>
            <div className="flex shrink-0 gap-2 border-t border-black/5 p-5">
              <button onClick={() => { setSendFor(null); setSendPhoto(null); }} disabled={trBusy !== null} className="btn-ghost flex-1 disabled:opacity-40">Batal</button>
              <button onClick={doSend} disabled={!sendPhoto || trBusy !== null} className="btn-primary flex-1 disabled:opacity-40">
                {trBusy === sendFor.id ? "Mengirim…" : "Kirim"}
              </button>
            </div>
          </div>
        </div>
      )}

      {proofView && (
        <div className="fixed inset-0 z-50 flex items-end justify-center bg-black/60 p-0 sm:items-center sm:p-4" onClick={() => setProofView(null)}>
          <div className="flex max-h-full w-full max-w-[420px] flex-col overflow-hidden rounded-t-4xl bg-white shadow-soft-xl sm:rounded-3xl" onClick={(e) => e.stopPropagation()}>
            <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain p-5">
              <h3 className="mb-1 text-lg font-bold text-ink">Bukti pengiriman</h3>
              <p className="mb-3 text-sm text-gray-600">{proofView.label}</p>
              {proofView.loading && <p className="text-sm text-gray-500">Memuat foto…</p>}
              {!proofView.loading && !proofView.src && <p className="text-sm text-gray-500">Tidak ada foto bukti (transfer lama dikirim sebelum fitur ini).</p>}
              {/* eslint-disable-next-line @next/next/no-img-element */}
              {proofView.src && <img src={proofView.src} alt="Bukti pengiriman" className="w-full rounded-2xl" />}
            </div>
            <div className="shrink-0 border-t border-black/5 p-5">
              <button onClick={() => setProofView(null)} className="btn-ghost w-full">Tutup</button>
            </div>
          </div>
        </div>
      )}

      {trFormOpen && (
        <div className="fixed inset-0 z-50 flex items-end justify-center bg-black/60 p-0 sm:items-center sm:p-4">
          <div className="w-full max-w-[380px] rounded-t-4xl bg-white p-5 shadow-soft-xl sm:rounded-3xl">
            <h3 className="mb-4 text-lg font-bold text-ink">Ajukan Transfer</h3>
            <div className="mb-3 grid grid-cols-2 gap-2">
              <div>
                <label className="mb-1 block text-sm text-olive">Dari (pengirim)</label>
                <select value={trFrom} onChange={(e) => { setTrFrom(e.target.value); setTrProduct(""); }} className="input">
                  <option value="">—</option>
                  {stores.filter((t) => !isStaff || t.id !== transferStoreId).map((t) => <option key={t.id} value={t.id}>{t.prefix} - {t.name}</option>)}
                </select>
              </div>
              <div>
                <label className="mb-1 block text-sm text-olive">Ke (penerima)</label>
                <select value={trTo} onChange={(e) => setTrTo(e.target.value)} className="input" disabled={isStaff} title={isStaff ? "Terkunci ke tokomu sendiri" : undefined}>
                  <option value="">—</option>
                  {stores.filter((t) => t.id !== trFrom).map((t) => <option key={t.id} value={t.id}>{t.prefix} - {t.name}</option>)}
                </select>
              </div>
            </div>
            <label className="mb-1 block text-sm text-olive">Produk (dari toko pengirim)</label>
            <select value={trProduct} onChange={(e) => setTrProduct(e.target.value)} className="input mb-3">
              <option value="">— pilih —</option>
              {/* E11: stok hanya tampil bila toko asal TERBUKA bagi pengguna (manager);
                  staff lintas-toko dapat daftar masked tanpa angka dari RPC */}
              {trProducts.map((p) => {
                const loc = products.find((x) => x.id === p.id);
                return (
                  <option key={p.id} value={p.id}>
                    {p.name} ({p.sku}){loc ? ` · stok ${loc.stock}` : ""}
                  </option>
                );
              })}
            </select>
            <label className="mb-1 block text-sm text-olive">Jumlah</label>
            <input type="number" min={1} value={trQty} onChange={(e) => setTrQty(Math.max(1, Number(e.target.value) || 1))} className="input mb-3" />
            {trError && (
              <p className="mb-3 rounded-xl bg-danger/10 px-3 py-2 text-sm font-medium text-danger">{trError}</p>
            )}
            <label className="mb-1 block text-sm text-olive">Catatan</label>
            <input value={trNote} onChange={(e) => setTrNote(e.target.value)} className="input mb-4" placeholder="opsional" />
            <div className="flex gap-2">
              <button onClick={() => setTrFormOpen(false)} disabled={trBusy === "form"} className="btn-ghost flex-1 disabled:opacity-40">Batal</button>
              <button onClick={submitTransfer} disabled={trBusy === "form"} className="btn-violet flex-1 disabled:opacity-40">{trBusy === "form" ? "Menyimpan…" : "Ajukan"}</button>
            </div>
          </div>
        </div>
      )}

      {stockOpen && (
        <div className="fixed inset-0 z-50 flex items-end justify-center bg-black/60 p-0 sm:items-center sm:p-4">
          <div className="flex max-h-full w-full max-w-[380px] flex-col overflow-hidden rounded-t-4xl bg-white shadow-soft-xl sm:rounded-3xl">
          <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain p-5">
            <h3 className="mb-1 text-lg font-bold text-ink">Stok: {stockOpen.productName}</h3>
            <p className="mb-4 text-xs text-gray-600">{stockOpen.sku} · stok saat ini: <span className="font-bold text-ink">{stockOpen.current}</span></p>

            <div className="mb-4 grid grid-cols-2 gap-2">
              <button
                onClick={() => setMode("in")}
                className={`flex flex-col items-center gap-1 rounded-2xl border-2 p-3 transition ${
                  mode === "in" ? "border-success bg-success/10 text-success" : "border-black/10 text-gray-600"
                }`}
              >
                <Icon name="plus" size={20} />
                <span className="text-sm font-bold">Tambah Stok</span>
              </button>
              <button
                onClick={() => setMode("out")}
                className={`flex flex-col items-center gap-1 rounded-2xl border-2 p-3 transition ${
                  mode === "out" ? "border-danger bg-danger/10 text-danger" : "border-black/10 text-gray-600"
                }`}
              >
                <Icon name="minus" size={20} />
                <span className="text-sm font-bold">Kurangi Stok</span>
              </button>
            </div>

            <label className="mb-1.5 block text-sm text-olive">Jumlah</label>
            <div className="mb-3 flex items-center gap-2">
              <button
                onClick={() => setQty((q) => Math.max(1, q - 1))}
                className="flex h-11 w-11 items-center justify-center rounded-2xl bg-beige text-lg font-bold text-ink shadow-soft transition active:scale-95"
              >
                <Icon name="minus" size={18} />
              </button>
              <input
                type="number"
                min={1}
                value={qty}
                onChange={(e) => setQty(Math.max(1, Number(e.target.value) || 1))}
                className="input flex-1 text-center text-xl font-bold tnum"
              />
              <button
                onClick={() => setQty((q) => q + 1)}
                className="flex h-11 w-11 items-center justify-center rounded-2xl bg-beige text-lg font-bold text-ink shadow-soft transition active:scale-95"
              >
                <Icon name="plus" size={18} />
              </button>
            </div>

            <div className="mb-4 flex items-center justify-between rounded-2xl bg-beige/60 px-3 py-2.5 text-sm">
              <span className="text-gray-600">Stok setelah penyesuaian</span>
              <span className={`font-extrabold tnum ${newStock === 0 ? "text-danger" : "text-ink"}`}>{newStock}</span>
            </div>

            {mode === "in" && (
              <div className="mb-4 rounded-2xl bg-violet/5 p-3 ring-1 ring-violet/15">
                <div className="mb-2 flex items-center gap-1.5 text-sm font-bold text-violet">
                  <Icon name="box" size={15} /> Vendor / Kulaan
                </div>
                <label className="mb-1 block text-xs text-olive">Vendor</label>
                <select
                  value={vendorId}
                  onChange={(e) => { setVendorId(e.target.value); setNewVendor(""); }}
                  className="input mb-2"
                  disabled={!!newVendor}
                >
                  <option value="">— pilih vendor (opsional) —</option>
                  {vendors.filter((v) => v.active).map((v) => (
                    <option key={v.id} value={v.id}>{v.name}</option>
                  ))}
                </select>
                <label className="mb-1 block text-xs text-olive">atau vendor baru (auto tersimpan)</label>
                <input
                  value={newVendor}
                  onChange={(e) => { setNewVendor(e.target.value); if (e.target.value.trim()) setVendorId(""); }}
                  className="input mb-2"
                  placeholder="mis. Bu Tini"
                />
                {showCost && (
                  <>
                    <label className="mb-1 block text-xs text-olive">Harga modal / unit (Rp)</label>
                    <input
                      type="number"
                      min={0}
                      value={unitCost}
                      onChange={(e) => setUnitCost(e.target.value)}
                      className="input"
                      placeholder="mis. 45000"
                    />
                  </>
                )}
              </div>
            )}

            <label className="mb-1 block text-sm text-olive">Alasan</label>
            <select value={reason} onChange={(e) => setReason(e.target.value as Reason)} className="input mb-2">
              <option>Rusak/Hilang</option>
              <option>Penyesuaian</option>
              <option>Stok Opname</option>
              <option>Lainnya</option>
            </select>
            <label className="mb-1 block text-sm text-olive">Catatan</label>
            <input value={note} onChange={(e) => setNote(e.target.value)} className="input mb-4" />
            {applyError && (
              <p className="rounded-xl bg-danger/10 px-3 py-2 text-sm font-medium text-danger">{applyError}</p>
            )}
          </div>
          <div className="flex shrink-0 gap-2 border-t border-black/5 p-5">
            <button onClick={() => setStockOpen(null)} disabled={busy} className="btn-ghost flex-1 disabled:opacity-40">Batal</button>
            <button onClick={apply} disabled={qty <= 0 || busy} className="btn-violet flex-1 disabled:opacity-40">{busy ? "Menyimpan…" : "Simpan"}</button>
          </div>
          </div>
        </div>
      )}
      {printPreset && (
        <PrintBarcodeModal
          isOpen
          onClose={() => setPrintPreset(null)}
          productId={printPreset.productId}
          preset={{
            variantId: printPreset.variantId,
            copies: printPreset.copies,
            barcode: printPreset.content,
            vendorName: printPreset.vendorName,
          }}
        />
      )}
    </div>
  );
}
