// E12: RBAC 4 role — superadmin / manager / admin / kasir (2026-09-18).
// Sumber keputusan: POSkebaya-Vault 07-Backlog entri E12 + flowchart per role.

import type { Role } from "@/store/data";

export type { Role };

export const ALL_PAGES = [
  "/",
  "/pos",
  "/sewa",
  "/products",
  "/inventory",
  "/customers",
  "/expenses",
  "/purchasing",
  "/staff",
  "/transactions",
  "/shifts",
  "/reports",
  "/settings",
] as const;

const SUPERADMIN_PAGES: string[] = [...ALL_PAGES];
// E17: /sewa = superadmin + manager + kasir (pengembalian & sewa dilayani di kasir); admin tidak (matriks E12).
// 2026-12-28 (keputusan Cik Glori): manager (Putri, Kebaya Oma Monjali) tanpa Laporan dan tanpa harga modal.
// /purchasing = superadmin saja (juga ditegakkan RLS tabel purchases).
const MANAGER_PAGES = ["/", "/pos", "/sewa", "/products", "/inventory", "/customers", "/transactions", "/shifts"];
// E8: petty cash = admin + superadmin (matriks E12) — manager/kasir tidak.
// 2026-12-28 (permintaan Cik Glori): admin input produk (modal + harga jual), TANPA laporan.
const ADMIN_PAGES = ["/", "/products", "/transactions", "/expenses"];
// 2026-12-28 (permintaan Cik Glori): kasir hanya transaksi — kasir, sewa, riwayat hari ini, shift.
const KASIR_PAGES = ["/pos", "/sewa", "/transactions", "/shifts"];

export function pagesForRole(role: Role | undefined | null): string[] {
  switch (role) {
    case "superadmin":
      return SUPERADMIN_PAGES;
    case "manager":
      return MANAGER_PAGES;
    case "admin":
      return ADMIN_PAGES;
    case "kasir":
      return KASIR_PAGES;
    default:
      return []; // role tak dikenal / belum termuat = tidak ada akses (fail-closed)
  }
}

export function canAccessPage(role: Role | undefined | null, href: string): boolean {
  return pagesForRole(role).includes(href);
}

/** Laba/HPP/margin/% untung — superadmin saja (v1 FE-only; v2 column-level RLS = U2). */
export function canSeeProfit(role: Role | undefined | null): boolean {
  return role === "superadmin";
}

/** Harga modal per barang — superadmin + admin (admin mengisinya di form produk). */
export function canSeeCost(role: Role | undefined | null): boolean {
  return role === "superadmin" || role === "admin";
}

/** Total penjualan (dashboard & rekap Transaksi) — admin tidak; kasir perlu rekap hari berjalan untuk tutup kasir. */
export function canSeeSalesTotals(role: Role | undefined | null): boolean {
  return role === "superadmin" || role === "manager" || role === "kasir";
}

/** Hapus produk — admin hanya menambah & mengubah. */
export function canDeleteProduct(role: Role | undefined | null): boolean {
  return role === "superadmin" || role === "manager";
}

/** Tulis stok (restock/adjust/seed) — superadmin + manager (paritas RPC `can_manage_stock`). */
export function canManageStock(role: Role | undefined | null): boolean {
  return role === "superadmin" || role === "manager";
}

/** Batal/refund transaksi — superadmin + manager. */
export function canManageTransactions(role: Role | undefined | null): boolean {
  return role === "superadmin" || role === "manager";
}

/** Switcher toko "Semua" — role lintas-toko (storeId NULL di akun). */
export function isAllStoreRole(role: Role | undefined | null): boolean {
  return role === "superadmin" || role === "manager" || role === "admin";
}

/** Role yang boleh CRUD staff (API guard DB `is_store_admin` = superadmin). */
export function canManageStaff(role: Role | undefined | null): boolean {
  return role === "superadmin";
}

/** Role lintas-toko utk keperluan form staff (store_id NULL diizinkan). */
export const ALL_STORE_ROLES: Role[] = ["superadmin", "manager", "admin"];
