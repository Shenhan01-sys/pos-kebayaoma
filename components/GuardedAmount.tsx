"use client";

import { useState } from "react";

/**
 * Input nominal untuk peran yang tidak boleh melihat modal (kasir).
 * Nilai yang melanggar batas modal TIDAK digeser otomatis ke batasnya (angka modal akan terlihat):
 * nilai itu tidak dipakai, pesan tampil, dan isian kembali ke nilai terakhir yang sah saat ditinggalkan.
 */
export default function GuardedAmount({
  value, isAllowed, onCommit, message, className,
}: {
  value: number;
  isAllowed: (v: number) => boolean;
  onCommit: (v: number) => void;
  message: string;
  className?: string;
}) {
  const [draft, setDraft] = useState<string | null>(null);
  const rejected = draft !== null && draft !== "" && !isAllowed(Number(draft) || 0);
  return (
    <>
      <input
        type="number"
        min={0}
        value={draft ?? value}
        onChange={(e) => {
          const raw = e.target.value;
          setDraft(raw);
          if (raw === "") return;
          const v = Number(raw) || 0;
          if (isAllowed(v)) onCommit(v);
        }}
        onBlur={() => setDraft(null)}
        className={className}
      />
      {rejected && <p className="mt-1 text-xs font-medium text-danger">{message}</p>}
    </>
  );
}
