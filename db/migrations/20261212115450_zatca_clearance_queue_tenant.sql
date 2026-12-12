-- Signed ZATCA invoices could not be saved. This trigger read NEW.tenant_id, but sales_transactions has
-- no tenant_id, so saving the signed XML link on a PENDING sale raised an error. zatca-sign-invoice only
-- logs that, the sale kept no signed XML, and zatca-submit-clearance then had nothing to send.
-- The tenant now comes from the sale's restaurant. A sale with no clearance status counts as not done.

CREATE OR REPLACE FUNCTION public.zatca_sync_clearance_queue()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $function$
DECLARE
  done boolean := COALESCE(NEW.zatca_clearance_status IN ('CLEARED', 'REPORTED', 'CLEARED_SIM'), false);
BEGIN
  IF NEW.zatca_signed_xml_url IS NOT NULL AND NOT done THEN
    INSERT INTO public.zatca_clearance_queue (
      tenant_id, restaurant_id, sales_transaction_id, device_id,
      next_attempt_at, last_status
    )
    SELECT r.tenant_id, NEW.restaurant_id, NEW.id, NEW.zatca_device_id,
           now(), COALESCE(NEW.zatca_clearance_status, 'PENDING')
      FROM public.restaurants r
     WHERE r.id = NEW.restaurant_id
    ON CONFLICT (sales_transaction_id) DO UPDATE
      SET last_status = EXCLUDED.last_status,
          updated_at = now();
  ELSIF done THEN
    DELETE FROM public.zatca_clearance_queue
      WHERE sales_transaction_id = NEW.id;
  END IF;

  RETURN NEW;
END;
$function$;
