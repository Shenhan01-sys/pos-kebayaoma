import { describe, it, expect } from "vitest";
import {
  pagesForRole,
  canAccessPage,
  canSeeProfit,
  canSeeCost,
  canSeeSalesTotals,
  canDeleteProduct,
  canManageStock,
  canManageTransactions,
  isAllStoreRole,
  canManageStaff,
} from "./roles";

describe("E12 RBAC roles", () => {
  it("pagesForRole: superadmin = semua halaman", () => {
    expect(pagesForRole("superadmin")).toContain("/settings");
    expect(pagesForRole("superadmin")).toContain("/staff");
    expect(pagesForRole("superadmin")).toContain("/reports");
    expect(pagesForRole("superadmin").length).toBe(13); // E8: +/expenses · E17: +/sewa · 2026-12-28: +/purchasing
  });

  it("pagesForRole: manager tanpa /staff, /settings, /reports, /purchasing; dengan /inventory (2026-12-28)", () => {
    const p = pagesForRole("manager");
    expect(p).not.toContain("/reports");
    expect(p).not.toContain("/purchasing");
    expect(p).toContain("/inventory");
    expect(p).not.toContain("/staff");
    expect(p).not.toContain("/settings");
  });

  it("pagesForRole: admin = Dashboard/Produk/Transaksi/PettyCash, tanpa Laporan (2026-12-28)", () => {
    expect(pagesForRole("admin")).toEqual(["/", "/products", "/transactions", "/expenses"]);
  });

  it("pagesForRole: kasir = hanya transaksi (2026-12-28)", () => {
    expect(pagesForRole("kasir")).toEqual(["/pos", "/sewa", "/transactions", "/shifts"]);
  });

  it("E17: /sewa untuk superadmin, manager, kasir — bukan admin; role tak dikenal ditolak", () => {
    expect(canAccessPage("superadmin", "/sewa")).toBe(true);
    expect(canAccessPage("manager", "/sewa")).toBe(true);
    expect(canAccessPage("kasir", "/sewa")).toBe(true);
    expect(canAccessPage("admin", "/sewa")).toBe(false);
    expect(canAccessPage(undefined, "/sewa")).toBe(false);
    expect(canAccessPage("hacker" as never, "/sewa")).toBe(false);
  });

  it("fail-closed: role tidak dikenal = tidak ada akses", () => {
    expect(pagesForRole(undefined)).toEqual([]);
    expect(pagesForRole("hacker" as never)).toEqual([]);
    expect(canAccessPage(undefined, "/settings")).toBe(false);
  });

  it("canAccessPage: kasir diblokir /settings, boleh /pos", () => {
    expect(canAccessPage("kasir", "/settings")).toBe(false);
    expect(canAccessPage("kasir", "/pos")).toBe(true);
    expect(canAccessPage("manager", "/settings")).toBe(false);
    expect(canAccessPage("superadmin", "/settings")).toBe(true);
  });

  it("canSeeProfit: hanya superadmin", () => {
    expect(canSeeProfit("superadmin")).toBe(true);
    expect(canSeeProfit("manager")).toBe(false);
    expect(canSeeProfit("admin")).toBe(false);
    expect(canSeeProfit("kasir")).toBe(false);
    expect(canSeeProfit(undefined)).toBe(false);
  });

  it("2026-12-28: modal tidak untuk manager & kasir; total penjualan & hapus produk tidak untuk admin", () => {
    const by = (f: (r: never) => boolean) => ["superadmin", "manager", "admin", "kasir", undefined].map((r) => f(r as never));
    expect(by(canSeeCost)).toEqual([true, false, true, false, false]);
    expect(by((r) => canAccessPage(r, "/purchasing"))).toEqual([true, false, false, false, false]);
    expect(by(canSeeSalesTotals)).toEqual([true, true, false, true, false]);
    expect(by(canDeleteProduct)).toEqual([true, true, false, false, false]);
  });

  it("canManageStock: superadmin + manager saja (paritas RPC can_manage_stock)", () => {
    expect(canManageStock("superadmin")).toBe(true);
    expect(canManageStock("manager")).toBe(true);
    expect(canManageStock("admin")).toBe(false);
    expect(canManageStock("kasir")).toBe(false);
  });

  it("canManageTransactions: superadmin + manager (kasir/admin read-only)", () => {
    expect(canManageTransactions("manager")).toBe(true);
    expect(canManageTransactions("superadmin")).toBe(true);
    expect(canManageTransactions("kasir")).toBe(false);
    expect(canManageTransactions("admin")).toBe(false);
  });

  it("isAllStoreRole & canManageStaff", () => {
    expect(isAllStoreRole("superadmin")).toBe(true);
    expect(isAllStoreRole("manager")).toBe(true);
    expect(isAllStoreRole("admin")).toBe(true);
    expect(isAllStoreRole("kasir")).toBe(false);
    expect(canManageStaff("superadmin")).toBe(true);
    expect(canManageStaff("manager")).toBe(false);
  });
});
