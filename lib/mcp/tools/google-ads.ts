/**
 * Handlers MCP do piloto Google Ads (carteira BGS).
 *
 * Mantém tokens OAuth exclusivamente na VPS/banco cifrado.
 * Leituras retornam dados estruturados com CPA = "—" quando conversões = 0.
 * Escritas seguem fluxo estrito: propor plano (com validateOnly) -> aprovação explícita -> executar + reconsultar.
 */
import { z } from "zod";

import { gerarPropostaSemanalGoogleAds } from "@/lib/plataformas-de-anuncio/google/otimizacao-semanal";
import {
  listarContasAutorizadasPiloto,
  resolverConexaoAutorizadaPiloto,
} from "@/lib/plataformas-de-anuncio/google/piloto-escopo";
import { executarPlanoGoogleAds, schemaExecutarPlano } from "@/lib/plataformas-de-anuncio/google/piloto-execucao";
import { gerarRelatorioCompletoGoogleAds } from "@/lib/plataformas-de-anuncio/google/piloto-leitura";
import {
  proporPlanoGoogleAds,
  schemaOperacaoPlano,
} from "@/lib/plataformas-de-anuncio/google/piloto-planos";
import { McpAuthError } from "../auth";
import type { McpContext, McpToolDefinition } from "../types";

function atorParaRegistro(ctx: McpContext): Record<string, unknown> {
  return {
    type: ctx.actor.type,
    id: ctx.actor.id,
    role: ctx.role,
    api_token_id: ctx.apiTokenId ?? null,
  };
}

const listAccountsShape = {};

export const crmGoogleAdsListAccounts: McpToolDefinition<typeof listAccountsShape> = {
  name: "crm_google_ads_list_accounts",
  description:
    "Lista as contas Google Ads autorizadas no servidor para esta organização (somente leitura).",
  inputSchema: listAccountsShape,
  category: "read",
  requiresRole: "manager",
  requiresScope: "mcp:read",
  handler: async (_input, ctx) => {
    const res = await listarContasAutorizadasPiloto(ctx.supabase, ctx.organizationId);
    if (!res.ok) {
      const httpStatus = res.falha === "piloto_nao_configurado" || res.falha === "sem_permissao" ? 403 : 422;
      throw new McpAuthError(-32002, httpStatus, res.detalhe, res.falha);
    }
    return {
      contas: res.contas,
      allowlist_ativa: res.allowlist_ativa,
    };
  },
};

const getReportShape = {
  customer_id: z.string().min(10).max(16).describe("Customer ID de 10 dígitos (ex.: 3842554719 ou 384-255-4719)."),
  from: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional().describe("Início YYYY-MM-DD (opcional; padrão últimos 7d completos no fuso da conta)."),
  to: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional().describe("Fim YYYY-MM-DD (opcional)."),
  compare_previous: z.boolean().optional().default(true).describe("Comparar com período anterior equivalente."),
  limite_termos: z.number().int().min(10).max(1000).optional().default(200).describe("Máximo de termos de pesquisa por período."),
};

export const crmGoogleAdsGetReport: McpToolDefinition<typeof getReportShape> = {
  name: "crm_google_ads_get_report",
  description:
    "Lê campanhas, localizações, grupos, anúncios responsivos, palavras-chave, termos de pesquisa e ações de conversão (quais compõem o CPA). PADRÃO: últimos 7d completos vs 7d anteriores no fuso da conta; CPA='—' quando 0 conversões.",
  inputSchema: getReportShape,
  category: "read",
  requiresRole: "manager",
  requiresScope: "mcp:read",
  handler: async (input, ctx) => {
    const conexao = await resolverConexaoAutorizadaPiloto(ctx.supabase, ctx.organizationId, input.customer_id);
    if (!conexao.ok) {
      throw new McpAuthError(-32002, conexao.falha === "sem_permissao" ? 403 : 422, conexao.detalhe, conexao.falha);
    }
    const rel = await gerarRelatorioCompletoGoogleAds(conexao.dados, {
      from: input.from,
      to: input.to,
      compare_previous: input.compare_previous,
      limite_termos: input.limite_termos,
    });
    if (!rel.ok) {
      throw new McpAuthError(-32000, 422, rel.detalhe, rel.falha);
    }
    return rel.dados;
  },
};

const weeklyProposalShape = {
  customer_id: z.string().min(10).max(16).describe("Customer ID autorizado (ex.: 3842554719)."),
  stage_plan: z
    .boolean()
    .optional()
    .default(false)
    .describe("Se true, cria plano pendente com approval_code apenas para negativas claramente fora do serviço (nunca aplica)."),
};

