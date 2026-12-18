-- manifest: Adiciona admissao explicita por organizacao (agent_access_enabled) em google_ads_reporting_accounts para habilitar leitura, propostas e execucao pos-aprovacao sem IDs fixos no .env, preservando fail-closed para contas novas e backfill das 4 contas BGS ja autorizadas.

alter table public.google_ads_reporting_accounts
  add column if not exists agent_access_enabled boolean not null default false,
  add column if not exists agent_admitted_by_user_id uuid references auth.users(id) on delete set null,
  add column if not exists agent_admitted_at timestamptz,
  add column if not exists updated_at timestamptz not null default now();

create index if not exists google_ads_reporting_accounts_org_admitted_idx
  on public.google_ads_reporting_accounts (organization_id, customer_id)
  where agent_access_enabled = true;

drop trigger if exists trg_google_ads_reporting_accounts_updated_at on public.google_ads_reporting_accounts;
create trigger trg_google_ads_reporting_accounts_updated_at
  before update on public.google_ads_reporting_accounts
  for each row execute function public.fn_set_updated_at();

-- Backfill das 4 contas BGS Marketing ja expressamente autorizadas no piloto.
update public.google_ads_reporting_accounts
   set agent_access_enabled = true,
       agent_admitted_at = coalesce(agent_admitted_at, now())
 where organization_id = '7d136748-b13c-480e-86f3-6036e9855521'
   and customer_id in ('3842554719', '5348458921', '6815667519', '6016264388');

notify pgrst, 'reload schema';
