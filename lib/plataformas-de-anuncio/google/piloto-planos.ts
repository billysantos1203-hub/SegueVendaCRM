/**
 * Planejamento, validação prévia (`validateOnly`), verificação de duplicatas/conflitos,
 * detecção de reativação que pode gerar gasto e geração de planos vinculantes por hash.
 *
 * Regras obrigatórias:
 * - Escopo fail-closed: exige allowlist explícita de org e conta no servidor.
 * - Campanhas novas SEMPRE nascem PAUSADAS (`PAUSED`).
 * - Ativar campanha ou reativar grupo, anúncio ou palavra-chave em campanha ativa
 *   marca `requires_spend_confirmation = true` (exige confirmação humana explícita).
 * - Otimizações exigem `supporting_data` (métricas reais que justificam a mudança).
 * - `review_reference` (`PLANO-...`) é apenas referência visual — NÃO autoriza execução.
 *   A execução real exige aprovação humana verificável por sessão autenticada no SegueVenda
 *   vincular ao `plan_hash` exato e `GOOGLE_ADS_PILOT_LIVE_EXECUTION_ENABLED=true`.
 */
import { createHash } from "node:crypto";
import type { SupabaseClient } from "@supabase/supabase-js";
import { z } from "zod";

import { audit } from "@/lib/audit";

import type { ConexaoGoogleParaApi } from "./api-google-ads";
import {
  execucaoRealPilotoHabilitadaParaConta,
  executarMutateGoogleAds,
  normalizarCustomerId,
  resolverConexaoAutorizadaPiloto,
  type ConfigEscopoPiloto,
  type DepsTransporteGoogleAds,
} from "./piloto-escopo";
import {
  calcularJanelasSeteDiasCompletos,
  lerContaGoogle,
  lerEstadoAtualEntidades,
  lerLocalizacoesCampanhas,
  lerNegativasExistentes,
  lerPalavrasChave,
  type EstadoAtualEntidadesGoogle,
  type NegativaExistenteGoogle,
  type PalavraChaveGoogle,
} from "./piloto-leitura";

export const MATCH_TYPES = ["EXACT", "PHRASE", "BROAD"] as const;
export type MatchTypeGoogle = (typeof MATCH_TYPES)[number];

const idNumerico = z.string().trim().regex(/^\d+$/, "ID numérico inválido");

export const schemaRsaInput = z.object({
  final_urls: z.array(z.string().url()).min(1).max(3),
  headlines: z.array(z.string().trim().min(1).max(30)).min(3).max(15),
  descriptions: z.array(z.string().trim().min(1).max(90)).min(2).max(4),
  path1: z.string().trim().max(15).optional(),
  path2: z.string().trim().max(15).optional(),
});

export const schemaKeywordInput = z.object({
  text: z.string().trim().min(1).max(80),
  match_type: z.enum(MATCH_TYPES),
  cpc_bid_brl: z.number().positive().optional(),
});

export const schemaBiddingInput = z.object({
  strategy: z.enum(["MAXIMIZE_CONVERSIONS", "MAXIMIZE_CLICKS", "MANUAL_CPC"]),
  target_cpa_brl: z.number().positive().optional(),
});

export const schemaCreateSearchCampaign = z.object({
  type: z.literal("create_search_campaign"),
  name: z.string().trim().min(2).max(128),
  daily_budget_brl: z.number().positive().max(100_000),
  initial_status: z.literal("PAUSED").optional().default("PAUSED"),
  bidding: schemaBiddingInput,
  location_geo_target_ids: z.array(idNumerico).min(1).max(50),
  excluded_geo_target_ids: z.array(idNumerico).max(50).optional().default([]),
  network_settings: z
    .object({
      target_google_search: z.boolean().default(true),
      target_search_network: z.boolean().default(false),
      target_content_network: z.boolean().default(false),
    })
    .optional()
    .default({
      target_google_search: true,
      target_search_network: false,
      target_content_network: false,
    }),
  ad_groups: z
    .array(
      z.object({
        name: z.string().trim().min(2).max(128),
        cpc_bid_brl: z.number().positive().optional(),
        keywords: z.array(schemaKeywordInput).min(1).max(200),
        responsive_search_ads: z.array(schemaRsaInput).min(1).max(5),
      }),
    )
    .min(1)
    .max(20),
});

export const schemaEditCampaign = z.object({
  type: z.literal("edit_campaign"),
  campaign_id: idNumerico,
  daily_budget_brl: z.number().positive().max(100_000).optional(),
  bidding: schemaBiddingInput.optional(),
  locations_to_add: z.array(idNumerico).max(50).optional().default([]),
  locations_to_remove: z.array(idNumerico).max(50).optional().default([]),
  ads_to_add: z
    .array(
      z.object({
        ad_group_id: idNumerico,
        rsa: schemaRsaInput,
      }),
    )
    .max(20)
    .optional()
    .default([]),
  ads_to_update: z
    .array(
      z.object({
        ad_group_id: idNumerico,
        ad_id: idNumerico,
        rsa: schemaRsaInput,
      }),
    )
    .max(20)
    .optional()
    .default([]),
  keywords_to_add: z
    .array(
      z.object({
        ad_group_id: idNumerico,
        keyword: schemaKeywordInput,
      }),
    )
    .max(100)
    .optional()
    .default([]),
  keywords_to_update: z
    .array(
      z.object({
        ad_group_id: idNumerico,
        criterion_id: idNumerico,
        cpc_bid_brl: z.number().positive().optional(),
        status: z.enum(["ENABLED", "PAUSED"]).optional(),
      }),
    )
    .max(100)
    .optional()
    .default([]),
});

export const schemaSetStatus = z.object({
  type: z.literal("set_status"),
  entity_type: z.enum(["campaign", "ad_group", "ad", "keyword"]),
  entity_id: idNumerico,
  ad_group_id: idNumerico.optional(),
  target_status: z.enum(["PAUSED", "ENABLED"]),
});

