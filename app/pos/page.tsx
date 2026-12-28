"use client";

import { useState, useRef, useEffect } from "react";
import { useRouter } from "next/navigation";
import { formatRupiah, type Product, type Variant } from "@/lib/dummy";
import { useCart } from "@/store/cart";
import { useData } from "@/store/data";
import CheckoutModal from "@/components/CheckoutModal";
import RentalConfirmModal from "@/components/RentalConfirmModal";
import BarcodeScanner from "@/components/BarcodeScanner";
import { useAuth } from "@/store/auth";
import { canSeeCost } from "@/lib/roles";
import { useSettings } from "@/store/settings";
import { parseVoBarcode, resolveVoScan } from "@/lib/barcode";
import { filterProductsByQuery, findExactVariantMatch, findMatchingVariants } from "@/lib/pos-search";
import { Icon } from "@/components/icons";
import { formatDateId, rentalDraftDeposit, rentalDraftTotal, rentalDraftUnits } from "@/lib/rental";
import { joinInfo } from "@/lib/label-text";

const thumbStyle: Record<string, { grad: string; emoji: string }> = {
  "cat-kebaya": { grad: "bg-apricot", emoji: "👗" },
  "cat-batik": { grad: "bg-olive", emoji: "🧵" },
  "cat-accessories": { grad: "bg-violet", emoji: "💫" },
};

