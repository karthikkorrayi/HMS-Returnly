-- Foundora — Stage 7, PR T: what happened to each email after Resend accepted it
--
-- Additive.
--
-- Resend calls the website (POST /api/webhooks/resend) when an email is
-- delivered, delayed, bounced, marked as spam or fails. The website checks
-- Resend's signature first (src/lib/resend-webhook.ts) and only then calls
-- record_email_event(). This migration stores the result on the email:
--
--   email_outbox.delivery_status   delivered | delayed | bounced | complained | failed
--                                  (null = accepted by Resend, no news yet)
--   email_outbox.delivery_detail   a short code from Resend (e.g. "Permanent/General"), no addresses
--   email_outbox.delivery_updated_at
--
-- Safe with repeats and odd order: Resend may send the same event twice and
-- events can arrive out of order (a "delayed" after "delivered"). Each
-- delivery id (svix-id) is recorded once (email_webhook_events) and a status
-- never steps back: delayed < delivered < failed/bounced < complained.
-- A bounced address or a spam complaint is added to email_suppressions, so the
-- hotel never emails it again (migration 017 already honours that list).
-- Events for emails this database doesn't know (another environment) are ignored.
-- Everything is deleted with the email, which is deleted with its report.

alter table public.email_outbox
  add column delivery_status     text check (delivery_status in ('delivered', 'delayed', 'bounced', 'complained', 'failed')),
  add column delivery_detail     text check (delivery_detail is null or delivery_detail ~ '^[A-Za-z0-9 _./:-]{1,80}$'),
  add column delivery_updated_at timestamptz;
create index email_outbox_provider_message_idx on public.email_outbox (provider_message_id) where provider_message_id is not null;

create table public.email_webhook_events (
  svix_id     text primary key check (svix_id ~ '^[A-Za-z0-9_-]{1,100}$'),
  outbox_id   bigint not null references public.email_outbox (id) on delete cascade,
  event       text not null check (event ~ '^email\.[a-z_]{1,40}$'),
  received_at timestamptz not null default now()
);
create index email_webhook_events_outbox_idx on public.email_webhook_events (outbox_id);
alter table public.email_webhook_events enable row level security;
revoke all on public.email_webhook_events from public, anon, authenticated;

create or replace function public._delivery_rank(p text)
returns integer
language sql
immutable
as $$
  select case p when 'delayed' then 1 when 'delivered' then 2 when 'failed' then 3 when 'bounced' then 3 when 'complained' then 4 else 0 end
$$;
revoke all on function public._delivery_rank(text) from public, anon, authenticated;

-- Returns: recorded | duplicate | ignored (event we don't track) | unknown (email not in this database)
create or replace function public.record_email_event(p_svix_id text, p_message_id text, p_event text, p_detail text)
returns text
language plpgsql
volatile
security definer
set search_path = public
as $$
declare
  v_status text := case p_event
    when 'email.delivered' then 'delivered'
    when 'email.delivery_delayed' then 'delayed'
    when 'email.bounced' then 'bounced'
    when 'email.complained' then 'complained'
    when 'email.failed' then 'failed'
    else null end;
  v_detail text := nullif(left(regexp_replace(coalesce(p_detail, ''), '[^A-Za-z0-9 _./:-]', '', 'g'), 80), '');
  v_row public.email_outbox;
  n integer;
begin
  if coalesce(p_svix_id, '') !~ '^[A-Za-z0-9_-]{1,100}$' or coalesce(p_event, '') !~ '^email\.[a-z_]{1,40}$'
     or coalesce(p_message_id, '') !~ '^[A-Za-z0-9-]{1,200}$' then
    raise exception 'Bad webhook event.' using errcode = '22023';
  end if;
  select * into v_row from public.email_outbox
   where provider = 'resend' and provider_message_id = p_message_id
   for update;
  if not found then
    return 'unknown';
  end if;
  insert into public.email_webhook_events (svix_id, outbox_id, event) values (p_svix_id, v_row.id, p_event)
  on conflict (svix_id) do nothing;
  get diagnostics n = row_count;
  if n = 0 then
    return 'duplicate';
  end if;
  if v_status is null then
    return 'ignored';
  end if;
  if public._delivery_rank(v_status) >= public._delivery_rank(v_row.delivery_status) then
    update public.email_outbox
       set delivery_status = v_status, delivery_detail = v_detail, delivery_updated_at = now()
     where id = v_row.id;
  end if;
  if v_status in ('bounced', 'complained') then
    insert into public.email_suppressions (email_hash, reason)
    values (encode(sha256(convert_to(v_row.recipient, 'UTF8')), 'hex'), case v_status when 'bounced' then 'bounce' else 'complaint' end)
    on conflict (email_hash) do nothing;
  end if;
  return 'recorded';
end;
$$;
revoke all on function public.record_email_event(text, text, text, text) from public, authenticated;
grant execute on function public.record_email_event(text, text, text, text) to anon;
