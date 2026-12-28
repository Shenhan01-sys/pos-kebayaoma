-- 2026-12-28 (permintaan Cik Glori): menu Purchasing — catatan belanja (kulakan, kain, apa saja).
-- Khusus superadmin, ditegakkan RLS (bukan hanya disembunyikan di tampilan).
-- Tabel mandiri: TIDAK mengubah stok, modal produk, petty cash, maupun laporan yang sekarang.
create table if not exists public.purchases (
  id uuid primary key default gen_random_uuid(),
  store_id uuid references public.stores(id) on delete restrict, -- null = umum / gabungan
  date date not null,
  category text not null,
  item text not null check (length(btrim(item)) > 0),
  supplier text,
  qty numeric(12,2) not null check (qty > 0),
  unit text not null default 'pcs',
  unit_price numeric(14,2) not null check (unit_price > 0),
  total numeric(16,2) generated always as (round(qty * unit_price, 2)) stored,
  note text,
  photo_url text, -- base64 JPEG (pola foto bukti transaksi); dimuat hanya saat dibuka
  has_photo boolean generated always as (photo_url is not null) stored,
  created_by uuid default auth.uid() references auth.users(id) on delete set null,
  created_at timestamptz not null default now()
);

alter table public.purchases enable row level security;

drop policy if exists "purchases_superadmin" on public.purchases;
create policy "purchases_superadmin" on public.purchases
  for all to authenticated
  using ( public.is_superadmin() )
  with check ( public.is_superadmin() );

revoke all on public.purchases from anon;
grant select, insert, update, delete on public.purchases to authenticated;

create index if not exists purchases_date_idx on public.purchases (date desc);
