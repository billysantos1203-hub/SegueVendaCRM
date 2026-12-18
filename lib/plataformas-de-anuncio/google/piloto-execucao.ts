/**
 * Aprovação humana verificável (sessão autenticada no SegueVenda) e execução
 * segura/idempotente de planos do piloto Google Ads (BGS).
 *
 * Controles rígidos:
 * - O código/referência devolvido na prévia (`review_reference`) NÃO autoriza escrita.
 * - O agente (chamando via Bearer token / MCP) só pode rodar `dry_run: true` até que:
 *   1) um usuário humano autenticado por sessão no SegueVenda aprove exatamente o
 *      `plan_id` + `plan_hash` (e confirme gasto se `requires_spend_confirmation=true`), e
 *   2) `GOOGLE_ADS_PILOT_LIVE_EXECUTION_ENABLED=true` esteja habilitada no servidor.
 * - Escritas reais são idempotentes (`enviarComChave` + replay `deduplicated: true`) e
 *   sempre reconsultam a conta Google Ads após gravar.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import { z } from "zod";

import { audit } from "@/lib/audit";
import { enviarComChave } from "@/lib/mcp/idempotencia-da-ferramenta";

import {
  execucaoRealPilotoHabilitada,
  execucaoRealPilotoHabilitadaParaConta,
  executarGaqlStream,
  executarMutateGoogleAds,
  resolverConexaoAutorizadaPiloto,
  type ConfigEscopoPiloto,
  type DepsTransporteGoogleAds,
} from "./piloto-escopo";

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export const schemaAprovarPlanoHumano = z.object({
  plan_id: z.string().uuid(),
  plan_hash: z.string().trim().length(64),
  confirm_spend_reactivation: z.boolean().optional().default(false),
});

export type AprovarPlanoHumanoInput = z.infer<typeof schemaAprovarPlanoHumano>;

export const schemaExecutarPlano = z.object({
  plan_id: z.string().uuid(),
  plan_hash: z.string().trim().length(64),
  dry_run: z.boolean().optional().default(true),
  confirm_spend_reactivation: z.boolean().optional().default(false),
  idempotency_key: z.string().trim().min(1).max(200).optional(),
});

export type ExecutarPlanoInput = z.infer<typeof schemaExecutarPlano>;

export interface ExecucaoPlanoResultado {
  plan_id: string;
  plan_hash: string;
  review_reference: string;
  dry_run: boolean;
  deduplicated?: boolean;
  live_execution_enabled: boolean;
  human_approval_verified: boolean;
  requires_spend_confirmation: boolean;
  status: "executed" | "partial_failure" | "failed" | "dry_run_ok" | "dry_run_failed";
  customer_id: string;
  applied_operations_count: number;
  partial_errors: string[];
  confirmed_changes: Array<Record<string, unknown>>;
  executed_at: string;
}

export interface AprovacaoPlanoResultado {
  plan_id: string;
  plan_hash: string;
  review_reference: string;
  status: "approved";
  customer_id: string;
  requires_spend_confirmation: boolean;
  human_approved_spend_reactivation: boolean;
  human_approved_by_user_id: string;
  human_approved_at: string;
}

export interface DepsAprovarPlanoHumano {
  admin: SupabaseClient;
  organizationId: string;
  via: "session" | "token";
  actorUserId: string | null | undefined;
  requestId?: string | null;
  escopoOverride?: ConfigEscopoPiloto;
  agora?: Date;
}

export interface DepsExecutarPlano {
  admin: SupabaseClient;
  organizationId: string;
  actor: Record<string, unknown>;
  actorUserId?: string | null;
  actorApiTokenId?: string | null;
  requestId?: string | null;
  escopoOverride?: ConfigEscopoPiloto;
  liveExecutionEnabledOverride?: string;
  liveExecutionCustomersOverride?: string;
  transporte?: DepsTransporteGoogleAds;
  agora?: Date;
}

export type RespostaAprovarPlano =
  | { ok: true; dados: AprovacaoPlanoResultado }
  | { ok: false; erro: string; detalhe: string; status_http: number };

export type RespostaExecutarPlano =
  | { ok: true; dados: ExecucaoPlanoResultado }
  | { ok: false; erro: string; detalhe: string; status_http: number };

interface StoredPlanRow {
  id: string;
  organization_id: string;
  customer_id: string;
  plan_hash: string;
  review_reference: string;
  status: "proposed" | "approved" | "executed" | "partial_failure" | "failed" | "expired";
  requires_campaign_activation: boolean;
  requires_spend_confirmation: boolean;
  human_approved_by_user_id: string | null;
  human_approved_plan_hash: string | null;
  human_approved_spend_reactivation: boolean;
  human_approved_at: string | null;
  expires_at: string;
  execution_result: ExecucaoPlanoResultado | null;
  plan_payload: {
    mutate_operations?: Array<Record<string, unknown>>;
    atomic?: boolean;
    alvos_pos_leitura?: Array<{ type: string; id?: string; parent_campaign_id?: string }>;
  };
}

function aprovacaoHumanaVerificavel(plan: StoredPlanRow): boolean {
  return (
    (plan.status === "approved" || plan.status === "executed" || plan.status === "partial_failure") &&
    Boolean(plan.human_approved_by_user_id && UUID_REGEX.test(plan.human_approved_by_user_id)) &&
    Boolean(plan.human_approved_at) &&
    plan.human_approved_plan_hash === plan.plan_hash
  );
}

export async function aprovarPlanoGoogleAdsPorHumano(
  deps: DepsAprovarPlanoHumano,
  rawInput: unknown,
): Promise<RespostaAprovarPlano> {
  if (deps.via !== "session" || !deps.actorUserId || !UUID_REGEX.test(deps.actorUserId)) {
    return {
      ok: false,
      erro: "human_session_required",
      detalhe:
        "Aprovação de plano exige sessão humana autenticada no SegueVenda. Tokens de agente/MCP não podem autoaprovar mudanças.",
      status_http: 403,
    };
  }

  const parsed = schemaAprovarPlanoHumano.safeParse(rawInput);
  if (!parsed.success) {
    return {
      ok: false,
      erro: "validation_failed",
      detalhe: parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; "),
      status_http: 422,
    };
  }
  const input = parsed.data;
  const agora = deps.agora ?? new Date();

  const { data: planData, error: readError } = await deps.admin
    .from("google_ads_change_plans")
    .select("*")
    .eq("id", input.plan_id)
    .eq("organization_id", deps.organizationId)
    .maybeSingle();

  if (readError || !planData) {
    return { ok: false, erro: "plan_not_found", detalhe: "Plano não encontrado nesta organização.", status_http: 404 };
  }

  const plan = planData as unknown as StoredPlanRow;
  const conexaoRes = await resolverConexaoAutorizadaPiloto(
    deps.admin,
    deps.organizationId,
    plan.customer_id,
    deps.escopoOverride,
  );
  if (!conexaoRes.ok) {
    return {
      ok: false,
      erro: conexaoRes.falha,
      detalhe: conexaoRes.detalhe,
      status_http: conexaoRes.falha === "sem_permissao" ? 403 : 422,
    };
  }

  if (plan.plan_hash !== input.plan_hash) {
    return {
      ok: false,
      erro: "approval_hash_mismatch",
      detalhe: "O plan_hash informado não confere com o plano armazenado.",
      status_http: 409,
    };
  }

  if (Date.parse(plan.expires_at) < agora.getTime()) {
    return {
      ok: false,
      erro: "plan_expired",
      detalhe: "Este plano expirou. Gere uma nova prévia antes de aprovar.",
      status_http: 410,
    };
  }

  if (plan.status === "executed" || plan.status === "partial_failure" || plan.status === "failed") {
    return {
      ok: false,
      erro: "plan_already_finalized",
      detalhe: `Plano já finalizado com status '${plan.status}'. Gere um novo plano se precisar de nova alteração.`,
      status_http: 409,
    };
  }

  if (plan.requires_spend_confirmation && !input.confirm_spend_reactivation) {
    return {
      ok: false,
      erro: "spend_confirmation_required",
      detalhe:
        "Este plano ativa campanha ou reativa grupo, anúncio ou palavra-chave que pode voltar a gerar gasto. Confirme `confirm_spend_reactivation=true`.",
      status_http: 422,
    };
  }

  const approvedAt = agora.toISOString();
  const { error: updError } = await deps.admin
    .from("google_ads_change_plans")
    .update({
      status: "approved",
      human_approved_by_user_id: deps.actorUserId,
      human_approved_plan_hash: plan.plan_hash,
      human_approved_spend_reactivation: Boolean(input.confirm_spend_reactivation),
      human_approved_at: approvedAt,
    })
    .eq("id", plan.id)
    .eq("organization_id", deps.organizationId);

  if (updError) {
    return {
      ok: false,
      erro: "approval_persist_failed",
      detalhe: `Falha ao registrar aprovação humana: ${updError.message}`,
      status_http: 500,
    };
  }

  await audit({
    action: "google_ads.plan_approved_by_human",
    organizationId: deps.organizationId,
    actorUserId: deps.actorUserId,
    requestId: deps.requestId ?? null,
    resourceType: "google_ads_change_plan",
    resourceId: plan.id,
    metadata: {
      customer_id: plan.customer_id,
      plan_hash: plan.plan_hash,
      review_reference: plan.review_reference,
      requires_spend_confirmation: plan.requires_spend_confirmation,
      human_approved_spend_reactivation: Boolean(input.confirm_spend_reactivation),
    },
  });

  return {
    ok: true,
    dados: {
      plan_id: plan.id,
      plan_hash: plan.plan_hash,
      review_reference: plan.review_reference,
      status: "approved",
      customer_id: plan.customer_id,
      requires_spend_confirmation: plan.requires_spend_confirmation,
      human_approved_spend_reactivation: Boolean(input.confirm_spend_reactivation),
      human_approved_by_user_id: deps.actorUserId,
      human_approved_at: approvedAt,
    },
  };
}

function extrairErrosParciais(rawResp: Record<string, unknown>): string[] {
  const errObj = rawResp.partialFailureError as { message?: unknown; details?: unknown[] } | undefined;
  if (!errObj) return [];
  const msgs: string[] = [];
  if (typeof errObj.message === "string" && errObj.message.trim()) {
    msgs.push(errObj.message.trim());
  }
  if (Array.isArray(errObj.details)) {
    for (const d of errObj.details) {
      if (d && typeof d === "object") {
        msgs.push(JSON.stringify(d).slice(0, 300));
      }
    }
  }
  return msgs.length > 0 ? msgs : ["Google Ads retornou partialFailureError sem detalhes legíveis."];
}

async function reconsultarPosExecucao(
  conexao: Parameters<typeof executarGaqlStream>[0],
  alvos: Array<{ type: string; id?: string; parent_campaign_id?: string }>,
  deps?: DepsTransporteGoogleAds,
): Promise<Array<Record<string, unknown>>> {
  const confirmados: Array<Record<string, unknown>> = [];
  for (const alvo of alvos) {
    if (alvo.type === "created_campaign_by_name" && alvo.id) {
      const nomeEsc = alvo.id.replace(/'/g, "\\'");
      const r = await executarGaqlStream(
        conexao,
        `SELECT campaign.id, campaign.name, campaign.status FROM campaign WHERE campaign.name = '${nomeEsc}' LIMIT 5`,
        deps,
      );
      confirmados.push({
        check: "created_campaign",
        name: alvo.id,
        ok: r.ok,
        rows: r.ok ? r.dados : [],
      });
    } else if (alvo.type === "campaign" && alvo.id) {
      const r = await executarGaqlStream(
        conexao,
        `SELECT campaign.id, campaign.name, campaign.status, campaign_budget.amount_micros, campaign.maximize_conversions.target_cpa_micros FROM campaign WHERE campaign.id = ${alvo.id.replace(/\D/g, "")} LIMIT 1`,
        deps,
      );
      confirmados.push({
        check: "campaign",
        campaign_id: alvo.id,
        ok: r.ok,
        rows: r.ok ? r.dados : [],
      });
    } else if (alvo.type === "ad_group" && alvo.id) {
      const r = await executarGaqlStream(
        conexao,
        `SELECT ad_group.id, ad_group.name, ad_group.status FROM ad_group WHERE ad_group.id = ${alvo.id.replace(/\D/g, "")} LIMIT 1`,
        deps,
      );
      confirmados.push({
        check: "ad_group",
        ad_group_id: alvo.id,
        ok: r.ok,
        rows: r.ok ? r.dados : [],
      });
    } else if (alvo.type === "ad" && alvo.id && alvo.parent_campaign_id) {
      const r = await executarGaqlStream(
        conexao,
        `SELECT ad_group.id, ad_group_ad.ad.id, ad_group_ad.status FROM ad_group_ad WHERE ad_group.id = ${alvo.parent_campaign_id.replace(/\D/g, "")} AND ad_group_ad.ad.id = ${alvo.id.replace(/\D/g, "")} LIMIT 1`,
        deps,
      );
      confirmados.push({
        check: "ad",
        ad_id: alvo.id,
        ok: r.ok,
        rows: r.ok ? r.dados : [],
      });
    } else if (alvo.type === "keyword" && alvo.id && alvo.parent_campaign_id) {
      const r = await executarGaqlStream(
        conexao,
        `SELECT ad_group.id, ad_group_criterion.criterion_id, ad_group_criterion.status FROM keyword_view WHERE ad_group.id = ${alvo.parent_campaign_id.replace(/\D/g, "")} AND ad_group_criterion.criterion_id = ${alvo.id.replace(/\D/g, "")} LIMIT 1`,
        deps,
      );
      confirmados.push({
        check: "keyword",
        criterion_id: alvo.id,
        ok: r.ok,
        rows: r.ok ? r.dados : [],
      });
    } else if (alvo.type === "negatives" && alvo.parent_campaign_id) {
      const campId = alvo.parent_campaign_id.replace(/\D/g, "");
      const r = await executarGaqlStream(
        conexao,
        `SELECT campaign.id, campaign_criterion.keyword.text, campaign_criterion.keyword.match_type FROM campaign_criterion WHERE campaign.id = ${campId} AND campaign_criterion.type = 'KEYWORD' AND campaign_criterion.negative = TRUE LIMIT 200`,
        deps,
      );
      confirmados.push({
        check: "campaign_negatives_count",
        campaign_id: campId,
        ok: r.ok,
        total_visible: r.ok ? r.dados.length : 0,
      });
    }
  }
  return confirmados;
}

export async function executarPlanoGoogleAds(
  deps: DepsExecutarPlano,
  rawInput: unknown,
): Promise<RespostaExecutarPlano> {
  const parsed = schemaExecutarPlano.safeParse(rawInput);
  if (!parsed.success) {
    return {
      ok: false,
      erro: "validation_failed",
      detalhe: parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; "),
      status_http: 422,
    };
  }
  const input = parsed.data;
  const agora = deps.agora ?? new Date();
  const liveGlobalEnabled = execucaoRealPilotoHabilitada(deps.liveExecutionEnabledOverride);

  const { data: planData, error: readError } = await deps.admin
    .from("google_ads_change_plans")
    .select("*")
    .eq("id", input.plan_id)
    .eq("organization_id", deps.organizationId)
    .maybeSingle();

  if (readError || !planData) {
    return {
      ok: false,
      erro: "plan_not_found",
      detalhe: "Plano não encontrado nesta organização.",
      status_http: 404,
    };
  }

  const plan = planData as unknown as StoredPlanRow;
  const liveEnabled = execucaoRealPilotoHabilitadaParaConta(
    plan.customer_id,
    deps.liveExecutionEnabledOverride,
    deps.liveExecutionCustomersOverride,
  );

  if (plan.plan_hash !== input.plan_hash) {
    return {
      ok: false,
      erro: "approval_hash_mismatch",
      detalhe: "O plan_hash informado não corresponde ao plano salvo.",
      status_http: 409,
    };
  }

  if (Date.parse(plan.expires_at) < agora.getTime()) {
    return {
      ok: false,
      erro: "plan_expired",
      detalhe: "Este plano expirou. Gere uma nova prévia antes de aprovar.",
      status_http: 410,
    };
  }

  // Valida sempre o escopo fail-closed da org + cliente antes de qualquer ação na API.
  const conexaoRes = await resolverConexaoAutorizadaPiloto(
    deps.admin,
    deps.organizationId,
    plan.customer_id,
    deps.escopoOverride,
  );
  if (!conexaoRes.ok) {
    return {
      ok: false,
      erro: conexaoRes.falha,
      detalhe: conexaoRes.detalhe,
      status_http: conexaoRes.falha === "sem_permissao" ? 403 : 422,
    };
  }
  const conexao = conexaoRes.dados;
  const mutateOperations = plan.plan_payload?.mutate_operations ?? [];
  const humanApproved = aprovacaoHumanaVerificavel(plan);

  if (input.dry_run) {
    const dryRes =
      mutateOperations.length === 0
        ? ({ ok: true, dados: {} } as const)
        : await executarMutateGoogleAds(
            conexao,
            "googleAds:mutate",
            {
              validateOnly: true,
              mutateOperations,
            },
            deps.transporte,
          );
    return {
      ok: true,
      dados: {
        plan_id: plan.id,
        plan_hash: plan.plan_hash,
        review_reference: plan.review_reference,
        dry_run: true,
        live_execution_enabled: liveEnabled,
        human_approval_verified: humanApproved,
        requires_spend_confirmation: Boolean(plan.requires_spend_confirmation),
        status: dryRes.ok ? "dry_run_ok" : "dry_run_failed",
        customer_id: plan.customer_id,
        applied_operations_count: 0,
        partial_errors: dryRes.ok ? [] : [dryRes.detalhe],
        confirmed_changes: [],
        executed_at: agora.toISOString(),
      },
    };
  }

  // Se o plano já foi executado com sucesso anteriormente, devolve replay deduplicado sem rechamar a API do Google.
  if (plan.status === "executed" && plan.execution_result) {
    return {
      ok: true,
      dados: { ...plan.execution_result, deduplicated: true },
    };
  }

  // Bloqueio explícito quando execução real está desligada globalmente ou barrada pelo teto opcional de emergência.
  if (!liveEnabled) {
    const detalhe = !liveGlobalEnabled
      ? "Execução real bloqueada neste servidor (GOOGLE_ADS_PILOT_LIVE_EXECUTION_ENABLED != true). Use dry_run=true para validar sem gravar mudanças na conta."
      : `Execução real bloqueada para a conta ${plan.customer_id} pelo teto opcional GOOGLE_ADS_PILOT_LIVE_EXECUTION_CUSTOMERS. Use dry_run=true ou remova o teto de emergência.`;
    return {
      ok: false,
      erro: "live_execution_blocked",
      detalhe,
      status_http: 403,
    };
  }

  // Bloqueio explícito quando falta aprovação humana verificável por sessão autenticada no SegueVenda.
  if (!humanApproved) {
    return {
      ok: false,
      erro: "human_approval_required",
      detalhe:
        "Aprovação humana verificável obrigatória via sessão autenticada no SegueVenda (/api/v1/ads/google/plans/{planId}/approve) vinculada ao plan_hash exato antes de gravar no Google Ads.",
      status_http: 403,
    };
  }

  if (
    plan.requires_spend_confirmation &&
    (!plan.human_approved_spend_reactivation || !input.confirm_spend_reactivation)
  ) {
    return {
      ok: false,
      erro: "spend_confirmation_required",
      detalhe:
        "Este plano ativa campanha ou reativa grupo, anúncio ou palavra-chave em campanha ativa e pode voltar a gerar gasto. Exige confirmação explícita de gasto na aprovação humana e na execução.",
      status_http: 422,
    };
  }

  const chaveIdempotencia = input.idempotency_key ?? `google-ads-plan:${plan.id}:${plan.plan_hash}`;

  const rodarMutacaoEReconsulta = async (): Promise<ExecucaoPlanoResultado> => {
    const usePartialFailure = !plan.plan_payload?.atomic;
    const mutateRes =
      mutateOperations.length === 0
        ? ({ ok: true, dados: { mutateOperationResponses: [] } } as const)
        : await executarMutateGoogleAds(
            conexao,
            "googleAds:mutate",
            {
              ...(usePartialFailure ? { partialFailure: true } : {}),
              mutateOperations,
            },
            deps.transporte,
          );

    if (!mutateRes.ok) {
      const falhaRes: ExecucaoPlanoResultado = {
        plan_id: plan.id,
        plan_hash: plan.plan_hash,
        review_reference: plan.review_reference,
        dry_run: false,
        live_execution_enabled: liveEnabled,
        human_approval_verified: true,
        requires_spend_confirmation: Boolean(plan.requires_spend_confirmation),
        status: "failed",
        customer_id: plan.customer_id,
        applied_operations_count: 0,
        partial_errors: [mutateRes.detalhe],
        confirmed_changes: [],
        executed_at: agora.toISOString(),
      };
      await deps.admin
        .from("google_ads_change_plans")
        .update({
          status: "failed",
          approved_by_actor: deps.actor,
          approved_at: agora.toISOString(),
          executed_at: agora.toISOString(),
          execution_result: falhaRes,
          idempotency_key: chaveIdempotencia,
        })
        .eq("id", plan.id)
        .eq("organization_id", deps.organizationId);
      return falhaRes;
    }

    const partialErrors = extrairErrosParciais(mutateRes.dados);
    const alvos = plan.plan_payload?.alvos_pos_leitura ?? [];
    const confirmedChanges = await reconsultarPosExecucao(conexao, alvos, deps.transporte);
    const responsesArr = Array.isArray(mutateRes.dados.mutateOperationResponses)
      ? mutateRes.dados.mutateOperationResponses
      : [];

    const statusFinal: "executed" | "partial_failure" =
      partialErrors.length > 0 ? "partial_failure" : "executed";

    const resultado: ExecucaoPlanoResultado = {
      plan_id: plan.id,
      plan_hash: plan.plan_hash,
      review_reference: plan.review_reference,
      dry_run: false,
      live_execution_enabled: liveEnabled,
      human_approval_verified: true,
      requires_spend_confirmation: Boolean(plan.requires_spend_confirmation),
      status: statusFinal,
      customer_id: plan.customer_id,
      applied_operations_count: responsesArr.length,
      partial_errors: partialErrors,
      confirmed_changes: confirmedChanges,
      executed_at: agora.toISOString(),
    };

    await deps.admin
      .from("google_ads_change_plans")
      .update({
        status: statusFinal,
        approved_by_actor: deps.actor,
        approved_at: agora.toISOString(),
        executed_at: agora.toISOString(),
        execution_result: resultado,
        idempotency_key: chaveIdempotencia,
      })
      .eq("id", plan.id)
      .eq("organization_id", deps.organizationId);

    await audit({
      action: "google_ads.plan_executed",
      organizationId: deps.organizationId,
      actorUserId: deps.actorUserId ?? null,
      actorApiTokenId: deps.actorApiTokenId ?? null,
      requestId: deps.requestId ?? null,
      resourceType: "google_ads_change_plan",
      resourceId: plan.id,
      metadata: {
        customer_id: plan.customer_id,
        plan_hash: plan.plan_hash,
        review_reference: plan.review_reference,
        human_approved_by_user_id: plan.human_approved_by_user_id,
        status: statusFinal,
        applied_operations_count: responsesArr.length,
        partial_errors_count: partialErrors.length,
      },
    });

    return resultado;
  };

  const out = await enviarComChave<ExecucaoPlanoResultado & Record<string, unknown>>({
    ctx: {
      supabase: deps.admin,
      organizationId: deps.organizationId,
      requestId: deps.requestId ?? "google-ads-execute",
    },
    endpoint: "google_ads.execute_plan",
    argumentos: {
      idempotency_key: chaveIdempotencia,
      plan_id: plan.id,
      plan_hash: plan.plan_hash,
    },
    executar: async () =>
      (await rodarMutacaoEReconsulta()) as ExecucaoPlanoResultado & Record<string, unknown>,
  });

  return { ok: true, dados: out as ExecucaoPlanoResultado };
}