export const crmGoogleAdsWeeklyProposal: McpToolDefinition<typeof weeklyProposalShape> = {
  name: "crm_google_ads_weekly_proposal",
  description:
    "Gera relatório semanal (7d vs 7d anteriores) separando negativas recomendadas (fora do serviço) de termos para revisão (gasto sem conversão vai sempre para revisão). Nunca aplica mudanças.",
  inputSchema: weeklyProposalShape,
  category: "read",
  requiresRole: "manager",
  requiresScope: "mcp:read",
  handler: async (input, ctx) => {
    const res = await gerarPropostaSemanalGoogleAds({
      admin: ctx.supabase,
      organizationId: ctx.organizationId,
      customerId: input.customer_id,
      actor: atorParaRegistro(ctx),
      actorUserId: ctx.actor.type === "user" ? ctx.actor.id : null,
      actorApiTokenId: ctx.apiTokenId ?? null,
      requestId: ctx.requestId,
      stagePlan: input.stage_plan,
    });
    if (!res.ok) {
      throw new McpAuthError(-32000, res.status_http, res.detalhe, res.erro);
    }
    return res.dados;
  },
};

const proposeChangesShape = {
  customer_id: z.string().min(10).max(16).describe("Customer ID autorizado."),
  kind: z
    .enum(["creation", "edit", "status", "negatives", "optimization"])
    .describe("Tipo da mudança. Para 'optimization', informe 'supporting_data'."),
  reason: z.string().min(5).max(1000).describe("Motivo claro da alteração proposta."),
  supporting_data: z
    .record(z.string(), z.unknown())
    .optional()
    .describe("Métricas e fatos que sustentam a recomendação (obrigatório em optimization)."),
  operations: z
    .array(schemaOperacaoPlano)
    .min(1)
    .max(20)
    .describe("Lista de operações: create_search_campaign (nasce PAUSED), edit_campaign, set_status, add_negative_keywords."),
};

export const crmGoogleAdsProposeChanges: McpToolDefinition<typeof proposeChangesShape> = {
  name: "crm_google_ads_propose_changes",
  description:
    "Prepara plano de mudanças no Google Ads (criar campanha PAUSED, editar orçamento/lances/locais/anúncios/palavras, pausar/reativar ou adicionar negativas). Detecta duplicatas/conflitos e reativação que gere gasto, valida via validateOnly sem gravar e retorna plan_id, plan_hash e review_reference (que NÃO autorizam execução).",
  inputSchema: proposeChangesShape,
  category: "write",
  requiresRole: "manager",
  requiresScope: "mcp:write",
  handler: async (input, ctx) => {
    const res = await proporPlanoGoogleAds(
      {
        admin: ctx.supabase,
        organizationId: ctx.organizationId,
        actor: atorParaRegistro(ctx),
        actorUserId: ctx.actor.type === "user" ? ctx.actor.id : null,
        actorApiTokenId: ctx.apiTokenId ?? null,
        requestId: ctx.requestId,
      },
      input,
    );
    if (!res.ok) {
      throw new McpAuthError(-32000, res.status_http, res.detalhe, res.erro);
    }
    return res.dados;
  },
};

const executePlanShape = schemaExecutarPlano.shape;

export const crmGoogleAdsExecutePlan: McpToolDefinition<typeof executePlanShape> = {
  name: "crm_google_ads_execute_plan",
  description:
    "Executa plano do Google Ads em dry_run=true (padrão, somente validação sem gravar). Gravação real (dry_run=false) fica bloqueada até aprovação humana por sessão no SegueVenda vinculada ao plan_hash exato e GOOGLE_ADS_PILOT_LIVE_EXECUTION_ENABLED=true.",
  inputSchema: executePlanShape,
  category: "write",
  requiresRole: "manager",
  requiresScope: "mcp:write",
  handler: async (input, ctx) => {
    const res = await executarPlanoGoogleAds(
      {
        admin: ctx.supabase,
        organizationId: ctx.organizationId,
        actor: atorParaRegistro(ctx),
        actorUserId: ctx.actor.type === "user" ? ctx.actor.id : null,
        actorApiTokenId: ctx.apiTokenId ?? null,
        requestId: ctx.requestId,
      },
      input,
    );
    if (!res.ok) {
      throw new McpAuthError(-32000, res.status_http, res.detalhe, res.erro);
    }
    return res.dados;
  },
};