export const schemaAddNegativeKeywords = z.object({
  type: z.literal("add_negative_keywords"),
  level: z.enum(["campaign", "ad_group"]),
  campaign_id: idNumerico,
  ad_group_id: idNumerico.optional(),
  negatives: z
    .array(
      z.object({
        text: z.string().trim().min(1).max(80),
        match_type: z.enum(MATCH_TYPES),
        reason: z.string().trim().min(3).max(300).optional(),
        potential_relevant_blocked: z.string().trim().max(300).optional(),
      }),
    )
    .min(1)
    .max(200),
});

export const schemaOperacaoPlano = z.discriminatedUnion("type", [
  schemaCreateSearchCampaign,
  schemaEditCampaign,
  schemaSetStatus,
  schemaAddNegativeKeywords,
]);

export type OperacaoPlanoGoogleAds = z.infer<typeof schemaOperacaoPlano>;

export const schemaProporPlano = z.object({
  customer_id: z.string().trim().min(10).max(16),
  kind: z.enum(["creation", "edit", "status", "negatives", "optimization"]),
  reason: z.string().trim().min(5).max(1000),
  supporting_data: z.record(z.string(), z.unknown()).optional(),
  operations: z.array(schemaOperacaoPlano).min(1).max(20),
});

export type ProporPlanoInput = z.infer<typeof schemaProporPlano>;

export interface ConflitoNegativa {
  negative_text: string;
  match_type: MatchTypeGoogle;
  level: "campaign" | "ad_group";
  duplicate: boolean;
  existing_match_type?: string;
  conflicting_positive_keywords: Array<{
    text: string;
    match_type: string;
    campaign_name: string;
    ad_group_name: string;
  }>;
}

export interface ItemPreviaPlano {
  operation_index: number;
  operation_type: OperacaoPlanoGoogleAds["type"];
  affected_item: string;
  current_values: Record<string, unknown>;
  proposed_values: Record<string, unknown>;
  requires_campaign_activation: boolean;
  requires_spend_confirmation: boolean;
  spend_confirmation_reason?: string;
  duplicate_and_conflict_checks?: ConflitoNegativa[];
}

export interface PlanoPropostoResultado {
  plan_id: string;
  plan_hash: string;
  review_reference: string;
  status: "proposed";
  expires_at: string;
  requires_campaign_activation: boolean;
  requires_spend_confirmation: boolean;
  spend_confirmation_reasons: string[];
  live_execution_enabled: boolean;
  execution_mode_available: "dry_run_only" | "human_approval_required";
  account: {
    customer_id: string;
    descriptive_name: string;
    login_customer_id: string | null;
  };
  kind: ProporPlanoInput["kind"];
  reason: string;
  supporting_data: Record<string, unknown> | null;
  items_preview: ItemPreviaPlano[];
  duplicate_negatives_skipped: number;
  conflict_warnings: ConflitoNegativa[];
  google_validation: {
    validate_only: true;
    ok: boolean;
    error_detail?: string;
  };
  approval_prompt: string;
}

export function normalizarTextoTermo(s: string): string {
  return s
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/\s+/g, " ")
    .trim();
}

function tokensPalavra(s: string): string[] {
  return normalizarTextoTermo(s)
    .split(" ")
    .filter(Boolean);
}

function negativaConflitaComPositiva(
  negText: string,
  negMatch: MatchTypeGoogle,
  posText: string,
): boolean {
  const nNorm = normalizarTextoTermo(negText);
  const pNorm = normalizarTextoTermo(posText);
  if (!nNorm || !pNorm) return false;
  if (negMatch === "EXACT") {
    return nNorm === pNorm;
  }
  const nTokens = tokensPalavra(nNorm);
  const pTokens = tokensPalavra(pNorm);
  if (negMatch === "PHRASE") {
    return ` ${pNorm} `.includes(` ${nNorm} `);
  }
  const pSet = new Set(pTokens);
  return nTokens.every((t) => pSet.has(t));
}

export function verificarDuplicatasEConflitosNegativas(
  entrada: z.infer<typeof schemaAddNegativeKeywords>,
  existentes: NegativaExistenteGoogle[],
  positivas: PalavraChaveGoogle[],
): { checks: ConflitoNegativa[]; aplicaveis: Array<{ text: string; match_type: MatchTypeGoogle }> } {
  const checks: ConflitoNegativa[] = [];
  const aplicaveis: Array<{ text: string; match_type: MatchTypeGoogle }> = [];
  const vistasNoPlano = new Set<string>();

  for (const neg of entrada.negatives) {
    const norm = normalizarTextoTermo(neg.text);
    const chavePlano = `${norm}|${neg.match_type}`;
    const dupExistente = existentes.find((ex) => {
      if (ex.campaign_id !== entrada.campaign_id) return false;
      if (entrada.level === "ad_group") {
        if (ex.nivel === "ad_group" && ex.ad_group_id !== entrada.ad_group_id) return false;
      } else if (ex.nivel !== "campaign") {
        return false;
      }
      return normalizarTextoTermo(ex.texto) === norm && ex.correspondencia === neg.match_type;
    });

    const duplicate = Boolean(dupExistente) || vistasNoPlano.has(chavePlano);
    vistasNoPlano.add(chavePlano);

    const conflitos = positivas
      .filter((kw) => {
        if (kw.status !== "ENABLED" || kw.campaign_id !== entrada.campaign_id) return false;
        if (entrada.level === "ad_group" && kw.ad_group_id !== entrada.ad_group_id) return false;
        return negativaConflitaComPositiva(neg.text, neg.match_type, kw.texto);
      })
      .map((kw) => ({
        text: kw.texto,
        match_type: kw.correspondencia,
        campaign_name: kw.campaign_name,
        ad_group_name: kw.ad_group_name,
      }));

    checks.push({
      negative_text: neg.text,
      match_type: neg.match_type,
      level: entrada.level,
      duplicate,
      ...(dupExistente ? { existing_match_type: dupExistente.correspondencia } : {}),
      conflicting_positive_keywords: conflitos,
    });

    if (!duplicate) {
      aplicaveis.push({ text: neg.text, match_type: neg.match_type });
    }
  }

  return { checks, aplicaveis };
}

/**
 * Avalia se alguma operação ativa campanha ou reativa grupo, anúncio ou palavra-chave
 * capaz de voltar a gerar gasto (inclusive em campanha ativa ou ativada no mesmo plano).
 */
