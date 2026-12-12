-- A portion an item isn't sold in must not be free.
-- The portion price columns are NOT NULL DEFAULT 0, but resolve_menu_item_price only fell back to the
-- regular price when the portion price was NULL. A direct call to public_create_online_order (open to
-- logged-out visitors) with variant 'half' on an item with no half price created an order for 0.00.
-- 0 now means "not sold in this portion", as on the POS (server/src/modules/pos/pricing.ts) and in
-- guest_create_order: the regular price applies. An item with no price above 0 can't be ordered online.

CREATE OR REPLACE FUNCTION public.resolve_menu_item_price(_restaurant_id uuid, _menu_item_id uuid, _variant text DEFAULT NULL::text)
 RETURNS numeric
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  mi public.menu_items%ROWTYPE;
  v text := lower(coalesce(_variant, ''));
  p numeric;
BEGIN
  SELECT * INTO mi FROM public.menu_items
  WHERE id = _menu_item_id AND restaurant_id = _restaurant_id AND is_active = true;

  IF NOT FOUND THEN
    RETURN NULL;
  END IF;

  p := CASE v
    WHEN 'quarter' THEN mi.quarter_price
    WHEN 'half' THEN mi.half_price
    WHEN 'full' THEN mi.full_price
  END;

  p := round(COALESCE(
    NULLIF(p, 0), NULLIF(mi.selling_price, 0), NULLIF(mi.full_price, 0), NULLIF(mi.half_price, 0), NULLIF(mi.quarter_price, 0)
  ), 2);
  IF p IS NULL OR p <= 0 THEN
    RETURN NULL;
  END IF;
  RETURN p;
END;
$function$;
