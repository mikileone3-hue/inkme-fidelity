alter table public.notification_logs
  add column if not exists title text,
  add column if not exists body text;

comment on column public.notification_logs.title is
  'Titolo della notifica push inviata al cliente.';
comment on column public.notification_logs.body is
  'Corpo della notifica push inviata al cliente.';