export function avaliarConfirmacaoDeGasto(
  operations: OperacaoPlanoGoogleAds[],
  estadoAtual: EstadoAtualEntidadesGoogle,
): {
  requires_campaign_activation: boolean;
  requires_spend_confirmation: boolean;
  spend_reasons: string[];
  item_flags: Map<number, { requires_campaign_activation: boolean; requires_spend_confirmation: boolean; reason?: string }>;
} {
  const campanhasAtivadasNoPlano = new Set<string>();
  const gruposAtivadosNoPlano = new Set<string>();

  for (const op of operations) {
    if (op.type === "set_status" && op.target_status === "ENABLED") {
      if (op.entity_type === "campaign") campanhasAtivadasNoPlano.add(op.entity_id);
      if (op.entity_type === "ad_group") gruposAtivadosNoPlano.add(op.entity_id);
    }
  }

  const campanhaAtivaOuDesconhecida = (campaignId?: string): boolean => {
    if (!campaignId) return true; // fail-safe quando campanha pai não pôde ser resolvida
    if (campanhasAtivadasNoPlano.has(campaignId)) return true;
    const c = estadoAtual.campaigns.get(campaignId);
    return c ? c.status === "ENABLED" : true;
  };

  const grupoAtivoOuDesconhecido = (adGroupId?: string): boolean => {
    if (!adGroupId) return true;
    if (gruposAtivadosNoPlano.has(adGroupId)) return true;
    const g = estadoAtual.ad_groups.get(adGroupId);
    return g ? g.status === "ENABLED" : true;
  };

  let requires_campaign_activation = false;
  let requires_spend_confirmation = false;
  const spend_reasons: string[] = [];
  const item_flags = new Map<
    number,
    { requires_campaign_activation: boolean; requires_spend_confirmation: boolean; reason?: string }
  >();

  operations.forEach((op, idx) => {
    if (op.type === "set_status" && op.target_status === "ENABLED") {
      if (op.entity_type === "campaign") {
        const atual = estadoAtual.campaigns.get(op.entity_id);
        if (!atual || atual.status !== "ENABLED") {
          const msg = `Ativa campanha ${atual?.nome ?? op.entity_id} (gera veiculação e gasto imediato).`;
          requires_campaign_activation = true;
          requires_spend_confirmation = true;
          spend_reasons.push(msg);
          item_flags.set(idx, {
            requires_campaign_activation: true,
            requires_spend_confirmation: true,
            reason: msg,
          });
          return;
        }
      } else if (op.entity_type === "ad_group") {
        const atual = estadoAtual.ad_groups.get(op.entity_id);
        const jaAtivo = atual?.status === "ENABLED";
        if (!jaAtivo && campanhaAtivaOuDesconhecida(atual?.campaign_id)) {
          const msg = `Reativa grupo de anúncios ${atual?.nome ?? op.entity_id} em campanha ativa (pode voltar a gerar gasto).`;
          requires_spend_confirmation = true;
          spend_reasons.push(msg);
          item_flags.set(idx, {
            requires_campaign_activation: false,
            requires_spend_confirmation: true,
            reason: msg,
          });
          return;
        }
      } else if (op.entity_type === "ad") {
        const chave = `${op.ad_group_id ?? ""}~${op.entity_id}`;
        const atual = estadoAtual.ads.get(chave);
        const ag = op.ad_group_id ? estadoAtual.ad_groups.get(op.ad_group_id) : undefined;
        const campId = atual?.campaign_id ?? ag?.campaign_id;
        const jaAtivo = atual?.status === "ENABLED";
        if (!jaAtivo && campanhaAtivaOuDesconhecida(campId) && grupoAtivoOuDesconhecido(op.ad_group_id)) {
          const msg = `Reativa anúncio ${op.entity_id} em grupo/campanha ativos (pode voltar a gerar gasto).`;
          requires_spend_confirmation = true;
          spend_reasons.push(msg);
          item_flags.set(idx, {
            requires_campaign_activation: false,
            requires_spend_confirmation: true,
            reason: msg,
          });
          return;
        }
      } else if (op.entity_type === "keyword") {
        const chave = `${op.ad_group_id ?? ""}~${op.entity_id}`;
        const atual = estadoAtual.keywords.get(chave);
        const ag = op.ad_group_id ? estadoAtual.ad_groups.get(op.ad_group_id) : undefined;
        const campId = atual?.campaign_id ?? ag?.campaign_id;
        const jaAtivo = atual?.status === "ENABLED";
        if (!jaAtivo && campanhaAtivaOuDesconhecida(campId) && grupoAtivoOuDesconhecido(op.ad_group_id)) {
          const msg = `Reativa palavra-chave ${atual?.texto ?? op.entity_id} em grupo/campanha ativos (pode voltar a gerar gasto).`;
          requires_spend_confirmation = true;
          spend_reasons.push(msg);
          item_flags.set(idx, {
            requires_campaign_activation: false,
            requires_spend_confirmation: true,
            reason: msg,
          });
          return;
        }
      }
    }

    if (op.type === "edit_campaign" && op.keywords_to_update.some((k) => k.status === "ENABLED")) {
      const kwsAtivadas = op.keywords_to_update.filter((k) => k.status === "ENABLED");
      const geraGasto = kwsAtivadas.some((k) => {
        const atual = estadoAtual.keywords.get(`${k.ad_group_id}~${k.criterion_id}`);
        return (
          atual?.status !== "ENABLED" &&
          campanhaAtivaOuDesconhecida(op.campaign_id) &&
          grupoAtivoOuDesconhecido(k.ad_group_id)
        );
      });
      if (geraGasto) {
        const msg = `Reativa palavra(s)-chave via edição da campanha ${op.campaign_id} em contexto ativo (pode voltar a gerar gasto).`;
        requires_spend_confirmation = true;
        spend_reasons.push(msg);
        item_flags.set(idx, {
          requires_campaign_activation: false,
          requires_spend_confirmation: true,
          reason: msg,
        });
        return;
      }
    }

    item_flags.set(idx, {
      requires_campaign_activation: false,
      requires_spend_confirmation: false,
    });
  });

  return {
    requires_campaign_activation,
    requires_spend_confirmation,
    spend_reasons,
    item_flags,
  };
}

