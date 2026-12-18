-- manifest: Cria a tabela google_ads_change_plans para armazenar planos do piloto Google Ads com hash vinculante, referencia de revisao nao autorizante, aprovacao humana verificavel por sessao e rastreio pos-execucao.

create table if not exists public.google_ads_change_plans (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  customer_id text not null check (customer_id ~ '^[0-9]{10}$'),
  login_customer_id text check (login_customer_id is null or login_customer_id ~ '^[0-9]{10}$'),
  plan_hash text not null check (char_length(plan_hash) = 64),
  review_reference text not null check (review_reference ~ '^PLANO-[A-F0-9]{8}$'),
  status text not null check (status in ('proposed', 'approved', 'executed', 'partial_failure', 'failed', 'expired')),
  requires_campaign_activation boolean not null default false,
  requires_spend_confirmation boolean not null default false,
  summary text not null,
  plan_payload jsonb not null,
  execution_result jsonb,
  idempotency_key text,
  created_by_actor jsonb not null,
  human_approved_by_user_id uuid references auth.users(id),
  human_approved_plan_hash text check (human_approved_plan_hash is null or char_length(human_approved_plan_hash) = 64),
  human_approved_spend_reactivation boolean not null default false,
  human_approved_at timestamptz,
  approved_by_actor jsonb,
  approved_at timestamptz,
  executed_at timestamptz,
  expires_at timestamptz not null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists google_ads_change_plans_org_cust_idx
  on public.google_ads_change_plans (organization_id, customer_id, created_at desc);

create unique index if not exists google_ads_change_plans_idempotency_uk
  on public.google_ads_change_plans (organization_id, idempotency_key)
  where idempotency_key is not null;

drop trigger if exists trg_google_ads_change_plans_updated_at on public.google_ads_change_plans;
create trigger trg_google_ads_change_plans_updated_at
  before update on public.google_ads_change_plans
  for each row execute function public.fn_set_updated_at();

-- Tabela acessada apenas via service_role no servidor (mesmo padrão de google_ads_reporting_accounts).
alter table public.google_ads_change_plans enable row level security;
revoke all privileges on table public.google_ads_change_plans from public, anon, authenticated;
grant select, insert, update, delete on table public.google_ads_change_plans to service_role;

notify pgrst, 'reload schema';
