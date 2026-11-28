-- Foundora — Stage 5, PR S: the guest's acknowledgement, and the timeline on
-- the guest tracking page
--
-- Additive.
--
-- 1. Acknowledgement. Before sending a report the guest ticks: "I acknowledge
--    that the information I have provided is accurate and understand that the
--    hotel will use my email address to send my report reference number,
--    tracking information and relevant status updates regarding this
--    enquiry." It is a record of what the guest was told (transparency), not
--    marketing consent. Stored on the report: when, and which wording
--    (a short version label kept in src/lib/requests/email.ts). Deleted with
--    the report.
--    record_guest_acknowledgement() is called by the app in the SAME
--    transaction that saved the report, with the reference and the tracking
--    token it just received; it only works once, within 10 minutes of the
--    report, so it can't be used to change anything else.
--
-- 2. Timeline. The guest view (_customer_view) gains "timeline": the report's
--    status changes with their times, and nothing else. No staff names,
--    notes, reasons or internal events; the app turns statuses into the
--    guest wording (Submitted, Under review, Contact required, Matched,
--    Resolved, Closed). No estimates. Everything else in the view is as in
--    migration 016.

alter table public.customer_requests
  add column guest_acknowledged_at        timestamptz,
  add column guest_acknowledgement_version text
    check (guest_acknowledgement_version is null or guest_acknowledgement_version ~ '^[a-z0-9.-]{1,40}$'),
  add constraint customer_requests_ack_pair
    check ((guest_acknowledged_at is null) = (guest_acknowledgement_version is null));
comment on column public.customer_requests.guest_acknowledged_at is
  'When the guest ticked the acknowledgement (how their email will be used) before sending. Not marketing consent.';

create or replace function public.record_guest_acknowledgement(p_reference text, p_token text, p_version text)
returns void
language plpgsql
volatile
security definer
set search_path = public
as $$
declare
  v_version text := lower(trim(coalesce(p_version, '')));
  n integer;
begin
  if v_version !~ '^[a-z0-9.-]{1,40}$' then
    raise exception 'Unknown acknowledgement.' using errcode = '22023';
  end if;
  update public.customer_requests r
     set guest_acknowledged_at = now(), guest_acknowledgement_version = v_version
   where r.reference = upper(trim(coalesce(p_reference, '')))
     and coalesce(p_token, '') ~ '^[0-9a-f]{64}$'
     and r.tracking_token_hash = encode(sha256(convert_to(p_token, 'UTF8')), 'hex')
     and r.guest_acknowledged_at is null
     and r.created_at > now() - interval '10 minutes';
  get diagnostics n = row_count;
  if n <> 1 then
    raise exception 'This report could not be found.' using errcode = 'P0001';
  end if;
end;
$$;
revoke all on function public.record_guest_acknowledgement(text, text, text) from public, authenticated;
grant execute on function public.record_guest_acknowledgement(text, text, text) to anon;

create or replace function public._customer_view(r public.customer_requests)
returns jsonb
language sql
stable
security definer
set search_path = public
as $$
  select jsonb_build_object(
    'reference', r.reference,
    'report_type', r.report_type,
    'hotel_name', (select p.name from public.properties p where p.id = r.property_id),
    'status', r.status,
    'item_name', r.item_name,
    'created_at', r.created_at,
    'updated_at', r.updated_at,
    'can_reply', r.status not in ('rejected', 'resolved'),
    'messages', coalesce((
      select jsonb_agg(jsonb_build_object('sender', m.sender, 'body', m.body, 'created_at', m.created_at) order by m.id)
      from public.request_messages m where m.request_id = r.id), '[]'::jsonb),
    -- Status changes only, oldest first: { status, at }.
    'timeline', coalesce((
      select jsonb_agg(jsonb_build_object('status', e.to_status, 'at', e.created_at) order by e.id)
      from public.request_events e
      where e.request_id = r.id
        and e.to_status is not null
        and (e.from_status is null or e.from_status <> e.to_status)), '[]'::jsonb))
$$;
revoke all on function public._customer_view(public.customer_requests) from public, anon, authenticated;
