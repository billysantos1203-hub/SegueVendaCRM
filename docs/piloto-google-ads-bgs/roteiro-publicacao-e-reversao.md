# Roteiro de Publicação, Teste no Jalin Karkei e Reversão — Piloto Google Ads (BGS)

## 1. Diagnóstico de Visibilidade no Jalin Karkei

| Verificação | Status | Evidência / Observação |
|---|---|---|
| Token externo da `BGS Marketing` usando `/api/mcp` | **Verificado na VPS** | Tabela `api_tokens` contém token **`Chat GPT`** (`5e504d38-b222-4f61-ac69-f8a909f6f549`, org `7d136748-b13c-480e-86f3-6036e9855521`, escopos `mcp:read`, `mcp:write`, `role:manager`, `role:admin`), com 13 registros de `mcp.tool_called` no `api_audit_log`. |
| Conector MCP expõe e permite chamar tools `apenasHumano: true` | **Verificado no código e no banco** | `createMcpServer` (`lib/mcp/server.ts`) registra todas as tools sem filtrar `apenasHumano` (o filtro vive apenas no turno interno de WhatsApp em `lib/ai/runtime/tools.ts`). O próprio token `Chat GPT` já chamou `crm_list_ai_agents`, `crm_save_ai_agent_draft` e `crm_set_automation_rule_active` (`apenasHumano: true`). |
| OAuth / Developer Token para leitura + `validateOnly` em Cleber (`3842554719`) | **Verificado na VPS** | `googleAds:search`, `campaignCriteria:mutate` (`validateOnly=true`) e `googleAds:mutate` (`validateOnly=true`) retornaram HTTP 200 `{}` com as credenciais do SegueVenda. |
| Se o agente **Jalin Karkei** na UI do ChatGPT aponta para esse conector MCP exato (ou para Actions) e se atualiza a lista de tools | **Somente pós-publicação** | O nome `Jalin Karkei` mora no ChatGPT (fora do banco do SegueVenda); `mcp_oauth_clientes` está vazia hoje, indicando uso de token `dsk_...` manual. Só após publicar o novo build e atualizar/recarregar o conector no ChatGPT é possível confirmar a chamada real partindo do Jalin. |

---

## 2. Pré-requisitos e Ordem Exata de Publicação

> **Regra de ouro desta fase:** publicar inicialmente com `GOOGLE_ADS_PILOT_LIVE_EXECUTION_ENABLED=false`, permitindo apenas leitura, geração de propostas (`validateOnly`) e `dry_run: true`, sem nenhuma gravação real no Google Ads.

### Passo 1 — Backup preventivo do banco do SegueVenda
Na VPS (`vps-bgs`), antes de alterar banco ou código:
```bash
cd /opt/DeskcommCRM && bash hostgator-setup-kit/backup.sh
```

### Passo 2 — Aplicar a migration `9642`
Aplicar [20261218120000_9642_piloto_google_ads_planos.sql](../../supabase/migrations/20261218120000_9642_piloto_google_ads_planos.sql) no PostgreSQL do SegueVenda (`deskcommcrm-supabase-db-1`, banco `postgres`), criando `public.google_ads_change_plans` com RLS fechado para `service_role`. Validar em seguida:
```sql
SELECT to_regclass('public.google_ads_change_plans');
```

### Passo 3 — Configurar variáveis no `/opt/DeskcommCRM/.env` (admissão por organização no banco)
Após aplicar a migration `9643`, a admissão de contas e organizações vive em `public.google_ads_reporting_accounts.agent_access_enabled` (gerenciada em `/app/ads/google?aba=planos`), sem precisar editar `.env` ou reiniciar containers ao conectar uma conta nova:
```env
GOOGLE_ADS_PILOT_ALLOWED_ORG_IDS=
GOOGLE_ADS_PILOT_ALLOWED_CUSTOMERS=
GOOGLE_ADS_PILOT_LIVE_EXECUTION_ENABLED=true
GOOGLE_ADS_PILOT_LIVE_EXECUTION_CUSTOMERS=
```
*(As listas `ALLOWED_ORG_IDS`, `ALLOWED_CUSTOMERS` e `LIVE_EXECUTION_CUSTOMERS` seguem existindo apenas como tetos opcionais de emergência; vazias, valem todas as contas expressamente admitidas na organização autenticada. Para suspender toda escrita real de uma vez, defina `GOOGLE_ADS_PILOT_LIVE_EXECUTION_ENABLED=false`.)*

