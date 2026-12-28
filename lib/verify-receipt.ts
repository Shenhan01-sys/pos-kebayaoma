// lib/verify-receipt.ts — halaman publik /verify/[id] (QR nota). Data dari RPC verify_receipt.

export interface VerifiedReceipt {
  number: string;
  created_at: string;
  store: string | null;
  kind: string;
  status: string;
  payment_status: string;
  payment_method: string;
  discount: number;
  total: number;
  amount_paid: number;
  items: { name: string; size: string | null; color: string | null; quantity: number; total: number }[];
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const isReceiptId = (id: string) => UUID.test(id);

export type VerifyTone = "success" | "warning" | "danger";

/** Status batal/refund diperiksa lebih dulu: payment_status nota batal tetap "paid" di database. */
export function verifyStatus(r: Pick<VerifiedReceipt, "status" | "payment_status">): { title: string; tone: VerifyTone } {
  if (r.status === "cancelled") return { title: "Nota Dibatalkan", tone: "danger" };
  if (r.status === "refunded") return { title: "Nota Sudah Di-refund", tone: "danger" };
  if (r.status === "paid" && r.payment_status === "paid") return { title: "Pembayaran Terverifikasi", tone: "success" };
  if (r.status === "partial" || r.payment_status === "partial") return { title: "Baru Dibayar Sebagian (DP)", tone: "warning" };
  return { title: "Menunggu Pembayaran", tone: "warning" };
}
