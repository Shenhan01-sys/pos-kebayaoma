-- 2026-12-28 (permintaan Cik Glori): admin boleh input produk baru.
-- Form produk mencatat stok awal lewat adjust_stock, yang sebelumnya hanya untuk superadmin + manager,
-- sehingga produk baru dari admin akan gagal (rollback). Admin HANYA diizinkan untuk stok awal:
-- tipe restock, jumlah positif, dan produk itu baru dibuat (<= 10 menit) dengan stok masih 0.
-- Penyesuaian stok lain tetap superadmin + manager (can_manage_stock tidak diubah).
CREATE OR REPLACE FUNCTION public.adjust_stock(p_product uuid, p_store uuid, p_delta integer, p_type text, p_staff text, p_reason text DEFAULT NULL::text, p_note text DEFAULT NULL::text, p_vendor uuid DEFAULT NULL::uuid, p_unit_cost numeric DEFAULT NULL::numeric)
 RETURNS integer
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
begin
  if coalesce(auth.role(), 'anon') = 'anon' then
    raise exception 'forbidden_role';
  end if;
  if not public.can_manage_stock()
     and not (
       public.has_role('admin')
       and p_type = 'restock'
       and p_delta > 0
       and exists (
         select 1 from public.products p
         where p.id = p_product and p.stock = 0 and p.created_at > now() - interval '10 minutes'
       )
     ) then
    raise exception 'forbidden_role';
  end if;
  if public.my_store_id() is not null
     and not public.is_manager_all()
     and p_store is distinct from public.my_store_id() then
    raise exception 'store_scope';
  end if;
  return public._apply_stock_delta(p_product, p_store, p_delta, p_type, p_staff,
                                   p_reason, p_note, p_vendor, p_unit_cost);
end;
$function$;