### Passo 4 — Publicar e subir a imagem da branch `feat/google-ads-pilot-bgs`
1. Integrar/publicar a branch `feat/google-ads-pilot-bgs` no fluxo de build do fork (`SegueVendaCRM`) e aguardar a imagem Linux/AMD64 (ou build controlado via `update.sh`).
2. Confirmar saúde dos containers (`deskcommcrm-app-1`, `deskcommcrm-worker-1`, `deskcommcrm-scheduler-1`, `deskcommcrm-supabase-db-1`) e ausência de erros no boot (`lib/env.ts`).

### Passo 5 — Atualizar instruções e conector do Jalin Karkei no ChatGPT
1. Colar as instruções de [chatgpt-agent-instructions.md](./chatgpt-agent-instructions.md) no Jalin Karkei.
2. No conector MCP (`https://crm.seguevenda.app.br/api/mcp`) — ou no schema OpenAPI se usar Actions — atualizar/recarregar as ferramentas para carregar as 5 tools `crm_google_ads_*`.

---

## 3. Roteiro de Teste Controlado no Jalin Karkei (Pós-Publicação)

Execute exatamente nesta ordem no chat do Jalin:

1. **Listar contas:**
   - Prompt: *"Liste minhas contas Google Ads autorizadas no SegueVenda."*
   - Esperado: chama `crm_google_ads_list_accounts`, retorna **apenas** `3842554719` (`Cleber Naylor`, MCC `8824067650`, `allowlist_ativa: true`).
2. **Ler relatório comparativo:**
   - Prompt: *"Gere o relatório completo dos últimos 7 dias completos vs 7 anteriores do Cleber Naylor (384-255-4719), separando campanhas, palavras-chave, termos de pesquisa e ações que compõem o CPA."*
   - Esperado: chama `crm_google_ads_get_report`, retorna dados reais no fuso `America/Sao_Paulo`, `CPA = "—"` onde houver `0` conversões e `Contato - Whatsapp` identificada como ação que compõe o CPA.
3. **Gerar uma proposta validada sem gravar:**
   - Prompt: *"Gere uma proposta (sem aplicar) para adicionar a negativa exata `[jurisbrasil]` na campanha 23828877112 pelo motivo 'portal de terceiros sem intenção de contratação'."*
   - Esperado: chama `crm_google_ads_propose_changes`, retorna `plan_id`, `plan_hash`, `review_reference` (`PLANO-...`), `google_validation.validate_only = true / ok = true`, `execution_mode_available = "dry_run_only"`.
4. **Rodar `dry_run` e validar bloqueio de gravação real:**
   - Prompt: *"Execute esse plano apenas em dry_run=true."*
   - Esperado: chama `crm_google_ads_execute_plan` (`dry_run: true`), retorna `status = "dry_run_ok"`, `live_execution_enabled = false`, `applied_operations_count = 0`.
   - Teste negativo opcional de segurança: tentar `dry_run: false` deve retornar recusa `live_execution_blocked` / `human_approval_required` sem tocar no Google Ads.
5. **Confirmar trilha no servidor:** verificar no `api_audit_log` que apareceram as chamadas `mcp.tool_called` e `google_ads.plan_proposed` sem nenhuma linha `google_ads.plan_executed` real.

---

## 4. Roteiro de Reversão (Rollback Seguro)

### Reversão Nível 1 — Bloqueio imediato sem restart longo ou perda de dados
Se quiser desativar imediatamente qualquer acesso do piloto pelo `.env` e recriar só o container app:
```env
GOOGLE_ADS_PILOT_ALLOWED_ORG_IDS=
GOOGLE_ADS_PILOT_ALLOWED_CUSTOMERS=
GOOGLE_ADS_PILOT_LIVE_EXECUTION_ENABLED=false
GOOGLE_ADS_PILOT_LIVE_EXECUTION_CUSTOMERS=
```
Com essas variáveis vazias, o piloto entra em modo fail-closed (`403`) em todas as rotas/tools do Google Ads.

### Reversão Nível 2 — Rollback da imagem do SegueVenda para a release anterior (`1.134.5`)
1. Voltar a tag da imagem no `.env` / compose do `/opt/DeskcommCRM` para `1.134.5` (ou checkout na tag anterior `v1.134.4`).
2. Subir os containers da versão anterior e confirmar `healthy` em `deskcommcrm-app-1` e `deskcommcrm-worker-1`.
3. Remover as 3 linhas `GOOGLE_ADS_PILOT_*` do `.env` se desejar voltar ao estado exato pré-piloto.

### Reversão Nível 3 — Reversão do schema de banco (somente se necessário)
A tabela `public.google_ads_change_plans` é isolada (nenhuma tabela existente depende dela). Caso queira removê-la após o rollback da aplicação:
```sql
DROP TABLE IF EXISTS public.google_ads_change_plans;
NOTIFY pgrst, 'reload schema';
```
*(Se já houver planos históricos registrados por auditoria, prefira manter a tabela ou fazer dump antes do `DROP`.)*