export default function PosPage() {
  const [cat, setCat] = useState<string>("all");
  const [query, setQuery] = useState("");
  const [picker, setPicker] = useState<Product | null>(null);
  const [checkout, setCheckout] = useState(false);
  const [scannerOpen, setScannerOpen] = useState(false);
  const { lines, addVariant, addCustomItem, inc, dec, remove, total, customerName, setCustomer, rental, clear } =
    useCart();
  // E18: sewa datang dari /sewa (draft di keranjang) → popup konfirmasi sewa → modal pembayaran yang sama
  const router = useRouter();
  const [rentalConfirmOpen, setRentalConfirmOpen] = useState(false);
  // muncul saat sewa mulai/datang dari /sewa — BUKAN tiap kali satu barang sewa dihapus dari keranjang
  const hasRental = !!rental;
  useEffect(() => {
    if (hasRental) setRentalConfirmOpen(true);
  }, [hasRental]);
  const { products, categories, customers, addProduct, movements, vendors } = useData();
  const stores = useData((s) => s.stores);
  const activeStoreId = useData((s) => s.activeStoreId);
  const authStaff = useAuth((a) => a.staff?.name);
  const showCost = canSeeCost(useAuth((a) => a.staff?.role));
  const settingsCashier = useSettings((x) => x.cashierName);
  const cashierName = authStaff ?? settingsCashier;

 const [customOpen, setCustomOpen] = useState(false);
 const [customName, setCustomName] = useState("");
 const [customPrice, setCustomPrice] = useState("");
 const [customCost, setCustomCost] = useState("");
 const [customSeriesId, setCustomSeriesId] = useState("");
 const [customBonus, setCustomBonus] = useState(false);

  // HID barcode scanner support — auto-focus hidden input
  const scanInputRef = useRef<HTMLInputElement>(null);
  const [scanBuffer, setScanBuffer] = useState("");
  // E23b: keyboard virtual Android jangan muncul otomatis (inputMode="none");
  // kasir bisa menyalakannya manual lewat toggle untuk mode ketik manual/SKU.
  const [kbOn, setKbOn] = useState(false);
  const [scanMsg, setScanMsg] = useState<{ text: string; kind: "error" | "info" } | null>(null);
  const scanMsgTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  function toggleKb() {
    setKbOn((v) => {
      const next = !v;
      if (next) {
        // tunggu inputMode berubah dulu, lalu fokus → keyboard virtual muncul
        setTimeout(() => scanInputRef.current?.focus(), 0);
      } else {
        scanInputRef.current?.blur();
      }
      return next;
    });
  }

  function focusScan() {
    // Jangan rebut fokus dari input/select yang sedang dipakai kasir
    const el = document.activeElement as HTMLElement | null;
    if (!el || el === document.body || el.tagName === "BUTTON" || el.tagName === "A") {
      scanInputRef.current?.focus();
    }
  }

  function flashScanMsg(msg: string, kind: "error" | "info" = "error") {
    setScanMsg({ text: msg, kind });
    if (scanMsgTimer.current) clearTimeout(scanMsgTimer.current);
    scanMsgTimer.current = setTimeout(() => setScanMsg(null), 2500);
  }

  // Re-focus hidden input when modals close
  useEffect(() => {
    if (!picker && !checkout && !scannerOpen && !customOpen && !rentalConfirmOpen) {
      focusScan();
    }
  }, [picker, checkout, scannerOpen, customOpen, rentalConfirmOpen]);

  useEffect(() => {
    return () => {
      if (scanMsgTimer.current) clearTimeout(scanMsgTimer.current);
    };
  }, []);

  function onScanKeyDown(e: React.KeyboardEvent<HTMLInputElement>) {
    if (e.key === "Enter") {
      const code = scanBuffer.trim();
      if (code) {
        handleScan(code);
        setScanBuffer("");
        lastScanAtRef.current = Date.now();
      }
      e.preventDefault();
    }
  }

  // 2026-11-20 (bug toko: scan ke-3 menghapus produk ke-2): scanner HID mengetik + Enter ke elemen
  // yang sedang FOKUS. Setelah kasir mengetuk tombol (−/×/+ di keranjang, kartu produk), fokus
  // tinggal di tombol itu → Enter dari scanner "mengklik" tombol tsb. Di halaman POS, ketikan saat
  // fokus BUKAN di kolom isian ditangkap sebagai kode scan dan Enter/Tab tak pernah mengklik tombol.
  const lastScanAtRef = useRef(0);
  const handleScanRef = useRef<(code: string) => void>(() => {});
  const modalOpenRef = useRef(false);
  modalOpenRef.current = !!(picker || checkout || scannerOpen || customOpen || rentalConfirmOpen);
  useEffect(() => {
    let buf = "";
    let last = 0;
    const onKey = (e: KeyboardEvent) => {
      if (modalOpenRef.current) return;
      const now = Date.now();
      // sufiks Tab dari scanner sesudah scan → jangan pindahkan fokus ke tombol berikutnya
      if (e.key === "Tab" && now - lastScanAtRef.current < 500) {
        e.preventDefault();
        return;
      }
      const el = document.activeElement as HTMLElement | null;
      const typing = !!el && (el.tagName === "INPUT" || el.tagName === "TEXTAREA" || el.tagName === "SELECT" || el.isContentEditable);
      if (typing) return; // input scan tersembunyi & kolom cari punya handler sendiri
      if (e.key === "Enter" || e.key === "Tab") {
        e.preventDefault();
        e.stopPropagation();
        if (buf && now - last < 400) {
          handleScanRef.current(buf);
          lastScanAtRef.current = now;
        }
        buf = "";
        el?.blur();
        scanInputRef.current?.focus();
        return;
      }
      if (e.key.length === 1 && !e.ctrlKey && !e.metaKey && !e.altKey) {
        buf = now - last > 400 ? e.key : buf + e.key;
        last = now;
        e.preventDefault();
      }
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, []);

  const allSeries = products.flatMap((p) =>
    p.variants.map((v) => ({
      productId: p.id,
      productName: p.name,
      variantId: v.id,
      seriesName: v.name,
      size: v.size,
      color: v.color,
      costPrice: v.costPrice,
      sellingPrice: v.sellingPrice,
      sku: v.sku,
    }))
  );

  const handleScan = (code: string) => {
    setScannerOpen(false);
    // E2: stiker vendor "VO:<ref>:<vendor>" — modal per lot, vendor ikut tercatat
    const vo = parseVoBarcode(code);
    if (vo) {
      const candidates = products.flatMap((p) =>
        p.variants.map((v) => ({ product: p, variant: v, productId: p.id, variantId: v.id }))
      );
      const hit = resolveVoScan(vo, candidates);
      if (hit) {
        const lot = movements.find(
          (m) => m.vendorId === vo.vendorId && m.productId === hit.productId && m.unitCost != null
        );
        const vendor = vendors.find((v) => v.id === vo.vendorId);
        addVariant(hit.product, hit.variant, 1, {
          vendorId: vo.vendorId,
          costPrice: lot?.unitCost ?? undefined,
        });
        flashScanMsg(
          !showCost
            ? `Vendor ${vendor?.name ?? "?"}`
            : lot?.unitCost != null
            ? `Vendor ${vendor?.name ?? "?"} · modal Rp ${lot.unitCost.toLocaleString("id-ID")}`
            : `Vendor ${vendor?.name ?? "?"} · modal memakai harga varian`,
          "info"
        );
        return;
      }
      flashScanMsg(`Barcode vendor tak dikenali: ${vo.refId.slice(0, 8)}…`);
      return;
    }
    for (const p of products) {
      for (const v of p.variants) {
        if (v.barcode === code || v.sku === code) {
          addVariant(p, v);
          return;
        }
      }
    }
    flashScanMsg(`Barcode tidak dikenal: ${code}`);
  };
  handleScanRef.current = handleScan;

  // E22: filter multi-token sampai level varian — nama varian, size/warna, harga
  // (token numerik), selain nama/SKU/tags produk & SKU/barcode varian (jalur lama).
  const scopedProducts = products.filter((p) => (cat === "all" ? true : p.categoryId === cat));
  const filtered = filterProductsByQuery(scopedProducts, query);
  // E22 lanjutan (feedback user): hasil search langsung tampil sebagai kartu varian
  // dengan tombol tambah — tak perlu buka picker lalu scroll satu-satu.
  const variantHits = findMatchingVariants(scopedProducts, query);

  function addFromVariantHit(product: Product, variant: Variant) {
    addVariant(product, variant);
    flashScanMsg(`${product.name} · ${variant.name || variant.sku} masuk keranjang`, "info");
  }

  // Enter di search bar: barcode/SKU varian persis-match → langsung masuk keranjang
  // (flow HID scanner yang mengetik ke search bar tetap bekerja tanpa pilih manual).
  // E22: bila tidak ada barcode/SKU exact tapi query = tepat SATU varian (mis. nama
  // varian unik "kebaya 150"), Enter juga langsung memasukkannya.
  function onSearchKeyDown(e: React.KeyboardEvent<HTMLInputElement>) {
    if (e.key !== "Enter") return;
    const code = query.trim();
    if (!code) return;
    for (const p of products) {
      for (const v of p.variants) {
        if (v.barcode === code || v.sku === code) {
          addVariant(p, v);
          setQuery("");
          lastScanAtRef.current = Date.now();
          flashScanMsg(`${p.name} · ${v.name || v.sku} masuk keranjang`, "info");
          return;
        }
      }
    }
    const hit = findExactVariantMatch(products, code);
    if (hit) {
      addVariant(hit.product, hit.variant);
      setQuery("");
      flashScanMsg(`${hit.product.name} · ${hit.variant.name || hit.variant.sku} masuk keranjang`, "info");
    }
  }

  return (
    <div className="flex flex-col gap-4 lg:h-[calc(100vh-2.5rem)] lg:flex-row" onClick={focusScan}>
      {/* Catalog */}
      <section className="flex min-h-0 flex-1 flex-col">
        {activeStoreId === null && stores.length > 0 && (
          <div className="mb-3 rounded-2xl bg-violet/10 px-3 py-2.5 text-sm font-medium text-violet">
            <div className="mb-1.5">Pilih toko operasional dulu, transaksi dan stok masuk ke toko ini:</div>
            <div className="flex gap-2">
              {stores.map((t) => (
                <button
                  key={t.id}
                  onClick={() => useData.getState().setActiveStore(t.id)}
                  className="btn-violet flex-1 py-2 text-sm"
                >
                  {t.prefix} - {t.name}
                </button>
              ))}
            </div>
          </div>
        )}
        {rental && (
          <div className="mb-3 flex flex-wrap items-center gap-2 rounded-2xl bg-violet/10 px-3 py-2.5 text-sm font-medium text-violet" role="status">
            <Icon name="rental" size={16} />
            <span>
              Mode sewa: {rental.customerName} · kembali {formatDateId(rental.dueDate)} · {rental.lines.length} barang ({rentalDraftUnits(rental)} unit) ·{" "}
              {formatRupiah(rentalDraftTotal(rental))}
              {rentalDraftDeposit(rental) > 0 ? ` + deposit ${formatRupiah(rentalDraftDeposit(rental))}` : ""}. Selesaikan pembayaran atau batalkan
              sewa dulu untuk menjual item lain.
            </span>
            <div className="ml-auto flex gap-2">
              <button
                onClick={() => router.push("/sewa?tambah=1")}
                className="btn-ghost px-3 py-1.5 text-xs"
              >
                <Icon name="plus" size={14} /> Tambah item sewa
              </button>
              <button
                onClick={() => { clear(); router.push("/sewa"); }}
                className="btn-ghost px-3 py-1.5 text-xs"
              >
                Batalkan sewa
              </button>
            </div>
          </div>
        )}
        {scanMsg && (
          <div
            className={`mb-3 flex items-center gap-2 rounded-2xl px-3 py-2.5 text-sm font-medium ${
              scanMsg.kind === "info"
                ? "bg-violet/10 text-violet"
                : "bg-danger/10 text-danger"
            }`}
          >
            <Icon name="alert" size={16} /> {scanMsg.text}
          </div>
        )}
        <div className="mb-3 flex flex-wrap items-center gap-2">
          <div className="relative flex-1">
            <Icon
              name="search"
              size={18}
              className="pointer-events-none absolute left-3.5 top-1/2 -translate-y-1/2 text-gray-600"
            />
            <input
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              onKeyDown={onSearchKeyDown}
              placeholder="Cari nama / SKU / tag…"
              className="input pl-10"
            />
          </div>
          <button
            onClick={() => setScannerOpen(true)}
            className="btn-ghost shrink-0"
            title="Scan barcode"
            aria-label="Scan barcode"
          >
            <Icon name="qris" size={18} /> Scan
          </button>
          <button
            onClick={toggleKb}
            aria-pressed={kbOn}
            title={kbOn ? "Keyboard aktif — klik untuk mematikan" : "Aktifkan keyboard untuk ketik manual"}
            className={`btn-ghost shrink-0 ${kbOn ? "text-violet ring-2 ring-violet/40" : ""}`}
          >
            <Icon name="keyboard" size={18} /> Keyboard
          </button>
          <select
            value={customerName ?? ""}
            onChange={(e) => setCustomer(e.target.value || null)}
            disabled={!!rental}
            className="input w-auto disabled:opacity-70"
          >
            <option value="">Pelanggan: Umum</option>
            {rental && !customers.some((c) => c.name === rental.customerName) && (
              <option value={rental.customerName}>{rental.customerName}</option>
            )}
            {customers.map((c) => (
              <option key={c.id} value={c.name}>
                {c.name}
              </option>
            ))}
          </select>
        </div>

        {/* Category segmented filter */}
        <div className="seg mb-3 w-full overflow-x-auto no-scrollbar">
          <button
            onClick={() => setCat("all")}
            className={`seg-item whitespace-nowrap ${cat === "all" ? "seg-item-active" : ""}`}
          >
            Semua
          </button>
          {categories.map((c) => (
            <button
              key={c.id}
              onClick={() => setCat(c.id)}
              className={`seg-item whitespace-nowrap ${cat === c.id ? "seg-item-active" : ""}`}
            >
              {c.name}
            </button>
          ))}
        </div>

        {/* E22 lanjutan: kartu varian hasil search — langsung bisa ditambahkan */}
        {variantHits.length > 0 && (
          <div className="mb-3">
            <div className="mb-1.5 text-xs font-bold uppercase tracking-wide text-gray-500">
              Varian cocok ({variantHits.length})
            </div>
            <div className="flex flex-wrap gap-2">
              {variantHits.map(({ product, variant }) => (
                <div
                  key={variant.id}
                  className="flex w-full items-center gap-3 rounded-2xl bg-white p-2.5 shadow-soft ring-1 ring-black/5 sm:w-[calc(50%-0.25rem)] xl:w-[calc(33.333%-0.5rem)]"
                >
                  <div className="min-w-0 flex-1">
                    <div className="truncate text-sm font-semibold text-ink">
                      {product.name} · {variant.name || variant.sku}
                    </div>
                    <div className="truncate text-xs text-gray-600">
                      {[variant.size, variant.color].filter(Boolean).join(" / ") || "—"} ·{" "}
                      <span className="tnum font-bold text-olive">{formatRupiah(variant.sellingPrice)}</span>
                      <span className={product.stock > 0 ? " text-gray-500" : " text-danger"}> · stok {product.stock}</span>
                    </div>
                  </div>
                  <button
                    onClick={() => addFromVariantHit(product, variant)}
                    disabled={product.stock <= 0}
                    className="flex h-9 shrink-0 items-center gap-1 rounded-full bg-violet px-3 text-xs font-bold text-white shadow-soft transition hover:bg-violet/85 active:scale-95 disabled:opacity-40"
                    aria-label={`Tambah ${product.name} ${variant.name || variant.sku} ke keranjang`}
                  >
                    <Icon name="plus" size={14} /> Keranjang
                  </button>
                </div>
              ))}
            </div>
          </div>
        )}

        <div className="flex flex-1 flex-wrap content-start gap-2 overflow-auto pretty-scroll sm:gap-3">
          {filtered.map((p) => (
            <button
              key={p.id}
              onClick={() => setPicker(p)}
              className="group w-[calc(50%-0.25rem)] shrink-0 overflow-hidden rounded-3xl bg-white text-left shadow-soft ring-1 ring-black/5 transition hover:-translate-y-0.5 hover:shadow-soft-lg sm:w-[calc(33.333%-0.5rem)] xl:w-[calc(25%-0.563rem)]"
            >
              <div
                className={`relative flex h-28 items-center justify-center overflow-hidden rounded-t-3xl text-white ${
                  thumbStyle[p.categoryId]?.grad ?? "bg-olive"
                }`}
              >
                <span className="pointer-events-none absolute -bottom-3 -right-2 text-5xl opacity-20">
                  {thumbStyle[p.categoryId]?.emoji ?? "👚"}
                </span>
                <span className="px-3 text-center text-sm font-bold drop-shadow">
                  {p.name}
                </span>
              </div>
              <div className="p-3">
                <div className="truncate text-sm font-semibold leading-tight text-ink">
                  {p.name}
                </div>
                <div className="text-xs text-gray-600">
                  {p.variants.length} varian
                </div>
                <div className="mt-1.5 text-base font-extrabold text-olive tnum">
                  {formatRupiah(p.variants[0]?.sellingPrice ?? 0)}
                </div>
              </div>
            </button>
          ))}
          {filtered.length === 0 && (
            <p className="col-span-full text-sm text-gray-600">Tidak ada produk.</p>
          )}
        </div>

        {/* Hidden input for HID barcode scanner (USB/Bluetooth) */}
        <input
          ref={scanInputRef}
          value={scanBuffer}
          onChange={(e) => setScanBuffer(e.target.value)}
          onKeyDown={onScanKeyDown}
          inputMode={kbOn ? "text" : "none"}
          onBlur={() => setTimeout(() => {
            // Jangan rebut fokus saat modal terbuka (picker/checkout/scanner/custom),
            // dan jangan rebut dari select/input/textarea — native dropdown akan
            // collapse sepersekian detik kalau fokus dicuri balik (bug dropdown series).
            if (picker || checkout || scannerOpen || customOpen || rentalConfirmOpen) return;
            const el = document.activeElement as HTMLElement | null;
            if (el && (el.tagName === "SELECT" || el.tagName === "TEXTAREA" ||
              (el.tagName === "INPUT" && el !== scanInputRef.current))) return;
            scanInputRef.current?.focus();
          }, 100)}
          className="absolute opacity-0 pointer-events-none h-0 w-0"
          aria-label="Scanner input"
          autoComplete="off"
        />
      </section>

      {/* Cart */}
      <aside className="flex w-full shrink-0 flex-col rounded-3xl bg-white p-4 shadow-soft-lg ring-1 ring-black/5 lg:w-80">
        <div className="mb-2 flex items-center justify-between">
          <h2 className="text-lg font-bold text-ink">Keranjang</h2>
          {lines.length > 0 && <span className="pill-apricot">{lines.length}</span>}
        </div>
        <div className="min-h-0 flex-1 space-y-2 overflow-auto pretty-scroll">
          {lines.length === 0 && (
            <div className="flex h-full flex-col items-center justify-center text-center text-gray-600">
              <Icon name="pos" size={36} className="text-custard" />
              <p className="mt-2 text-sm">Belum ada item di keranjang.</p>
            </div>
          )}
          {lines.map((l) => (
            <div key={l.key} className="rounded-2xl bg-beige/60 p-2.5">
              <div className="flex items-start justify-between gap-2">
                <div className="min-w-0">
                  <span className="text-sm font-semibold leading-tight text-ink">{l.name}</span>
                  {l.custom && (
                    <span className="ml-1.5 rounded-full bg-violet/15 px-1.5 py-0.5 text-[10px] font-bold text-violet">CUSTOM</span>
                  )}
                  {l.rental && (
                    <span className="ml-1.5 rounded-full bg-violet/15 px-1.5 py-0.5 text-[10px] font-bold text-violet">SEWA</span>
                  )}
                </div>
                <button
                  onClick={() => {
                    // E18: hapus satu barang sewa; barang sewa terakhir dihapus = sewa batal → kembali ke /sewa
                    const lastRental = !!l.rental && lines.length <= 1;
                    remove(l.key);
                    if (lastRental) router.push("/sewa");
                  }}
                  className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-black/5 text-gray-600 transition hover:bg-danger/15 hover:text-danger"
                  aria-label={l.rental ? (lines.length <= 1 ? "Batalkan sewa" : "Hapus barang sewa") : "Hapus"}
                >
                  <Icon name="close" size={14} />
                </button>
              </div>
              <div className="text-xs text-gray-600">
                {[l.seriesName, joinInfo([l.size, l.color])].filter(Boolean).join(" · ")}
              </div>
              <div className="mt-1.5 flex items-center justify-between">
                {l.rental ? (
                  <span className="text-xs font-semibold text-gray-600">{l.quantity} unit × {formatRupiah(l.unitPrice)}</span>
                ) : (
                <div className="flex items-center gap-1.5">
                  <button
                    onClick={() => dec(l.key)}
                    className="flex h-7 w-7 items-center justify-center rounded-full bg-white text-ink shadow-soft ring-1 ring-black/5 active:scale-90"
                    aria-label="Kurangi"
                  >
                    <Icon name="minus" size={14} />
                  </button>
                  <span className="w-6 text-center text-sm font-semibold tnum">{l.quantity}</span>
                  <button
                    onClick={() => inc(l.key)}
                    className="flex h-7 w-7 items-center justify-center rounded-full bg-white text-ink shadow-soft ring-1 ring-black/5 active:scale-90"
                    aria-label="Tambah"
                  >
                    <Icon name="plus" size={14} />
                  </button>
                </div>
                )}
                <span className="text-sm font-bold tnum text-olive">
                  {formatRupiah(l.unitPrice * l.quantity)}
                </span>
              </div>
            </div>
          ))}
        </div>

        {!rental && (
        <button
          onClick={() => { setCustomOpen(true); setCustomName(""); setCustomPrice(""); }}
          className="mt-2 flex w-full items-center justify-center gap-1.5 rounded-2xl border-2 border-dashed border-black/15 py-2.5 text-sm font-semibold text-olive transition hover:border-violet hover:text-violet"
        >
          <Icon name="plus" size={16} /> Tambah Item Lain
        </button>
        )}

        <div className="mt-3 border-t border-black/5 pt-3">
          <div className="flex items-baseline justify-between">
            <span className="text-sm font-medium text-gray-600">Total</span>
            <span className="text-2xl font-extrabold text-olive tnum">
              {formatRupiah(total())}
            </span>
          </div>
          <button
            disabled={lines.length === 0}
            onClick={() => setCheckout(true)}
            className="btn-primary mt-3 w-full py-3 text-base"
          >
            <Icon name="cash" size={18} /> Bayar
          </button>
        </div>
      </aside>

      {/* Variant picker */}
      {picker && (
        <div className="fixed inset-0 z-40 flex items-end justify-center bg-black/40 p-0 sm:items-center sm:p-4">
          <div className="w-full max-w-[440px] rounded-t-4xl bg-white p-5 shadow-soft-xl sm:rounded-3xl">
            <div className="mb-3 flex items-center justify-between">
              <h3 className="text-lg font-bold text-ink">{picker.name}</h3>
              <button
                onClick={() => setPicker(null)}
                className="flex h-8 w-8 items-center justify-center rounded-full bg-black/5 text-gray-600"
                aria-label="Tutup"
              >
                <Icon name="close" size={16} />
              </button>
            </div>
            <p className="mb-3 line-clamp-2 text-xs text-gray-600">{picker.description}</p>
            <div className="max-h-[55vh] space-y-2 overflow-auto pretty-scroll">
              {picker.variants.map((v: Variant) => (
                <div
                  key={v.id}
                  className="flex items-center justify-between rounded-2xl bg-beige/60 p-3"
                >
                  <div>
                    <div className="text-sm font-semibold text-ink">
                      {v.name}
                    </div>
                    <div className="text-xs text-gray-600">Stok produk: {picker.stock}</div>
                  </div>
                  <div className="flex items-center gap-2">
                    <span className="text-sm font-bold text-olive tnum">
                      {formatRupiah(v.sellingPrice)}
                    </span>
                    <button
                      disabled={picker.stock === 0}
                      onClick={() => addVariant(picker, v)}
                      className="btn-primary px-3 py-1.5 text-sm"
                    >
                      {picker.stock === 0 ? "Habis" : "+ Keranjang"}
                    </button>
                  </div>
                </div>
              ))}
            </div>
          </div>
        </div>
      )}

      {rental && rentalConfirmOpen && !checkout && (
        <RentalConfirmModal
          draft={rental}
          items={lines.map((l) => ({
            variantId: l.variantId,
            name: l.name,
            variantLabel: [l.seriesName, l.size, l.color].filter(Boolean).join(" · "),
          }))}
          onContinue={() => { setRentalConfirmOpen(false); setCheckout(true); }}
          onCancel={() => { setRentalConfirmOpen(false); clear(); router.push("/sewa"); }}
        />
      )}
      {checkout && <CheckoutModal onClose={() => setCheckout(false)} />}
      {scannerOpen && <BarcodeScanner onScan={handleScan} onClose={() => setScannerOpen(false)} />}

      {customOpen && (
        <div className="fixed inset-0 z-40 flex items-end justify-center bg-black/40 p-0 sm:items-center sm:p-4">
          <div className="w-full max-w-[380px] rounded-t-4xl bg-white p-5 shadow-soft-xl sm:rounded-3xl">
            <h3 className="mb-3 text-lg font-bold text-ink">Tambah Item Custom</h3>
            <label className="mb-1 block text-sm text-olive">Series (dari catalog) <span className="text-danger">*wajib</span></label>
            <select
              value={customSeriesId}
              onChange={(e) => {
 setCustomSeriesId(e.target.value);
 const s = allSeries.find((x) => x.variantId === e.target.value);
 if (s) {
 setCustomPrice(String(s.sellingPrice));
 setCustomCost(String(s.costPrice));
 }
              }}
              className="input mb-3"
            >
              <option value="">— Pilih series —</option>
              {allSeries.map((s) => (
                <option key={s.variantId} value={s.variantId}>
                  {s.productName} · {s.seriesName}{joinInfo([s.size, s.color], "/") ? ` (${joinInfo([s.size, s.color], "/")})` : ""}
                </option>
              ))}
            </select>
            <label className="mb-1 block text-sm text-olive">Nama Item</label>
            <input
              value={customName}
              onChange={(e) => setCustomName(e.target.value)}
              placeholder="cth: Jahit Kebaya"
              className="input mb-3"
            />
            <label className="mb-1 block text-sm text-olive">Harga (Rp)</label>
            <input
              type="number"
              value={customBonus ? "0" : customPrice}
              onChange={(e) => setCustomPrice(e.target.value)}
              placeholder="0"
              disabled={customBonus}
 className="input mb-3 text-right text-lg font-semibold tnum disabled:opacity-60"
 />
 {/* Kasir tidak melihat modal; modal series tetap dipakai saat disimpan */}
 {showCost && (<>
 <label className="mb-1 block text-sm text-olive">Harga Modal (Rp)</label>
 <input
 type="number"
 value={customBonus ? "0" : customCost}
 onChange={(e) => setCustomCost(e.target.value)}
 placeholder="0"
 disabled={customBonus}
 className="input mb-3 text-right tnum disabled:opacity-60"
 />
 </>)}
            <label className="mb-4 flex cursor-pointer items-center gap-2 rounded-2xl bg-beige/60 px-3 py-2.5 text-sm font-medium text-olive">
              <input
                type="checkbox"
                checked={customBonus}
                onChange={(e) => setCustomBonus(e.target.checked)}
              />
              🎁 Bonus / Gratis (Rp0) — misal selendang, bros, ganci
            </label>
            <div className="flex gap-2">
              <button onClick={() => { setCustomOpen(false); setCustomBonus(false); }} className="btn-ghost flex-1">Batal</button>
              <button
                onClick={() => {
 const name = customName.trim();
 const price = customBonus ? 0 : Number(customPrice) || 0;
 if (!name) return;
 if (!customBonus && price <= 0) return;
 const series = allSeries.find((x) => x.variantId === customSeriesId);
 // Series wajib: tanpa series, id produk/varian placeholder ("custom") ditolak kolom uuid di DB saat checkout.
 if (!series) return;
 // Modal custom tidak boleh di atas harga jual — kecuali bonus Rp0 (modal 0).
 const cost = customBonus ? 0 : Math.min(Number(customCost) || 0, price);
 addCustomItem(name, price, 1, series, cost);
 setCustomOpen(false);
 setCustomName("");
 setCustomPrice("");
 setCustomCost("");
                  setCustomSeriesId("");
                  setCustomBonus(false);
                }}
                disabled={!customSeriesId || !customName.trim() || (!customBonus && (Number(customPrice) || 0) <= 0)}
                className="btn-violet flex-1 disabled:opacity-40"
              >
                Tambah ke Keranjang
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
