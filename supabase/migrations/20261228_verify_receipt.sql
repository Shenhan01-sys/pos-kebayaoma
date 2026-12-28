-- 2026-12-28: QR "Scan untuk verifikasi resmi" di nota dibuka pelanggan tanpa login.
-- Tabel transaksi tetap tertutup RLS; fungsi ini hanya mengembalikan SATU nota untuk UUID yang persis
-- (acak, hanya ada di QR) dan hanya kolom yang aman untuk pelanggan.
-- Sengaja TIDAK disertakan: harga modal, nama/telepon pelanggan, kasir, foto bukti, qris_ref.
create or replace function public.verify_receipt(p_id uuid)
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select jsonb_build_object(
    'number', t.number,
    'created_at', t.created_at,
    'store', s.name,
    'kind', t.kind,
    'status', t.status,
    'payment_status', t.payment_status,
    'payment_method', t.payment_method,
    'discount', t.discount,
    'total', t.total,
    'amount_paid', t.amount_paid,
    'items', coalesce((
      select jsonb_agg(jsonb_build_object(
        'name', i.name, 'size', i.size, 'color', i.color, 'quantity', i.quantity, 'total', i.total
      ) order by i.name, i.id)
      from public.transaction_items i
      where i.transaction_id = t.id
    ), '[]'::jsonb)
  )
  from public.transactions t
  left join public.stores s on s.id = t.store_id
  where t.id = p_id;
$$;

revoke all on function public.verify_receipt(uuid) from public;
grant execute on function public.verify_receipt(uuid) to anon, authenticated;
