# Configuração do Piloto Google Ads (BGS) para o Agente Jalin Karkei no ChatGPT

## 1. Interfaces e Visibilidade de `apenasHumano` no MCP

- **Como o agente do ChatGPT já se autentica:** no banco do SegueVenda (`api_tokens` / `api_audit_log`), existe o token `Chat GPT` da organização **`BGS Marketing`** (`7d136748-b13c-480e-86f3-6036e9855521`), com escopos `mcp:read`, `mcp:write`, `role:manager`, `role:admin`, usado em `POST https://crm.seguevenda.app.br/api/mcp`.
- **Por que tools `apenasHumano: true` aparecem para o conector MCP externo:** em [lib/mcp/server.ts](../../lib/mcp/server.ts) (`createMcpServer`), o servidor MCP registra todas as tools de `allTools` filtrando apenas por módulos opcionais desligados e capacidades da organização — **não filtra `apenasHumano`**. Isso já foi comprovado em produção no `api_audit_log` (chamadas anteriores do token `Chat GPT` a `crm_list_ai_agents`, `crm_save_ai_agent_draft` e `crm_set_automation_rule_active`, todas `apenasHumano: true`). `apenasHumano` oculta ferramentas somente no turno do atendente interno de WhatsApp (`lib/ai/runtime/tools.ts`).

## 2. Variáveis de Ambiente Obrigatórias (Fail-Closed)

No `.env` do SegueVenda na VPS:

```env
GOOGLE_ADS_PILOT_ALLOWED_ORG_IDS=7d136748-b13c-480e-86f3-6036e9855521
GOOGLE_ADS_PILOT_ALLOWED_CUSTOMERS=3842554719
GOOGLE_ADS_PILOT_LIVE_EXECUTION_ENABLED=false
```

- Se `GOOGLE_ADS_PILOT_ALLOWED_ORG_IDS` ou `GOOGLE_ADS_PILOT_ALLOWED_CUSTOMERS` faltar ou estiver vazia, **toda leitura e escrita do piloto é recusada (fail-closed)**.
- Enquanto `GOOGLE_ADS_PILOT_LIVE_EXECUTION_ENABLED=false` (padrão seguro na publicação do piloto), o Jalin consegue:
  1. Listar contas (`crm_google_ads_list_accounts`);
  2. Ler relatórios completos (`crm_google_ads_get_report` e `crm_google_ads_weekly_proposal`);
  3. Gerar planos pré-validados com `validateOnly: true` (`crm_google_ads_propose_changes`);
  4. Executar simulação `dry_run: true` (`crm_google_ads_execute_plan`).
- A gravação real (`dry_run: false`) fica bloqueada até você habilitar `GOOGLE_ADS_PILOT_LIVE_EXECUTION_ENABLED=true` **e** aprovar o plano exato (`plan_id` + `plan_hash`) via sessão humana autenticada no SegueVenda (`POST /api/v1/ads/google/plans/{planId}/approve`, que bloqueia tokens Bearer/MCP).

## 3. Fluxo Completo

Consulte o passo a passo operacional em [roteiro-publicacao-e-reversao.md](./roteiro-publicacao-e-reversao.md).
