-- "Sale recorded" notifications are off unless a person switches them on (Settings → Notifications).
-- On by default they sent every owner and manager one notification per POS sale: 88,884 on staging
-- (about 475 a day), 88,847 never opened, burying the notifications that need action.
-- Existing preferences are switched off too: everyone had the old default, and turning it back on is
-- one switch. Unread "sale recorded" notifications are marked read; nothing is deleted.

ALTER TABLE public.notification_preferences ALTER COLUMN notify_sale_recorded SET DEFAULT false;
UPDATE public.notification_preferences SET notify_sale_recorded = false, updated_at = now() WHERE notify_sale_recorded;
UPDATE public.in_app_notifications SET is_read = true, read_at = now() WHERE action_type = 'sale_recorded' AND NOT is_read;

CREATE OR REPLACE FUNCTION public.notify_managers_on_sale()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_recipient RECORD;
  v_title text;
  v_message text;
  v_currency text := '﷼';
  v_tenant_id uuid;
  v_branch_name text;
  v_branch_code text;
  v_branch_label text;
  v_branch_inclusive boolean := true;
  v_gross numeric;
BEGIN
  SELECT r.tenant_id INTO v_tenant_id
  FROM public.restaurants r
  WHERE r.id = NEW.restaurant_id;

  IF v_tenant_id IS NULL THEN
    RETURN NEW;
  END IF;

  IF NEW.branch_id IS NOT NULL THEN
    SELECT b.name, b.code, COALESCE(b.prices_vat_inclusive, true)
      INTO v_branch_name, v_branch_code, v_branch_inclusive
    FROM public.branches b
    WHERE b.id = NEW.branch_id;
  END IF;

  v_branch_label := COALESCE(v_branch_name, 'Unassigned branch');

  -- sales_transactions.total is ALWAYS the VAT-inclusive gross the guest paid,
  -- in both pricing modes (inclusive branches back VAT out of the listed
  -- price before saving; exclusive branches add it on top). It must never be
  -- re-derived from subtotal - that strips VAT off correctly-saved rows.
  v_gross := COALESCE(NEW.total, 0);

  v_title := 'New sale recorded • ' || v_branch_label;
  v_message := format(
    '%s %s (incl. VAT) via %s%s',
    v_currency,
    to_char(v_gross, 'FM999,999,990.00'),
    NEW.payment_method,
    CASE WHEN NEW.receipt_number IS NOT NULL
         THEN ' • #' || NEW.receipt_number
         ELSE '' END
  );

  FOR v_recipient IN
    SELECT DISTINCT ur.user_id
    FROM public.user_roles ur
    WHERE ur.restaurant_id = NEW.restaurant_id
      AND ur.role IN ('owner','manager')
      AND COALESCE(
        (SELECT np.notify_sale_recorded AND np.in_app_enabled
           FROM public.notification_preferences np
          WHERE np.user_id = ur.user_id
            AND np.tenant_id = v_tenant_id
          LIMIT 1),
        false
      ) = true
      AND (
        NEW.branch_id IS NULL
        OR NOT EXISTS (
          SELECT 1 FROM public.staff s
          WHERE s.user_id = ur.user_id
            AND s.restaurant_id = NEW.restaurant_id
            AND s.is_active = true
            AND s.assigned_branch_id IS NOT NULL
            AND s.assigned_branch_id <> NEW.branch_id
        )
      )
  LOOP
    BEGIN
      INSERT INTO public.in_app_notifications
        (user_id, tenant_id, title, message, action_type, entity_type, entity_id, metadata)
      VALUES (
        v_recipient.user_id,
        v_tenant_id,
        v_title,
        v_message,
        'sale_recorded',
        'sales_transaction',
        NEW.id,
        jsonb_build_object(
          'total', v_gross,
          'subtotal', NEW.subtotal,
          'tax', NEW.tax,
          'prices_vat_inclusive', COALESCE(v_branch_inclusive, true),
          'payment_method', NEW.payment_method,
          'receipt_number', NEW.receipt_number,
          'shift_id', NEW.shift_id,
          'is_delivery', NEW.is_delivery,
          'branch_id', NEW.branch_id,
          'branch_name', v_branch_name,
          'branch_code', v_branch_code
        )
      );
    EXCEPTION WHEN foreign_key_violation OR others THEN
      NULL;
    END;
  END LOOP;

  RETURN NEW;
END;
$function$;