function ordenarObjetoDeterministico(val: unknown): unknown {
  if (Array.isArray(val)) return val.map(ordenarObjetoDeterministico);
  if (val && typeof val === "object") {
    const sorted: Record<string, unknown> = {};
    for (const k of Object.keys(val as Record<string, unknown>).sort()) {
      sorted[k] = ordenarObjetoDeterministico((val as Record<string, unknown>)[k]);
    }
    return sorted;
  }
  return val;
}

export function calcularHashDoPlano(payloadCanonico: Record<string, unknown>): {
  plan_hash: string;
  review_reference: string;
} {
  const json = JSON.stringify(ordenarObjetoDeterministico(payloadCanonico));
  const plan_hash = createHash("sha256").update(json).digest("hex");
  const review_reference = `PLANO-${plan_hash.slice(0, 8).toUpperCase()}`;
  return { plan_hash, review_reference };
}

const microsDeBrl = (brl: number): string => String(Math.round(brl * 1_000_000));

function montarBiddingCampos(bidding: z.infer<typeof schemaBiddingInput>): Record<string, unknown> {
  if (bidding.strategy === "MAXIMIZE_CONVERSIONS") {
    return {
      maximizeConversions: bidding.target_cpa_brl
        ? { targetCpaMicros: microsDeBrl(bidding.target_cpa_brl) }
        : {},
    };
  }
  if (bidding.strategy === "MAXIMIZE_CLICKS") {
    return { maximizeClicks: {} };
  }
  return { manualCpc: { enhancedCpcEnabled: false } };
}

