-- manifest: Guarda autorizacoes OAuth de contas gerente (MCC) do Google Ads por organizacao para listar clientes vinculados e admitir contas selecionadas em lote sem repetir o login do Google.

create table if not exists public.google_ads_mcc_connections (
  organization_id uuid not null references public.organizations(id) on delete cascade,
  mcc_customer_id text not null check (mcc_customer_id ~ '^[0-9]{10}$'),
  label text not null check (char_length(btrim(label)) between 1 and 80),
  refresh_token_encrypted bytea not null,
  connected_by_user_id uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  primary key (organization_id, mcc_customer_id)
);

alter table public.google_ads_mcc_connections enable row level security;
revoke all privileges on table public.google_ads_mcc_connections from public, anon, authenticated;
grant select, insert, update, delete on table public.google_ads_mcc_connections to service_role;

drop trigger if exists trg_google_ads_mcc_connections_updated_at on public.google_ads_mcc_connections;
create trigger trg_google_ads_mcc_connections_updated_at
  before update on public.google_ads_mcc_connections
  for each row execute function public.fn_set_updated_at();

-- Proveniencia da autorizacao: contas admitidas em lote via MCC guardam o ID da MCC de origem
-- para que desconectar a MCC revogue imediatamente o acesso e a credencial copiada dessas contas,
-- preservando integralmente conexoes individuais (source_mcc_customer_id IS NULL).
alter table public.google_ads_reporting_accounts
  add column if not exists source_mcc_customer_id text
    check (source_mcc_customer_id is null or source_mcc_customer_id ~ '^[0-9]{10}$');

create index if not exists google_ads_reporting_accounts_org_source_mcc_idx
  on public.google_ads_reporting_accounts (organization_id, source_mcc_customer_id)
  where source_mcc_customer_id is not null;

notify pgrst, 'reload schema';
