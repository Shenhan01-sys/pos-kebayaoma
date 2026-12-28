import { describe, it, expect } from "vitest";
import { isReceiptId, verifyStatus } from "@/lib/verify-receipt";

describe("verify-receipt", () => {
  it("nota batal/refund tidak pernah tampil terverifikasi walau payment_status paid", () => {
    expect(verifyStatus({ status: "cancelled", payment_status: "paid" })).toEqual({ title: "Nota Dibatalkan", tone: "danger" });
    expect(verifyStatus({ status: "refunded", payment_status: "paid" }).tone).toBe("danger");
  });

  it("lunas, DP, belum bayar", () => {
    expect(verifyStatus({ status: "paid", payment_status: "paid" }).tone).toBe("success");
    // preorder DP di database: status partial, payment_status paid
    expect(verifyStatus({ status: "partial", payment_status: "paid" }).title).toMatch(/DP/);
    expect(verifyStatus({ status: "pending", payment_status: "pending" }).title).toBe("Menunggu Pembayaran");
  });

  it("hanya UUID yang dikirim ke server", () => {
    expect(isReceiptId("00000000-0000-4000-8000-000000000000")).toBe(true);
    expect(["local-123", "", "MJ20261228-001"].some(isReceiptId)).toBe(false);
  });
});
