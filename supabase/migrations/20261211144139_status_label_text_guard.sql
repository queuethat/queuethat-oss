-- #273 security follow-up: a status label ends up in texts through {{status_label}}. Delivery already
-- turns an unsafe label into "your visit" (private.sms_safe_vars), but an owner should be told when
-- saving, and the database should not hold a label the shared sender would never say. The label check
-- now also runs private.sms_text_problem (links, contact details, blocklisted terms).
-- redefines private.valid_status_labels from 20261211140146_status_labels.sql
create or replace function private.valid_status_labels(p_labels jsonb) returns boolean
language sql stable set search_path = '' as $$
  select p_labels is not null and jsonb_typeof(p_labels) = 'object'
    and pg_column_size(p_labels) <= 4096
    and not exists (
      select 1 from jsonb_each(p_labels) s
      where s.key <> all (select e::text from unnest(enum_range(null::api.visit_state)) e)
         or jsonb_typeof(s.value) <> 'object'
         or exists (
           select 1 from jsonb_each(s.value) l
           where l.key <> all (array['en', 'es', 'fr', 'de', 'pt'])
              or jsonb_typeof(l.value) <> 'string'
              or char_length(btrim(l.value #>> '{}')) not between 1 and 40
              -- No template syntax or control characters: the label is dropped into messages.
              or (l.value #>> '{}') ~ '[{}\[\]<>[:cntrl:]]'
              -- The same text rules as an SMS template (links, phone numbers, promo terms): a label
              -- is dropped into texts sent from the shared sender, so it is refused up front.
              or private.sms_text_problem(private.sms_fold(l.value #>> '{}')) is not null
         )
    )
$$;

comment on function private.valid_status_labels(jsonb) is
  'True for an object of visit state -> {language: label}: states from api.visit_state, languages '
  'en/es/fr/de/pt, labels of 1-40 characters without braces, brackets, angle brackets or control characters, '
  'and passing the SMS text rules (no link, phone number, email or blocklisted term).';

-- The check runs on every update of a row, so a label saved before this rule must not block the
-- location's other edits: clear any that fail it. Pre-launch: only templates' own words exist.
update app.locations set status_labels = '{}' where not private.valid_status_labels(status_labels);

notify pgrst, 'reload schema';
