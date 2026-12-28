"use client";

// Purchasing — catatan belanja (kulakan, kain, apa saja). Khusus superadmin (permintaan Cik Glori, 2026-12-28).
// Tidak mengubah stok maupun laporan yang sekarang.

import { useCallback, useEffect, useRef, useState } from "react";
import { formatRupiah, todayLocalKey } from "@/lib/dummy";
import { useData } from "@/store/data";
import { supabase, isSupabaseReady } from "@/lib/supabase";
import { humanizeError } from "@/lib/errors";
import { fetchAllPages } from "@/lib/tx-range";
import { compressImageToDataUrl } from "@/lib/photo";
import {
  PURCHASE_CATEGORIES,
  PURCHASE_COLUMNS,
  PURCHASE_UNITS,
  parseQty,
  purchasesByCategory,
  toPurchase,
  validatePurchase,
  type Purchase,
} from "@/lib/purchases";
import { Icon } from "@/components/icons";

const ALL = "semua";
const GENERAL = "umum";

export default function PurchasingPage() {
  const stores = useData((s) => s.stores);
  const vendors = useData((s) => s.vendors);
  const storeName = (id: string | null) => (id ? stores.find((t) => t.id === id)?.name ?? "—" : "Umum");

  // form
  const [date, setDate] = useState(todayLocalKey());
  const [storeForm, setStoreForm] = useState("");
  const [category, setCategory] = useState<string>(PURCHASE_CATEGORIES[0]);
  const [supplier, setSupplier] = useState("");
  const [item, setItem] = useState("");
  const [qty, setQty] = useState("1");
  const [unit, setUnit] = useState<string>(PURCHASE_UNITS[0]);
  const [price, setPrice] = useState("");
  const [note, setNote] = useState("");
  const [photo, setPhoto] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const busyRef = useRef(false);
  const [err, setErr] = useState<string | null>(null);
  const [msg, setMsg] = useState<string | null>(null);

  // daftar
  const [from, setFrom] = useState(todayLocalKey().slice(0, 7) + "-01");
  const [to, setTo] = useState(todayLocalKey());
  const [storeSel, setStoreSel] = useState(ALL);
  const [rows, setRows] = useState<Purchase[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [viewPhoto, setViewPhoto] = useState<string | null>(null);
  const reqRef = useRef(0);

  const load = useCallback(async () => {
    const req = ++reqRef.current;
    setLoading(true);
    setLoadError(null);
    try {
      if (!isSupabaseReady) throw new Error("Purchasing butuh koneksi ke server.");
      const data = await fetchAllPages<{ id: string }>((offset, limit) => {
        let q = supabase.from("purchases").select(PURCHASE_COLUMNS, { count: "exact" });
        if (from) q = q.gte("date", from);
        if (to) q = q.lte("date", to);
        if (storeSel === GENERAL) q = q.is("store_id", null);
        else if (storeSel !== ALL) q = q.eq("store_id", storeSel);
        return q
          .order("date", { ascending: false })
          .order("created_at", { ascending: false })
          .order("id")
          .range(offset, offset + limit - 1);
      });
      if (req === reqRef.current) setRows(data.map(toPurchase));
    } catch (e) {
      if (req === reqRef.current) {
        setRows([]);
        setLoadError(humanizeError(e, { action: "memuat purchasing" }));
      }
    } finally {
      if (req === reqRef.current) setLoading(false);
    }
  }, [from, to, storeSel]);

  useEffect(() => { void load(); }, [load]);

  const qtyNum = parseQty(qty);
  const priceNum = Number(price) || 0;
  const total = rows.reduce((s, p) => s + p.total, 0);
  const byCat = purchasesByCategory(rows);

  async function submit() {
    if (busyRef.current) return; // cegah klik ganda = catatan dobel
    setErr(null);
    setMsg(null);
    const invalid = validatePurchase({ date, item, qty: qtyNum, unitPrice: priceNum });
    if (invalid) return setErr(invalid);
    busyRef.current = true;
    setBusy(true);
    try {
      const { data, error } = await supabase
        .from("purchases")
        .insert([{
          store_id: storeForm || null,
          date,
          category,
          item: item.trim(),
          supplier: supplier.trim() || null,
          qty: qtyNum,
          unit,
          unit_price: priceNum,
          note: note.trim() || null,
          photo_url: photo,
        }])
        .select(PURCHASE_COLUMNS)
        .single();
      if (error) throw error;
      const saved = toPurchase(data);
      setMsg(`Tersimpan: ${saved.item} · ${formatRupiah(saved.total)}`);
      // tanggal, toko, kategori, supplier dipertahankan: satu nota belanja biasanya beberapa barang
      setItem("");
      setQty("1");
      setPrice("");
      setNote("");
      setPhoto(null);
      void load();
    } catch (e) {
      setErr(humanizeError(e, { action: "menyimpan purchasing" }));
    } finally {
      busyRef.current = false;
      setBusy(false);
    }
  }

  async function del(p: Purchase) {
    if (!confirm(`Hapus "${p.item}" (${formatRupiah(p.total)})? Tidak bisa dikembalikan.`)) return;
    const { error } = await supabase.from("purchases").delete().eq("id", p.id);
    if (error) return setLoadError(humanizeError(error, { action: "menghapus purchasing" }));
    void load();
  }

  async function openPhoto(id: string) {
    const { data, error } = await supabase.from("purchases").select("photo_url").eq("id", id).single();
    if (error || !data?.photo_url) return setLoadError("Foto nota gagal dimuat.");
    setViewPhoto(data.photo_url);
  }

  return (
    <div className="mx-auto max-w-3xl">
      <h1 className="mb-1 text-xl font-extrabold text-ink">Purchasing</h1>
      <p className="mb-4 text-sm text-gray-600">
        Catatan belanja: kulakan, kain, dan lainnya. Tidak mengubah stok dan belum masuk Laporan.
      </p>

      <div className="card card-pad mb-4">
        <div className="mb-3 grid grid-cols-2 gap-3 sm:grid-cols-3">
          <Field label="Tanggal">
            <input type="date" value={date} onChange={(e) => setDate(e.target.value)} className="input" />
          </Field>
          <Field label="Toko">
            <select value={storeForm} onChange={(e) => setStoreForm(e.target.value)} className="input">
              <option value="">Umum / gabungan</option>
              {stores.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
            </select>
          </Field>
          <Field label="Kategori">
            <select value={category} onChange={(e) => setCategory(e.target.value)} className="input">
              {PURCHASE_CATEGORIES.map((c) => <option key={c} value={c}>{c}</option>)}
            </select>
          </Field>
          <Field label="Supplier (opsional)">
            <input value={supplier} onChange={(e) => setSupplier(e.target.value)} list="purchasing-supplier" className="input" placeholder="cth: Bu Tini" />
            <datalist id="purchasing-supplier">
              {vendors.filter((v) => v.active).map((v) => <option key={v.id} value={v.name} />)}
            </datalist>
          </Field>
          <div className="col-span-2">
            <Field label="Barang">
              <input value={item} onChange={(e) => setItem(e.target.value)} className="input" placeholder="cth: kain brokat merah" />
            </Field>
          </div>
          <Field label="Jumlah">
            <input value={qty} onChange={(e) => setQty(e.target.value)} inputMode="decimal" className="input tnum" />
          </Field>
          <Field label="Satuan">
            <select value={unit} onChange={(e) => setUnit(e.target.value)} className="input">
              {PURCHASE_UNITS.map((u) => <option key={u} value={u}>{u}</option>)}
            </select>
          </Field>
          <Field label="Harga satuan (Rp)">
            <input type="number" min={0} value={price} onChange={(e) => setPrice(e.target.value)} className="input tnum" placeholder="cth: 85000" />
          </Field>
        </div>
        <Field label="Catatan (opsional)">
          <input value={note} onChange={(e) => setNote(e.target.value)} className="input" />
        </Field>
        <div className="my-3 flex flex-wrap items-center gap-3 text-sm">
          <span className="text-olive">
            Total: <b className="tnum text-ink">{formatRupiah(Math.round(qtyNum * priceNum))}</b>
          </span>
          <span className="ml-auto flex items-center gap-2">
            <label className="btn-ghost cursor-pointer text-xs">
              <Icon name="camera" size={14} /> {photo ? "Foto siap ✓" : "Foto nota (opsional)"}
              <input
                type="file"
                accept="image/*"
                className="hidden"
                onChange={async (e) => {
                  const f = e.target.files?.[0];
                  e.target.value = "";
                  if (!f) return;
                  try {
                    setPhoto(await compressImageToDataUrl(f));
                  } catch {
                    setErr("Gagal memproses foto.");
                  }
                }}
              />
            </label>
            {photo && (
              <button onClick={() => setPhoto(null)} className="text-xs text-danger" aria-label="Hapus foto">
                <Icon name="close" size={14} />
              </button>
            )}
          </span>
        </div>
        <button onClick={submit} disabled={busy} className="btn-primary w-full">
          {busy ? "Menyimpan…" : "Simpan"}
        </button>
        {err && <p role="alert" className="mt-2 text-xs font-semibold text-danger">{err}</p>}
        {msg && <p role="status" className="mt-2 text-xs font-semibold text-success">{msg}</p>}
      </div>

      <div className="card card-pad mb-4">
        <div className="flex flex-wrap items-end gap-3 text-sm">
          <Field label="Dari">
            <input type="date" value={from} onChange={(e) => setFrom(e.target.value)} className="input" />
          </Field>
          <Field label="Sampai">
            <input type="date" value={to} onChange={(e) => setTo(e.target.value)} className="input" />
          </Field>
          <Field label="Toko">
            <select value={storeSel} onChange={(e) => setStoreSel(e.target.value)} className="input">
              <option value={ALL}>Semua</option>
              <option value={GENERAL}>Umum</option>
              {stores.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
            </select>
          </Field>
          <div className="ml-auto text-right">
            <div className="text-xs text-gray-600">Total belanja</div>
            <div className="text-lg font-extrabold text-ink tnum">{loading || loadError ? "—" : formatRupiah(total)}</div>
          </div>
        </div>
        {!loading && byCat.length > 0 && (
          <div className="mt-2 flex flex-wrap gap-x-4 gap-y-0.5 text-xs text-gray-600">
            {byCat.map(([c, v]) => (
              <span key={c}>{c}: <b className="tnum text-ink">{formatRupiah(v)}</b></span>
            ))}
          </div>
        )}
      </div>

      <div className="card">
        {loadError ? (
          <div role="alert" className="flex flex-wrap items-center justify-between gap-2 p-5 text-sm text-danger">
            <span>{loadError}</span>
            <button onClick={() => void load()} className="btn-ghost text-xs">Coba lagi</button>
          </div>
        ) : loading ? (
          <p className="p-5 text-sm text-gray-600">Memuat purchasing…</p>
        ) : rows.length === 0 ? (
          <p className="p-5 text-sm text-gray-600">Belum ada belanja pada periode ini.</p>
        ) : (
          rows.map((p) => (
            <div key={p.id} className="flex items-center gap-3 border-b border-black/5 p-3 last:border-0">
              <div className="min-w-0 flex-1">
                <div className="text-sm font-semibold text-ink">{p.item}</div>
                <div className="text-xs text-gray-600">
                  {[p.date, p.category, p.supplier, storeName(p.storeId)].filter(Boolean).join(" · ")}
                </div>
                <div className="text-xs text-gray-600 tnum">
                  {p.qty.toLocaleString("id-ID")} {p.unit} × {formatRupiah(p.unitPrice)}
                  {p.note ? ` · ${p.note}` : ""}
                </div>
              </div>
              <b className="tnum shrink-0 text-sm text-ink">{formatRupiah(p.total)}</b>
              {p.hasPhoto && (
                <button onClick={() => void openPhoto(p.id)} className="shrink-0 rounded-full bg-black/5 p-2 text-gray-600" aria-label="Lihat foto nota" title="Lihat foto nota">
                  <Icon name="photo" size={16} />
                </button>
              )}
              <button
                onClick={() => void del(p)}
                className="shrink-0 rounded-full bg-black/5 p-2 text-gray-600 hover:bg-danger/10 hover:text-danger"
                aria-label={`Hapus ${p.item}`}
              >
                <Icon name="trash" size={14} />
              </button>
            </div>
          ))
        )}
      </div>

      {viewPhoto && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4" onClick={() => setViewPhoto(null)}>
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src={viewPhoto} alt="Foto nota belanja" className="max-h-full max-w-full rounded-2xl" />
        </div>
      )}
    </div>
  );
}

function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <label className="block text-sm">
      <span className="mb-1 block text-olive">{label}</span>
      {children}
    </label>
  );
}