export function compilarMutateOperations(
  customerId: string,
  operations: OperacaoPlanoGoogleAds[],
  contextoAtual: {
    budgetPorCampanha: Map<string, string>;
    locCriterionPorCampanhaEGeo: Map<string, string>;
    negativasFiltradasPorOp: Map<number, Array<{ text: string; match_type: MatchTypeGoogle }>>;
  },
): {
  mutateOperations: Array<Record<string, unknown>>;
  atomic: boolean;
  alvosPosLeitura: Array<{ type: string; id?: string; parent_campaign_id?: string }>;
} {
  const cid = normalizarCustomerId(customerId);
  const mutateOperations: Array<Record<string, unknown>> = [];
  const alvosPosLeitura: Array<{ type: string; id?: string; parent_campaign_id?: string }> = [];
  let tempId = -1;
  let temTempId = false;

  const nextTemp = () => tempId--;

  operations.forEach((op, idx) => {
    if (op.type === "create_search_campaign") {
      temTempId = true;
      const budgetTemp = nextTemp();
      const campTemp = nextTemp();
      const budgetRn = `customers/${cid}/campaignBudgets/${budgetTemp}`;
      const campRn = `customers/${cid}/campaigns/${campTemp}`;

      mutateOperations.push({
        campaignBudgetOperation: {
          create: {
            resourceName: budgetRn,
            name: `${op.name} Budget ${Date.now()}`.slice(0, 128),
            amountMicros: microsDeBrl(op.daily_budget_brl),
            deliveryMethod: "STANDARD",
            explicitlyShared: false,
          },
        },
      });

      mutateOperations.push({
        campaignOperation: {
          create: {
            resourceName: campRn,
            name: op.name,
            advertisingChannelType: "SEARCH",
            status: "PAUSED",
            campaignBudget: budgetRn,
            containsEuPoliticalAdvertising: "DOES_NOT_CONTAIN_EU_POLITICAL_ADVERTISING",
            networkSettings: {
              targetGoogleSearch: op.network_settings.target_google_search,
              targetSearchNetwork: op.network_settings.target_search_network,
              targetContentNetwork: op.network_settings.target_content_network,
            },
            ...montarBiddingCampos(op.bidding),
          },
        },
      });

      for (const geoId of op.location_geo_target_ids) {
        mutateOperations.push({
          campaignCriterionOperation: {
            create: {
              campaign: campRn,
              location: { geoTargetConstant: `geoTargetConstants/${geoId}` },
            },
          },
        });
      }

      for (const geoId of op.excluded_geo_target_ids) {
        mutateOperations.push({
          campaignCriterionOperation: {
            create: {
              campaign: campRn,
              negative: true,
              location: { geoTargetConstant: `geoTargetConstants/${geoId}` },
            },
          },
        });
      }

      for (const ag of op.ad_groups) {
        const agTemp = nextTemp();
        const agRn = `customers/${cid}/adGroups/${agTemp}`;
        mutateOperations.push({
          adGroupOperation: {
            create: {
              resourceName: agRn,
              campaign: campRn,
              name: ag.name,
              status: "ENABLED",
              type: "SEARCH_STANDARD",
              ...(ag.cpc_bid_brl ? { cpcBidMicros: microsDeBrl(ag.cpc_bid_brl) } : {}),
            },
          },
        });

        for (const kw of ag.keywords) {
          mutateOperations.push({
            adGroupCriterionOperation: {
              create: {
                adGroup: agRn,
                status: "ENABLED",
                keyword: { text: kw.text, matchType: kw.match_type },
                ...(kw.cpc_bid_brl ? { cpcBidMicros: microsDeBrl(kw.cpc_bid_brl) } : {}),
              },
            },
          });
        }

        for (const rsa of ag.responsive_search_ads) {
          mutateOperations.push({
            adGroupAdOperation: {
              create: {
                adGroup: agRn,
                status: "ENABLED",
                ad: {
                  finalUrls: rsa.final_urls,
                  responsiveSearchAd: {
                    headlines: rsa.headlines.map((text) => ({ text })),
                    descriptions: rsa.descriptions.map((text) => ({ text })),
                    ...(rsa.path1 ? { path1: rsa.path1 } : {}),
                    ...(rsa.path2 ? { path2: rsa.path2 } : {}),
                  },
                },
              },
            },
          });
        }
      }

      alvosPosLeitura.push({ type: "created_campaign_by_name", id: op.name });
      return;
    }

    if (op.type === "edit_campaign") {
      const campRn = `customers/${cid}/campaigns/${op.campaign_id}`;
      alvosPosLeitura.push({ type: "campaign", id: op.campaign_id });

      if (op.daily_budget_brl !== undefined) {
        const budgetRn = contextoAtual.budgetPorCampanha.get(op.campaign_id);
        if (budgetRn) {
          mutateOperations.push({
            campaignBudgetOperation: {
              update: {
                resourceName: budgetRn,
                amountMicros: microsDeBrl(op.daily_budget_brl),
              },
              updateMask: "amountMicros",
            },
          });
        }
      }

      if (op.bidding) {
        const campos = montarBiddingCampos(op.bidding);
        const mask =
          op.bidding.strategy === "MAXIMIZE_CONVERSIONS" && op.bidding.target_cpa_brl !== undefined
            ? "maximizeConversions.targetCpaMicros"
            : op.bidding.strategy === "MAXIMIZE_CONVERSIONS"
              ? "maximizeConversions"
              : op.bidding.strategy === "MAXIMIZE_CLICKS"
                ? "maximizeClicks"
                : "manualCpc.enhancedCpcEnabled";
        mutateOperations.push({
          campaignOperation: {
            update: {
              resourceName: campRn,
              ...campos,
            },
            updateMask: mask,
          },
        });
      }

      for (const geoId of op.locations_to_add) {
        mutateOperations.push({
          campaignCriterionOperation: {
            create: {
              campaign: campRn,
              location: { geoTargetConstant: `geoTargetConstants/${geoId}` },
            },
          },
        });
      }

      for (const geoId of op.locations_to_remove) {
        const critRn = contextoAtual.locCriterionPorCampanhaEGeo.get(`${op.campaign_id}|${geoId}`);
        if (critRn) {
          mutateOperations.push({
            campaignCriterionOperation: {
              remove: critRn,
            },
          });
        }
      }

      for (const addAd of op.ads_to_add) {
        mutateOperations.push({
          adGroupAdOperation: {
            create: {
              adGroup: `customers/${cid}/adGroups/${addAd.ad_group_id}`,
              status: "ENABLED",
              ad: {
                finalUrls: addAd.rsa.final_urls,
                responsiveSearchAd: {
                  headlines: addAd.rsa.headlines.map((text) => ({ text })),
                  descriptions: addAd.rsa.descriptions.map((text) => ({ text })),
                  ...(addAd.rsa.path1 ? { path1: addAd.rsa.path1 } : {}),
                  ...(addAd.rsa.path2 ? { path2: addAd.rsa.path2 } : {}),
                },
              },
            },
          },
        });
      }

      for (const updAd of op.ads_to_update) {
        mutateOperations.push({
          adOperation: {
            update: {
              resourceName: `customers/${cid}/ads/${updAd.ad_id}`,
              finalUrls: updAd.rsa.final_urls,
              responsiveSearchAd: {
                headlines: updAd.rsa.headlines.map((text) => ({ text })),
                descriptions: updAd.rsa.descriptions.map((text) => ({ text })),
                ...(updAd.rsa.path1 ? { path1: updAd.rsa.path1 } : {}),
                ...(updAd.rsa.path2 ? { path2: updAd.rsa.path2 } : {}),
              },
            },
            updateMask:
              "finalUrls,responsiveSearchAd.headlines,responsiveSearchAd.descriptions,responsiveSearchAd.path1,responsiveSearchAd.path2",
          },
        });
      }

      for (const addKw of op.keywords_to_add) {
        mutateOperations.push({
          adGroupCriterionOperation: {
            create: {
              adGroup: `customers/${cid}/adGroups/${addKw.ad_group_id}`,
              status: "ENABLED",
              keyword: { text: addKw.keyword.text, matchType: addKw.keyword.match_type },
              ...(addKw.keyword.cpc_bid_brl
                ? { cpcBidMicros: microsDeBrl(addKw.keyword.cpc_bid_brl) }
                : {}),
            },
          },
        });
      }

      for (const updKw of op.keywords_to_update) {
        const masks: string[] = [];
        const updateObj: Record<string, unknown> = {
          resourceName: `customers/${cid}/adGroupCriteria/${updKw.ad_group_id}~${updKw.criterion_id}`,
        };
        if (updKw.cpc_bid_brl !== undefined) {
          updateObj.cpcBidMicros = microsDeBrl(updKw.cpc_bid_brl);
          masks.push("cpcBidMicros");
        }
        if (updKw.status !== undefined) {
          updateObj.status = updKw.status;
          masks.push("status");
        }
        if (masks.length > 0) {
          mutateOperations.push({
            adGroupCriterionOperation: {
              update: updateObj,
              updateMask: masks.join(","),
            },
          });
        }
      }
      return;
    }

    if (op.type === "set_status") {
      if (op.entity_type === "campaign") {
        mutateOperations.push({
          campaignOperation: {
            update: {
              resourceName: `customers/${cid}/campaigns/${op.entity_id}`,
              status: op.target_status,
            },
            updateMask: "status",
          },
        });
        alvosPosLeitura.push({ type: "campaign", id: op.entity_id });
      } else if (op.entity_type === "ad_group") {
        mutateOperations.push({
          adGroupOperation: {
            update: {
              resourceName: `customers/${cid}/adGroups/${op.entity_id}`,
              status: op.target_status,
            },
            updateMask: "status",
          },
        });
        alvosPosLeitura.push({ type: "ad_group", id: op.entity_id });
      } else if (op.entity_type === "ad") {
        const agId = op.ad_group_id ?? "";
        mutateOperations.push({
          adGroupAdOperation: {
            update: {
              resourceName: `customers/${cid}/adGroupAds/${agId}~${op.entity_id}`,
              status: op.target_status,
            },
            updateMask: "status",
          },
        });
        alvosPosLeitura.push({ type: "ad", id: op.entity_id, parent_campaign_id: agId });
      } else if (op.entity_type === "keyword") {
        const agId = op.ad_group_id ?? "";
        mutateOperations.push({
          adGroupCriterionOperation: {
            update: {
              resourceName: `customers/${cid}/adGroupCriteria/${agId}~${op.entity_id}`,
              status: op.target_status,
            },
            updateMask: "status",
          },
        });
        alvosPosLeitura.push({ type: "keyword", id: op.entity_id, parent_campaign_id: agId });
      }
      return;
    }

    if (op.type === "add_negative_keywords") {
      const filtradas = contextoAtual.negativasFiltradasPorOp.get(idx) ?? op.negatives;
      for (const neg of filtradas) {
        if (op.level === "campaign") {
          mutateOperations.push({
            campaignCriterionOperation: {
              create: {
                campaign: `customers/${cid}/campaigns/${op.campaign_id}`,
                negative: true,
                keyword: { text: neg.text, matchType: neg.match_type },
              },
            },
          });
        } else {
          mutateOperations.push({
            adGroupCriterionOperation: {
              create: {
                adGroup: `customers/${cid}/adGroups/${op.ad_group_id}`,
                negative: true,
                keyword: { text: neg.text, matchType: neg.match_type },
              },
            },
          });
        }
      }
      alvosPosLeitura.push({
        type: "negatives",
        id: op.ad_group_id ?? op.campaign_id,
        parent_campaign_id: op.campaign_id,
      });
    }
  });

  return { mutateOperations, atomic: temTempId, alvosPosLeitura };
}

