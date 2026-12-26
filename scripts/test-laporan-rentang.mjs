// scripts/test-laporan-rentang.mjs — READ-ONLY, tanpa artefak TES-: kueri rentang /reports & /transactions pada DB produksi.
// Memakai fungsi asli lib/tx-range.ts + lib/report-data.ts lalu mencocokkan dengan hitungan server (count exact).
//  L1 jumlah nota termuat == count server  ·  L2 cetak nota lunas + omzet untuk dicocokkan ke SQL
// Jalankan (zona waktu WIB): TZ=Asia/Jakarta node --experimental-strip-types --no-warnings scripts/test-laporan-rentang.mjs
import { readFileSync } from "node:fs";
import { fileURLToPath, pathToFileURL } from "node:url";
import { dirname, join } from "node:path";
import { register } from "node:module";
import { createClient } from "@supabase/supabase-js";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
register(
  "data:text/javascript," +
    encodeURIComponent(`
  const root = ${JSON.stringify(pathToFileURL(root).href + "/")};
  export async function resolve(spec, ctx, next) {
    if (spec.startsWith("@/")) return next(new URL(spec.slice(2) + ".ts", root).href, ctx);
    return next(spec, ctx);
  }`),
  import.meta.url
);
const { fetchAllPages, rangeBounds } = await import("../lib/tx-range.ts");
const { computeReport } = await import("../lib/report-data.ts");
const { mapTransactionRow, mapTransactionItemRow } = await import("../lib/store-mappers.ts");

const env = Object.fromEntries(
  readFileSync(join(root, ".env.local"), "utf8").split(/\r?\n/).filter((l) => /^[A-Z_]+=/.test(l))
    .map((l) => [l.split("=", 1)[0], l.slice(l.indexOf("=") + 1).replace(/^"|"$/g, "")])
);
const db = createClient(env.NEXT_PUBLIC_SUPABASE_URL, env.SUPABASE_SERVICE_ROLE_KEY, { auth: { persistSession: false } });
const MJ = "1079e35a-a918-40ba-9d67-fc345ec37330";

let fail = 0;
for (const [label, from, to, storeId] of [
  ["Laporan MJ 1-25 Des", "2026-12-01", "2026-12-25", MJ],
  ["Transaksi semua toko 10 Nov-10 Des", "2026-11-10", "2026-12-10", null],
  ["Semua waktu, semua toko", "", "", null],
]) {
  const { gte, lt } = rangeBounds({ from, to });
  const scoped = (q) => {
    if (gte) q = q.gte("created_at", gte);
    if (lt) q = q.lt("created_at", lt);
    if (storeId) q = q.eq("store_id", storeId);
    return q;
  };
  const t0 = Date.now();
  const raw = await fetchAllPages((o, l) =>
    scoped(db.from("transactions").select("id, number, store_id, cashier, status, payment_method, payment_status, subtotal, tax, discount, total, kind, created_at, transaction_items (*)", { count: "exact" }))
      .order("created_at", { ascending: false }).order("id", { ascending: false }).range(o, o + l - 1)
  );
  const ms = Date.now() - t0;
  const { count } = await scoped(db.from("transactions").select("id", { count: "exact", head: true }));
  const rows = raw.map((t) => mapTransactionRow(t, t.transaction_items.map(mapTransactionItemRow)));
  const r = computeReport(rows, storeId, from, to);
  const tanpaBarang = rows.filter((t) => t.items.length === 0).length;
  const ok = raw.length === count;
  if (!ok) fail++;
  console.log(`${ok ? "PASS" : "FAIL"}  ${label}: termuat ${raw.length}/${count} nota (${ms} ms) | lunas ${r.count}, omzet ${r.sales} | nota tanpa barang ${tanpaBarang}`);
}
process.exit(fail ? 1 : 0);