export interface DepsProporPlano {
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

export type RespostaProporPlano =
  | { ok: true; dados: PlanoPropostoResultado }
  | { ok: false; erro: string; detalhe: string; status_http: number };

export async function proporPlanoGoogleAds(
  deps: DepsProporPlano,
  rawInput: unknown,
): Promise<RespostaProporPlano> {
  const parsed = schemaProporPlano.safeParse(rawInput);
  if (!parsed.success) {
    return {
      ok: false,
      erro: "validation_failed",
      detalhe: parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; "),
      status_http: 422,
    };
  }
  const input = parsed.data;

  if (input.kind === "optimization" && (!input.supporting_data || Object.keys(input.supporting_data).length === 0)) {
    return {
      ok: false,
      erro: "supporting_data_required",
      detalhe: "Em otimizações, informe `supporting_data` com os dados reais que sustentam a mudança.",
      status_http: 422,
    };
  }

  for (const op of input.operations) {
    if (op.type === "set_status" && (op.entity_type === "ad" || op.entity_type === "keyword") && !op.ad_group_id) {
      return {
        ok: false,
        erro: "validation_failed",
        detalhe: `ad_group_id é obrigatório para alterar status de ${op.entity_type}.`,
        status_http: 422,
      };
    }
    if (op.type === "add_negative_keywords" && op.level === "ad_group" && !op.ad_group_id) {
      return {
        ok: false,
        erro: "validation_failed",
        detalhe: "ad_group_id é obrigatório quando level = 'ad_group'.",
        status_http: 422,
      };
    }
  }

  const conexaoRes = await resolverConexaoAutorizadaPiloto(
    deps.admin,
    deps.organizationId,
    input.customer_id,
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
  const conexao: ConexaoGoogleParaApi = conexaoRes.dados;
  const agora = deps.agora ?? new Date();

  const contaRes = await lerContaGoogle(conexao, deps.transporte);
  if (!contaRes.ok) {
    return { ok: false, erro: contaRes.falha, detalhe: contaRes.detalhe, status_http: 422 };
  }
  const conta = contaRes.dados;
  const janelas = calcularJanelasSeteDiasCompletos(conta.fuso, agora);

  const [estadoRes, locsRes, negsRes, kwsMetricsRes] = await Promise.all([
    lerEstadoAtualEntidades(conexao, deps.transporte),
    lerLocalizacoesCampanhas(conexao, undefined, deps.transporte),
    lerNegativasExistentes(conexao, deps.transporte),
    lerPalavrasChave(conexao, janelas.atual, deps.transporte),
  ]);
  if (!estadoRes.ok) return { ok: false, erro: estadoRes.falha, detalhe: estadoRes.detalhe, status_http: 422 };
  if (!locsRes.ok) return { ok: false, erro: locsRes.falha, detalhe: locsRes.detalhe, status_http: 422 };
  if (!negsRes.ok) return { ok: false, erro: negsRes.falha, detalhe: negsRes.detalhe, status_http: 422 };
  if (!kwsMetricsRes.ok) return { ok: false, erro: kwsMetricsRes.falha, detalhe: kwsMetricsRes.detalhe, status_http: 422 };

  const estadoAtual = estadoRes.dados;
  const budgetPorCampanha = new Map<string, string>();
  for (const c of estadoAtual.campaigns.values()) {
    if (c.budget_resource_name) budgetPorCampanha.set(c.id, c.budget_resource_name);
  }
  const locCriterionPorCampanhaEGeo = new Map<string, string>();
  for (const loc of locsRes.dados) {
    const geoNum = loc.geo_target_constant.replace(/\D/g, "");
    if (geoNum && !loc.negativo) {
      locCriterionPorCampanhaEGeo.set(`${loc.campaign_id}|${geoNum}`, loc.resource_name);
    }
  }

  const avaliacaoGasto = avaliarConfirmacaoDeGasto(input.operations, estadoAtual);
  const items_preview: ItemPreviaPlano[] = [];
  const negativasFiltradasPorOp = new Map<number, Array<{ text: string; match_type: MatchTypeGoogle }>>();
  let duplicateNegativesSkipped = 0;
  const conflictWarnings: ConflitoNegativa[] = [];

  input.operations.forEach((op, idx) => {
    const flag = avaliacaoGasto.item_flags.get(idx) ?? {
      requires_campaign_activation: false,
      requires_spend_confirmation: false,
    };

    if (op.type === "create_search_campaign") {
      items_preview.push({
        operation_index: idx,
        operation_type: op.type,
        affected_item: `Nova campanha de Pesquisa: ${op.name}`,
        current_values: { exists: false, status: "NÃO EXISTE" },
        proposed_values: {
          name: op.name,
          status: "PAUSED",
          daily_budget_brl: op.daily_budget_brl,
          bidding: op.bidding,
          location_geo_target_ids: op.location_geo_target_ids,
          excluded_geo_target_ids: op.excluded_geo_target_ids,
          ad_groups_count: op.ad_groups.length,
        },
        requires_campaign_activation: false,
        requires_spend_confirmation: false,
      });
      return;
    }

    if (op.type === "edit_campaign") {
      const atual = estadoAtual.campaigns.get(op.campaign_id);
      if (op.daily_budget_brl !== undefined && !budgetPorCampanha.get(op.campaign_id)) {
        throw new Error(`Campanha ${op.campaign_id} não encontrada ou sem campaign_budget associado.`);
      }
      const locAtuais = locsRes.dados
        .filter((l) => l.campaign_id === op.campaign_id && !l.negativo)
        .map((l) => l.geo_target_constant);

      items_preview.push({
        operation_index: idx,
        operation_type: op.type,
        affected_item: `Campanha ${atual?.nome ?? op.campaign_id} (${op.campaign_id})`,
        current_values: {
          daily_budget_brl: atual?.orcamento_diario_brl ?? null,
          estrategia_lance: atual?.estrategia_lance ?? null,
          target_cpa_brl: atual?.target_cpa_brl ?? null,
          locations: locAtuais,
        },
        proposed_values: {
          ...(op.daily_budget_brl !== undefined ? { daily_budget_brl: op.daily_budget_brl } : {}),
          ...(op.bidding ? { bidding: op.bidding } : {}),
          ...(op.locations_to_add.length ? { locations_to_add: op.locations_to_add } : {}),
          ...(op.locations_to_remove.length ? { locations_to_remove: op.locations_to_remove } : {}),
          ...(op.ads_to_add.length ? { ads_to_add: op.ads_to_add.length } : {}),
          ...(op.ads_to_update.length ? { ads_to_update: op.ads_to_update.length } : {}),
          ...(op.keywords_to_add.length ? { keywords_to_add: op.keywords_to_add.length } : {}),
          ...(op.keywords_to_update.length ? { keywords_to_update: op.keywords_to_update } : {}),
        },
        requires_campaign_activation: flag.requires_campaign_activation,
        requires_spend_confirmation: flag.requires_spend_confirmation,
        ...(flag.reason ? { spend_confirmation_reason: flag.reason } : {}),
      });
      return;
    }

    if (op.type === "set_status") {
      let nomeItem = `${op.entity_type} ${op.entity_id}`;
      let statusAtual = "DESCONHECIDO";
      let parentInfo: Record<string, unknown> = {};

      if (op.entity_type === "campaign") {
        const c = estadoAtual.campaigns.get(op.entity_id);
        if (c) {
          nomeItem = `Campanha ${c.nome} (${c.id})`;
          statusAtual = c.status;
        }
      } else if (op.entity_type === "ad_group") {
        const ag = estadoAtual.ad_groups.get(op.entity_id);
        if (ag) {
          nomeItem = `Grupo ${ag.nome} (${ag.id})`;
          statusAtual = ag.status;
          parentInfo = { campaign_id: ag.campaign_id, campaign_status: ag.campaign_status };
        }
      } else if (op.entity_type === "ad") {
        const ad = estadoAtual.ads.get(`${op.ad_group_id ?? ""}~${op.entity_id}`);
        if (ad) {
          nomeItem = `Anúncio ${ad.ad_id} (Grupo ${ad.ad_group_name})`;
          statusAtual = ad.status;
          parentInfo = {
            campaign_id: ad.campaign_id,
            campaign_status: ad.campaign_status,
            ad_group_status: ad.ad_group_status,
          };
        }
      } else if (op.entity_type === "keyword") {
        const kw = estadoAtual.keywords.get(`${op.ad_group_id ?? ""}~${op.entity_id}`);
        if (kw) {
          nomeItem = `Palavra-chave "${kw.texto}" [${kw.correspondencia}] (${kw.criterion_id})`;
          statusAtual = kw.status;
          parentInfo = {
            campaign_id: kw.campaign_id,
            campaign_status: kw.campaign_status,
            ad_group_status: kw.ad_group_status,
          };
        }
      }

      items_preview.push({
        operation_index: idx,
        operation_type: op.type,
        affected_item: nomeItem,
        current_values: { status: statusAtual, ...parentInfo },
        proposed_values: { status: op.target_status },
        requires_campaign_activation: flag.requires_campaign_activation,
        requires_spend_confirmation: flag.requires_spend_confirmation,
        ...(flag.reason ? { spend_confirmation_reason: flag.reason } : {}),
      });
      return;
    }

    if (op.type === "add_negative_keywords") {
      const atualCamp = estadoAtual.campaigns.get(op.campaign_id);
      const positivasList: PalavraChaveGoogle[] =
        kwsMetricsRes.dados.length > 0
          ? kwsMetricsRes.dados
          : Array.from(estadoAtual.keywords.values()).map((k) => ({
              criterion_id: k.criterion_id,
              resource_name: "",
              campaign_id: k.campaign_id,
              campaign_name: k.campaign_name,
              ad_group_id: k.ad_group_id,
              ad_group_name: k.ad_group_name,
              texto: k.texto,
              correspondencia: k.correspondencia,
              status: k.status,
              cpc_bid_brl: null,
              impressoes: 0,
              cliques: 0,
              gasto_brl: 0,
              conversoes: 0,
              todas_conversoes: 0,
              cpa: null,
              cpa_formatado: "—",
            }));

      const { checks, aplicaveis } = verificarDuplicatasEConflitosNegativas(op, negsRes.dados, positivasList);
      negativasFiltradasPorOp.set(idx, aplicaveis);
      const dups = checks.filter((c) => c.duplicate).length;
      duplicateNegativesSkipped += dups;
      for (const c of checks) {
        if (c.conflicting_positive_keywords.length > 0) {
          conflictWarnings.push(c);
        }
      }

      items_preview.push({
        operation_index: idx,
        operation_type: op.type,
        affected_item:
          op.level === "campaign"
            ? `Negativas na campanha ${atualCamp?.nome ?? op.campaign_id}`
            : `Negativas no grupo ${op.ad_group_id} (campanha ${atualCamp?.nome ?? op.campaign_id})`,
        current_values: {
          existing_negatives_count: negsRes.dados.filter((n) => n.campaign_id === op.campaign_id).length,
        },
        proposed_values: {
          negatives_to_add: aplicaveis,
          duplicates_ignored: dups,
        },
        requires_campaign_activation: false,
        requires_spend_confirmation: false,
        duplicate_and_conflict_checks: checks,
      });
    }
  });

  const compiled = compilarMutateOperations(conta.customer_id, input.operations, {
    budgetPorCampanha,
    locCriterionPorCampanhaEGeo,
    negativasFiltradasPorOp,
  });

  let googleValidation: { validate_only: true; ok: boolean; error_detail?: string } = {
    validate_only: true,
    ok: true,
  };

  if (compiled.mutateOperations.length > 0) {
    const valRes = await executarMutateGoogleAds(
      conexao,
      "googleAds:mutate",
      {
        validateOnly: true,
        mutateOperations: compiled.mutateOperations,
      },
      deps.transporte,
    );
    if (!valRes.ok) {
      googleValidation = { validate_only: true, ok: false, error_detail: valRes.detalhe };
    }
  } else {
    googleValidation = {
      validate_only: true,
      ok: true,
      error_detail: "Todas as negativas propostas já existiam na conta (0 mutações pendentes).",
    };
  }

  const expiresAt = new Date(agora.getTime() + 24 * 60 * 60 * 1000).toISOString();
  const payloadCanonico = {
    organization_id: deps.organizationId,
    customer_id: conta.customer_id,
    login_customer_id: conexao.loginCustomerId,
    kind: input.kind,
    reason: input.reason,
    supporting_data: input.supporting_data ?? null,
    operations: input.operations,
    mutate_operations: compiled.mutateOperations,
    requires_campaign_activation: avaliacaoGasto.requires_campaign_activation,
    requires_spend_confirmation: avaliacaoGasto.requires_spend_confirmation,
  };

  const { plan_hash, review_reference } = calcularHashDoPlano(payloadCanonico);

  const planPayloadJson = {
    ...payloadCanonico,
    items_preview,
    alvos_pos_leitura: compiled.alvosPosLeitura,
    atomic: compiled.atomic,
    duplicate_negatives_skipped: duplicateNegativesSkipped,
    conflict_warnings: conflictWarnings,
    spend_confirmation_reasons: avaliacaoGasto.spend_reasons,
    google_validation: googleValidation,
  };

  const summary = `${input.kind} em ${conta.nome} (${conta.customer_id}): ${items_preview.map((i) => i.affected_item).join("; ")}`.slice(
    0,
    500,
  );

  const { data: inserted, error: insertError } = await deps.admin
    .from("google_ads_change_plans")
    .insert({
      organization_id: deps.organizationId,
      customer_id: conta.customer_id,
      login_customer_id: conexao.loginCustomerId,
      plan_hash,
      review_reference,
      status: "proposed",
      requires_campaign_activation: avaliacaoGasto.requires_campaign_activation,
      requires_spend_confirmation: avaliacaoGasto.requires_spend_confirmation,
      summary,
      plan_payload: planPayloadJson,
      created_by_actor: deps.actor,
      expires_at: expiresAt,
    })
    .select("id")
    .single();

  if (insertError || !inserted?.id) {
    return {
      ok: false,
      erro: "plan_persistence_failed",
      detalhe: `Falha ao registrar plano de aprovação no banco: ${insertError?.message ?? "erro desconhecido"}`,
      status_http: 500,
    };
  }

  await audit({
    action: "google_ads.plan_proposed",
    organizationId: deps.organizationId,
    actorUserId: deps.actorUserId ?? null,
    actorApiTokenId: deps.actorApiTokenId ?? null,
    requestId: deps.requestId ?? null,
    resourceType: "google_ads_change_plan",
    resourceId: inserted.id,
    metadata: {
      customer_id: conta.customer_id,
      kind: input.kind,
      plan_hash,
      review_reference,
      operations_count: compiled.mutateOperations.length,
      requires_campaign_activation: avaliacaoGasto.requires_campaign_activation,
      requires_spend_confirmation: avaliacaoGasto.requires_spend_confirmation,
      validate_only_ok: googleValidation.ok,
    },
  });

  const liveEnabled = execucaoRealPilotoHabilitadaParaConta(
    conta.customer_id,
    deps.liveExecutionEnabledOverride,
    deps.liveExecutionCustomersOverride,
  );
  const spendNotice = avaliacaoGasto.requires_spend_confirmation
    ? ` ⚠️ Inclui reativação/ativação capaz de gerar gasto (${avaliacaoGasto.spend_reasons.join(" | ")}) — exigirá confirmação explícita de gasto.`
    : "";

  return {
    ok: true,
    dados: {
      plan_id: inserted.id,
      plan_hash,
      review_reference,
      status: "proposed",
      expires_at: expiresAt,
      requires_campaign_activation: avaliacaoGasto.requires_campaign_activation,
      requires_spend_confirmation: avaliacaoGasto.requires_spend_confirmation,
      spend_confirmation_reasons: avaliacaoGasto.spend_reasons,
      live_execution_enabled: liveEnabled,
      execution_mode_available: liveEnabled ? "human_approval_required" : "dry_run_only",
      account: {
        customer_id: conta.customer_id,
        descriptive_name: conta.nome,
        login_customer_id: conexao.loginCustomerId,
      },
      kind: input.kind,
      reason: input.reason,
      supporting_data: input.supporting_data ?? null,
      items_preview,
      duplicate_negatives_skipped: duplicateNegativesSkipped,
      conflict_warnings: conflictWarnings,
      google_validation: googleValidation,
      approval_prompt:
        `Prévia ${review_reference} salva sem gravar nada na conta (${googleValidation.ok ? "validateOnly OK" : "alerta na validação"}). ` +
        `O agente NÃO pode autoaprovar este plano: para testar validação sem gravar, execute com dry_run=true. ` +
        `A gravação real na conta exige aprovação humana verificável no SegueVenda (/app/ads/google?aba=planos) vinculada ao hash ${plan_hash}, GOOGLE_ADS_PILOT_LIVE_EXECUTION_ENABLED=true e ${conta.customer_id} incluído em GOOGLE_ADS_PILOT_LIVE_EXECUTION_CUSTOMERS.${spendNotice}`,
    },
  };
}
