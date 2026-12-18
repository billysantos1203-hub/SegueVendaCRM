/**
 * Leitores completos (somente leitura) do piloto Google Ads:
 * campanhas, localizações, grupos de anúncios, anúncios responsivos (RSA),
 * palavras-chave cadastradas, termos de pesquisa, negativas existentes e ações de conversão.
 */
import type { ConexaoGoogleParaApi, RespostaDaApiGoogle } from "./api-google-ads";
import { executarGaqlStream, type DepsTransporteGoogleAds } from "./piloto-escopo";

export interface PeriodoDatas {
  de: string;
  ate: string;
}

export interface InfoContaGoogleAds {
  customer_id: string;
  nome: string;
  fuso: string;
  moeda: string;
  status: string;
}

export interface MetricasLinhaGoogleAds {
  impressoes: number;
  cliques: number;
  gasto_brl: number;
  conversoes: number;
  todas_conversoes: number;
  cpa: number | null;
  cpa_formatado: string;
}

export interface CampanhaGoogleDetalhe extends MetricasLinhaGoogleAds {
  id: string;
  resource_name: string;
  nome: string;
  status: string;
  canal: string;
  estrategia_lance: string;
  target_cpa_brl: number | null;
  budget_resource_name: string;
  orcamento_diario_brl: number | null;
  redes: {
    google_search: boolean;
    search_network: boolean;
    content_network: boolean;
  };
}

export interface LocalizacaoCampanha {
  criterion_id: string;
  resource_name: string;
  campaign_id: string;
  campaign_name: string;
  geo_target_constant: string;
  negativo: boolean;
}

export interface GrupoAnuncioGoogle extends MetricasLinhaGoogleAds {
  id: string;
  resource_name: string;
  campaign_id: string;
  campaign_name: string;
  nome: string;
  status: string;
  cpc_bid_brl: number | null;
}

export interface AnuncioResponsivoGoogle extends MetricasLinhaGoogleAds {
  ad_id: string;
  resource_name: string;
  campaign_id: string;
  campaign_name: string;
  ad_group_id: string;
  ad_group_name: string;
  tipo: string;
  status: string;
  forca: string;
  urls_finais: string[];
  titulos: string[];
  descricoes: string[];
  path1: string | null;
  path2: string | null;
}

export interface PalavraChaveGoogle extends MetricasLinhaGoogleAds {
  criterion_id: string;
  resource_name: string;
  campaign_id: string;
  campaign_name: string;
  ad_group_id: string;
  ad_group_name: string;
  texto: string;
  correspondencia: string;
  status: string;
  cpc_bid_brl: number | null;
}

export interface TermoPesquisaGoogle extends MetricasLinhaGoogleAds {
  termo: string;
  status_termo: string;
  campaign_id: string;
  campaign_name: string;
  ad_group_id: string;
  ad_group_name: string;
}

export interface AcaoConversaoDefinicao {
  resource_name: string;
  nome: string;
  categoria: string;
  tipo: string;
  status: string;
  primaria_no_objetivo: boolean;
}

export interface AcaoConversaoPeriodo {
  resource_name: string;
  nome: string;
  categoria: string;
  conversoes: number;
  todas_conversoes: number;
  compoe_cpa: boolean;
}

export interface NegativaExistenteGoogle {
  nivel: "campaign" | "ad_group";
  campaign_id: string;
  campaign_name: string;
  ad_group_id: string | null;
  ad_group_name: string | null;
  texto: string;
  correspondencia: string;
}

export interface EstadoCampanhaAtual {
  id: string;
  resource_name: string;
  nome: string;
  status: string;
  estrategia_lance: string;
  target_cpa_brl: number | null;
  budget_resource_name: string;
  orcamento_diario_brl: number | null;
}

export interface EstadoGrupoAtual {
  id: string;
  nome: string;
  status: string;
  campaign_id: string;
  campaign_name: string;
  campaign_status: string;
}

export interface EstadoAnuncioAtual {
  ad_id: string;
  ad_group_id: string;
  ad_group_name: string;
  ad_group_status: string;
  campaign_id: string;
  campaign_name: string;
  campaign_status: string;
  status: string;
}

export interface EstadoPalavraChaveAtual {
  criterion_id: string;
  texto: string;
  correspondencia: string;
  ad_group_id: string;
  ad_group_name: string;
  ad_group_status: string;
  campaign_id: string;
  campaign_name: string;
  campaign_status: string;
  status: string;
}

export interface EstadoAtualEntidadesGoogle {
  campaigns: Map<string, EstadoCampanhaAtual>;
  ad_groups: Map<string, EstadoGrupoAtual>;
  ads: Map<string, EstadoAnuncioAtual>;
  keywords: Map<string, EstadoPalavraChaveAtual>;
}

export interface RelatorioPeriodoGoogleAds {
  periodo: PeriodoDatas;
  totais: MetricasLinhaGoogleAds;
  acoes_de_conversao: AcaoConversaoPeriodo[];
  acoes_que_compoem_cpa: string[];
  acoes_primarias_sem_conversao: string[];
  campanhas: CampanhaGoogleDetalhe[];
  localizacoes: LocalizacaoCampanha[];
  grupos: GrupoAnuncioGoogle[];
  anuncios: AnuncioResponsivoGoogle[];
  palavras_chave: PalavraChaveGoogle[];
  termos_pesquisa: TermoPesquisaGoogle[];
}

export interface RelatorioComparativoGoogleAds {
  conta: InfoContaGoogleAds;
  acoes_habilitadas: AcaoConversaoDefinicao[];
  atual: RelatorioPeriodoGoogleAds;
  anterior: RelatorioPeriodoGoogleAds | null;
  comparativo: {
    variacao_cliques_pct: number | null;
    variacao_gasto_pct: number | null;
    variacao_conversoes_pct: number | null;
    variacao_cpa_pct: number | null;
  } | null;
  lido_em: string;
}

const REGEX_DATA = /^\d{4}-\d{2}-\d{2}$/;
const num = (v: unknown): number => {
  const n = Number(v ?? 0);
  return Number.isFinite(n) ? n : 0;
};
const arred2 = (v: number): number => Math.round(v * 100) / 100;

export function formatarCpa(gastoBrl: number, conversoes: number): { cpa: number | null; cpa_formatado: string } {
  if (!conversoes || conversoes <= 0) {
    return { cpa: null, cpa_formatado: "—" };
  }
  const cpa = arred2(gastoBrl / conversoes);
  return {
    cpa,
    cpa_formatado: `R$ ${cpa.toFixed(2).replace(".", ",")}`,
  };
}

function montarMetricas(m?: Record<string, unknown>): MetricasLinhaGoogleAds {
  const impressoes = Math.round(num(m?.impressions));
  const cliques = Math.round(num(m?.clicks));
  const gasto_brl = arred2(num(m?.costMicros) / 1_000_000);
  const conversoes = arred2(num(m?.conversions));
  const todas_conversoes = arred2(num(m?.allConversions));
  const { cpa, cpa_formatado } = formatarCpa(gasto_brl, conversoes);
  return { impressoes, cliques, gasto_brl, conversoes, todas_conversoes, cpa, cpa_formatado };
}

function dataNoFuso(agora: Date, timeZone: string): string {
  const fmt = new Intl.DateTimeFormat("en-CA", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  });
  return fmt.format(agora);
}

function deslocarDias(isoDate: string, deltaDias: number): string {
  const [y, m, d] = isoDate.split("-").map(Number);
  const dt = new Date(Date.UTC(y!, m! - 1, d! + deltaDias));
  return dt.toISOString().slice(0, 10);
}

/**
 * Calcula os últimos 7 dias completos (terminando ontem no fuso da conta)
 * e os 7 dias imediatamente anteriores.
 */
export function calcularJanelasSeteDiasCompletos(
  timeZone = "America/Sao_Paulo",
  agora: Date = new Date(),
): { atual: PeriodoDatas; anterior: PeriodoDatas } {
  let hojeConta: string;
  try {
    hojeConta = dataNoFuso(agora, timeZone);
  } catch {
    hojeConta = dataNoFuso(agora, "America/Sao_Paulo");
  }
  const ateAtual = deslocarDias(hojeConta, -1);
  const deAtual = deslocarDias(ateAtual, -6);
  const ateAnterior = deslocarDias(deAtual, -1);
  const deAnterior = deslocarDias(ateAnterior, -6);
  return {
    atual: { de: deAtual, ate: ateAtual },
    anterior: { de: deAnterior, ate: ateAnterior },
  };
}

export function periodoAnteriorEquivalente(periodo: PeriodoDatas): PeriodoDatas {
  const ini = Date.parse(`${periodo.de}T00:00:00Z`);
  const fim = Date.parse(`${periodo.ate}T00:00:00Z`);
  const dias = Math.max(1, Math.round((fim - ini) / 86_400_000) + 1);
  const ateAnterior = deslocarDias(periodo.de, -1);
  const deAnterior = deslocarDias(ateAnterior, -(dias - 1));
  return { de: deAnterior, ate: ateAnterior };
}

function validarPeriodo(p: PeriodoDatas): boolean {
  return REGEX_DATA.test(p.de) && REGEX_DATA.test(p.ate) && p.de <= p.ate;
}

export async function lerContaGoogle(
  conexao: ConexaoGoogleParaApi,
  deps?: DepsTransporteGoogleAds,
): Promise<RespostaDaApiGoogle<InfoContaGoogleAds>> {
  const q =
    "SELECT customer.id, customer.descriptive_name, customer.time_zone, customer.currency_code, customer.status FROM customer LIMIT 1";
  const r = await executarGaqlStream<Record<string, unknown>>(conexao, q, deps);
  if (!r.ok) return r;
  const c = (r.dados[0]?.customer ?? {}) as Record<string, unknown>;
  return {
    ok: true,
    dados: {
      customer_id: String(c.id ?? conexao.customerId),
      nome: String(c.descriptiveName ?? conexao.customerId),
      fuso: String(c.timeZone ?? "America/Sao_Paulo"),
      moeda: String(c.currencyCode ?? "BRL"),
      status: String(c.status ?? "ENABLED"),
    },
  };
}

export async function lerCampanhasCompletas(
  conexao: ConexaoGoogleParaApi,
  periodo: PeriodoDatas,
  deps?: DepsTransporteGoogleAds,
): Promise<RespostaDaApiGoogle<CampanhaGoogleDetalhe[]>> {
  if (!validarPeriodo(periodo)) {
    return { ok: false, falha: "recusado", detalhe: "Período inválido." };
  }
  const q = `
    SELECT campaign.id, campaign.resource_name, campaign.name, campaign.status,
           campaign.advertising_channel_type, campaign.bidding_strategy_type,
           campaign.maximize_conversions.target_cpa_micros,
           campaign.campaign_budget, campaign_budget.amount_micros,
           campaign.network_settings.target_google_search,
           campaign.network_settings.target_search_network,
           campaign.network_settings.target_content_network,
           metrics.impressions, metrics.clicks, metrics.cost_micros,
           metrics.conversions, metrics.all_conversions
    FROM campaign
    WHERE segments.date BETWEEN '${periodo.de}' AND '${periodo.ate}'
      AND campaign.status != 'REMOVED'
    ORDER BY metrics.cost_micros DESC
  `;
  const r = await executarGaqlStream<Record<string, unknown>>(conexao, q, deps);
  if (!r.ok) return r;

  const campanhas: CampanhaGoogleDetalhe[] = r.dados.map((row) => {
    const c = (row.campaign ?? {}) as Record<string, unknown>;
    const b = (row.campaignBudget ?? {}) as Record<string, unknown>;
    const mc = (c.maximizeConversions ?? {}) as Record<string, unknown>;
    const ns = (c.networkSettings ?? {}) as Record<string, unknown>;
    const m = (row.metrics ?? {}) as Record<string, unknown>;
    const metricas = montarMetricas(m);
    const budgetMicros = b.amountMicros !== undefined ? num(b.amountMicros) : null;
    const targetCpaMicros = mc.targetCpaMicros !== undefined ? num(mc.targetCpaMicros) : null;
    return {
      id: String(c.id ?? ""),
      resource_name: String(c.resourceName ?? ""),
      nome: String(c.name ?? ""),
      status: String(c.status ?? ""),
      canal: String(c.advertisingChannelType ?? "SEARCH"),
      estrategia_lance: String(c.biddingStrategyType ?? ""),
      target_cpa_brl: targetCpaMicros && targetCpaMicros > 0 ? arred2(targetCpaMicros / 1_000_000) : null,
      budget_resource_name: String(c.campaignBudget ?? ""),
      orcamento_diario_brl: budgetMicros !== null ? arred2(budgetMicros / 1_000_000) : null,
      redes: {
        google_search: Boolean(ns.targetGoogleSearch ?? true),
        search_network: Boolean(ns.targetSearchNetwork ?? false),
        content_network: Boolean(ns.targetContentNetwork ?? false),
      },
      ...metricas,
    };
  });
  return { ok: true, dados: campanhas };
}

export async function lerLocalizacoesCampanhas(
  conexao: ConexaoGoogleParaApi,
  campaignId?: string,
  deps?: DepsTransporteGoogleAds,
): Promise<RespostaDaApiGoogle<LocalizacaoCampanha[]>> {
  const filtroCamp = campaignId ? `AND campaign.id = ${campaignId.replace(/\D/g, "")}` : "";
  const q = `
    SELECT campaign.id, campaign.name, campaign_criterion.criterion_id,
           campaign_criterion.resource_name, campaign_criterion.negative,
           campaign_criterion.location.geo_target_constant
    FROM campaign_criterion
    WHERE campaign_criterion.type = 'LOCATION'
      AND campaign.status != 'REMOVED'
      ${filtroCamp}
  `;
  const r = await executarGaqlStream<Record<string, unknown>>(conexao, q, deps);
  if (!r.ok) return r;

  return {
    ok: true,
    dados: r.dados.map((row) => {
      const c = (row.campaign ?? {}) as Record<string, unknown>;
      const cc = (row.campaignCriterion ?? {}) as Record<string, unknown>;
      const loc = (cc.location ?? {}) as Record<string, unknown>;
      return {
        criterion_id: String(cc.criterionId ?? ""),
        resource_name: String(cc.resourceName ?? ""),
        campaign_id: String(c.id ?? ""),
        campaign_name: String(c.name ?? ""),
        geo_target_constant: String(loc.geoTargetConstant ?? ""),
        negativo: Boolean(cc.negative ?? false),
      };
    }),
  };
}

export async function lerGruposDeAnuncios(
  conexao: ConexaoGoogleParaApi,
  periodo: PeriodoDatas,
  deps?: DepsTransporteGoogleAds,
): Promise<RespostaDaApiGoogle<GrupoAnuncioGoogle[]>> {
  if (!validarPeriodo(periodo)) {
    return { ok: false, falha: "recusado", detalhe: "Período inválido." };
  }
  const q = `
    SELECT campaign.id, campaign.name,
           ad_group.id, ad_group.resource_name, ad_group.name, ad_group.status, ad_group.cpc_bid_micros,
           metrics.impressions, metrics.clicks, metrics.cost_micros,
           metrics.conversions, metrics.all_conversions
    FROM ad_group
    WHERE segments.date BETWEEN '${periodo.de}' AND '${periodo.ate}'
      AND campaign.status != 'REMOVED'
      AND ad_group.status != 'REMOVED'
    ORDER BY metrics.cost_micros DESC
  `;
  const r = await executarGaqlStream<Record<string, unknown>>(conexao, q, deps);
  if (!r.ok) return r;

  return {
    ok: true,
    dados: r.dados.map((row) => {
      const c = (row.campaign ?? {}) as Record<string, unknown>;
      const ag = (row.adGroup ?? {}) as Record<string, unknown>;
      const cpcMicros = ag.cpcBidMicros !== undefined ? num(ag.cpcBidMicros) : null;
      return {
        id: String(ag.id ?? ""),
        resource_name: String(ag.resourceName ?? ""),
        campaign_id: String(c.id ?? ""),
        campaign_name: String(c.name ?? ""),
        nome: String(ag.name ?? ""),
        status: String(ag.status ?? ""),
        cpc_bid_brl: cpcMicros && cpcMicros > 0 ? arred2(cpcMicros / 1_000_000) : null,
        ...montarMetricas((row.metrics ?? {}) as Record<string, unknown>),
      };
    }),
  };
}

export async function lerAnunciosResponsivos(
  conexao: ConexaoGoogleParaApi,
  periodo: PeriodoDatas,
  deps?: DepsTransporteGoogleAds,
): Promise<RespostaDaApiGoogle<AnuncioResponsivoGoogle[]>> {
  if (!validarPeriodo(periodo)) {
    return { ok: false, falha: "recusado", detalhe: "Período inválido." };
  }
  const q = `
    SELECT campaign.id, campaign.name,
           ad_group.id, ad_group.name,
           ad_group_ad.resource_name, ad_group_ad.status, ad_group_ad.ad_strength,
           ad_group_ad.ad.id, ad_group_ad.ad.type, ad_group_ad.ad.final_urls,
           ad_group_ad.ad.responsive_search_ad.headlines,
           ad_group_ad.ad.responsive_search_ad.descriptions,
           ad_group_ad.ad.responsive_search_ad.path1,
           ad_group_ad.ad.responsive_search_ad.path2,
           metrics.impressions, metrics.clicks, metrics.cost_micros,
           metrics.conversions, metrics.all_conversions
    FROM ad_group_ad
    WHERE segments.date BETWEEN '${periodo.de}' AND '${periodo.ate}'
      AND campaign.status != 'REMOVED'
      AND ad_group.status != 'REMOVED'
      AND ad_group_ad.status != 'REMOVED'
    ORDER BY metrics.cost_micros DESC
    LIMIT 200
  `;
  const r = await executarGaqlStream<Record<string, unknown>>(conexao, q, deps);
  if (!r.ok) return r;

  return {
    ok: true,
    dados: r.dados.map((row) => {
      const c = (row.campaign ?? {}) as Record<string, unknown>;
      const ag = (row.adGroup ?? {}) as Record<string, unknown>;
      const aga = (row.adGroupAd ?? {}) as Record<string, unknown>;
      const ad = (aga.ad ?? {}) as Record<string, unknown>;
      const rsa = (ad.responsiveSearchAd ?? {}) as Record<string, unknown>;
      const extrairTextos = (arr: unknown): string[] =>
        Array.isArray(arr)
          ? arr
              .map((item) => (item && typeof item === "object" ? String((item as { text?: unknown }).text ?? "") : ""))
              .filter(Boolean)
          : [];
      return {
        ad_id: String(ad.id ?? ""),
        resource_name: String(aga.resourceName ?? ""),
        campaign_id: String(c.id ?? ""),
        campaign_name: String(c.name ?? ""),
        ad_group_id: String(ag.id ?? ""),
        ad_group_name: String(ag.name ?? ""),
        tipo: String(ad.type ?? ""),
        status: String(aga.status ?? ""),
        forca: String(aga.adStrength ?? "UNSPECIFIED"),
        urls_finais: Array.isArray(ad.finalUrls) ? ad.finalUrls.map(String) : [],
        titulos: extrairTextos(rsa.headlines),
        descricoes: extrairTextos(rsa.descriptions),
        path1: rsa.path1 ? String(rsa.path1) : null,
        path2: rsa.path2 ? String(rsa.path2) : null,
        ...montarMetricas((row.metrics ?? {}) as Record<string, unknown>),
      };
    }),
  };
}

export async function lerPalavrasChave(
  conexao: ConexaoGoogleParaApi,
  periodo: PeriodoDatas,
  deps?: DepsTransporteGoogleAds,
): Promise<RespostaDaApiGoogle<PalavraChaveGoogle[]>> {
  if (!validarPeriodo(periodo)) {
    return { ok: false, falha: "recusado", detalhe: "Período inválido." };
  }
  const q = `
    SELECT campaign.id, campaign.name,
           ad_group.id, ad_group.name,
           ad_group_criterion.criterion_id, ad_group_criterion.resource_name,
           ad_group_criterion.status, ad_group_criterion.cpc_bid_micros,
           ad_group_criterion.keyword.text, ad_group_criterion.keyword.match_type,
           metrics.impressions, metrics.clicks, metrics.cost_micros,
           metrics.conversions, metrics.all_conversions
    FROM keyword_view
    WHERE segments.date BETWEEN '${periodo.de}' AND '${periodo.ate}'
      AND campaign.status != 'REMOVED'
      AND ad_group.status != 'REMOVED'
      AND ad_group_criterion.status != 'REMOVED'
    ORDER BY metrics.cost_micros DESC
    LIMIT 300
  `;
  const r = await executarGaqlStream<Record<string, unknown>>(conexao, q, deps);
  if (!r.ok) return r;

  return {
    ok: true,
    dados: r.dados.map((row) => {
      const c = (row.campaign ?? {}) as Record<string, unknown>;
      const ag = (row.adGroup ?? {}) as Record<string, unknown>;
      const crit = (row.adGroupCriterion ?? {}) as Record<string, unknown>;
      const kw = (crit.keyword ?? {}) as Record<string, unknown>;
      const cpcMicros = crit.cpcBidMicros !== undefined ? num(crit.cpcBidMicros) : null;
      return {
        criterion_id: String(crit.criterionId ?? ""),
        resource_name: String(crit.resourceName ?? ""),
        campaign_id: String(c.id ?? ""),
        campaign_name: String(c.name ?? ""),
        ad_group_id: String(ag.id ?? ""),
        ad_group_name: String(ag.name ?? ""),
        texto: String(kw.text ?? ""),
        correspondencia: String(kw.matchType ?? ""),
        status: String(crit.status ?? ""),
        cpc_bid_brl: cpcMicros && cpcMicros > 0 ? arred2(cpcMicros / 1_000_000) : null,
        ...montarMetricas((row.metrics ?? {}) as Record<string, unknown>),
      };
    }),
  };
}

export async function lerTermosDePesquisa(
  conexao: ConexaoGoogleParaApi,
  periodo: PeriodoDatas,
  limite = 500,
  deps?: DepsTransporteGoogleAds,
): Promise<RespostaDaApiGoogle<TermoPesquisaGoogle[]>> {
  if (!validarPeriodo(periodo)) {
    return { ok: false, falha: "recusado", detalhe: "Período inválido." };
  }
  const teto = Math.min(Math.max(1, Math.floor(limite)), 2000);
  const q = `
    SELECT campaign.id, campaign.name,
           ad_group.id, ad_group.name,
           search_term_view.search_term, search_term_view.status,
           metrics.impressions, metrics.clicks, metrics.cost_micros,
           metrics.conversions, metrics.all_conversions
    FROM search_term_view
    WHERE segments.date BETWEEN '${periodo.de}' AND '${periodo.ate}'
      AND metrics.clicks > 0
    ORDER BY metrics.cost_micros DESC
    LIMIT ${teto}
  `;
  const r = await executarGaqlStream<Record<string, unknown>>(conexao, q, deps);
  if (!r.ok) return r;

  return {
    ok: true,
    dados: r.dados.map((row) => {
      const c = (row.campaign ?? {}) as Record<string, unknown>;
      const ag = (row.adGroup ?? {}) as Record<string, unknown>;
      const stv = (row.searchTermView ?? {}) as Record<string, unknown>;
      return {
        termo: String(stv.searchTerm ?? ""),
        status_termo: String(stv.status ?? "NONE"),
        campaign_id: String(c.id ?? ""),
        campaign_name: String(c.name ?? ""),
        ad_group_id: String(ag.id ?? ""),
        ad_group_name: String(ag.name ?? ""),
        ...montarMetricas((row.metrics ?? {}) as Record<string, unknown>),
      };
    }),
  };
}

export async function lerDefinicoesAcoesDeConversao(
  conexao: ConexaoGoogleParaApi,
  deps?: DepsTransporteGoogleAds,
): Promise<RespostaDaApiGoogle<AcaoConversaoDefinicao[]>> {
  const q = `
    SELECT conversion_action.resource_name, conversion_action.name,
           conversion_action.category, conversion_action.type,
           conversion_action.status, conversion_action.primary_for_goal
    FROM conversion_action
    WHERE conversion_action.status = 'ENABLED'
  `;
  const r = await executarGaqlStream<Record<string, unknown>>(conexao, q, deps);
  if (!r.ok) return r;
  return {
    ok: true,
    dados: r.dados.map((row) => {
      const ca = (row.conversionAction ?? {}) as Record<string, unknown>;
      return {
        resource_name: String(ca.resourceName ?? ""),
        nome: String(ca.name ?? ""),
        categoria: String(ca.category ?? ""),
        tipo: String(ca.type ?? ""),
        status: String(ca.status ?? ""),
        primaria_no_objetivo: Boolean(ca.primaryForGoal ?? false),
      };
    }),
  };
}

export async function lerAcoesDeConversaoPeriodo(
  conexao: ConexaoGoogleParaApi,
  periodo: PeriodoDatas,
  deps?: DepsTransporteGoogleAds,
): Promise<RespostaDaApiGoogle<AcaoConversaoPeriodo[]>> {
  if (!validarPeriodo(periodo)) {
    return { ok: false, falha: "recusado", detalhe: "Período inválido." };
  }
  const q = `
    SELECT segments.conversion_action, segments.conversion_action_name,
           segments.conversion_action_category,
           metrics.conversions, metrics.all_conversions
    FROM customer
    WHERE segments.date BETWEEN '${periodo.de}' AND '${periodo.ate}'
  `;
  const r = await executarGaqlStream<Record<string, unknown>>(conexao, q, deps);
  if (!r.ok) return r;

  return {
    ok: true,
    dados: r.dados
      .map((row) => {
        const s = (row.segments ?? {}) as Record<string, unknown>;
        const m = (row.metrics ?? {}) as Record<string, unknown>;
        const conversoes = arred2(num(m.conversions));
        const todas_conversoes = arred2(num(m.allConversions));
        return {
          resource_name: String(s.conversionAction ?? ""),
          nome: String(s.conversionActionName ?? ""),
          categoria: String(s.conversionActionCategory ?? ""),
          conversoes,
          todas_conversoes,
          compoe_cpa: conversoes > 0,
        };
      })
      .filter((a) => a.conversoes > 0 || a.todas_conversoes > 0),
  };
}

export async function lerNegativasExistentes(
  conexao: ConexaoGoogleParaApi,
  deps?: DepsTransporteGoogleAds,
): Promise<RespostaDaApiGoogle<NegativaExistenteGoogle[]>> {
  const qCamp = `
    SELECT campaign.id, campaign.name,
           campaign_criterion.keyword.text, campaign_criterion.keyword.match_type
    FROM campaign_criterion
    WHERE campaign_criterion.type = 'KEYWORD'
      AND campaign_criterion.negative = TRUE
      AND campaign.status != 'REMOVED'
  `;
  const qAg = `
    SELECT campaign.id, campaign.name, ad_group.id, ad_group.name,
           ad_group_criterion.keyword.text, ad_group_criterion.keyword.match_type
    FROM ad_group_criterion
    WHERE ad_group_criterion.type = 'KEYWORD'
      AND ad_group_criterion.negative = TRUE
      AND campaign.status != 'REMOVED'
      AND ad_group.status != 'REMOVED'
  `;
  const [rc, rag] = await Promise.all([
    executarGaqlStream<Record<string, unknown>>(conexao, qCamp, deps),
    executarGaqlStream<Record<string, unknown>>(conexao, qAg, deps),
  ]);
  if (!rc.ok) return rc;
  if (!rag.ok) return rag;

  const out: NegativaExistenteGoogle[] = [];
  for (const row of rc.dados) {
    const c = (row.campaign ?? {}) as Record<string, unknown>;
    const cc = (row.campaignCriterion ?? {}) as Record<string, unknown>;
    const kw = (cc.keyword ?? {}) as Record<string, unknown>;
    out.push({
      nivel: "campaign",
      campaign_id: String(c.id ?? ""),
      campaign_name: String(c.name ?? ""),
      ad_group_id: null,
      ad_group_name: null,
      texto: String(kw.text ?? ""),
      correspondencia: String(kw.matchType ?? ""),
    });
  }
  for (const row of rag.dados) {
    const c = (row.campaign ?? {}) as Record<string, unknown>;
    const ag = (row.adGroup ?? {}) as Record<string, unknown>;
    const crit = (row.adGroupCriterion ?? {}) as Record<string, unknown>;
    const kw = (crit.keyword ?? {}) as Record<string, unknown>;
    out.push({
      nivel: "ad_group",
      campaign_id: String(c.id ?? ""),
      campaign_name: String(c.name ?? ""),
      ad_group_id: String(ag.id ?? ""),
      ad_group_name: String(ag.name ?? ""),
      texto: String(kw.text ?? ""),
      correspondencia: String(kw.matchType ?? ""),
    });
  }
  return { ok: true, dados: out };
}

async function lerSnapshotPeriodo(
  conexao: ConexaoGoogleParaApi,
  periodo: PeriodoDatas,
  acoesHabilitadas: AcaoConversaoDefinicao[],
  limiteTermos: number,
  deps?: DepsTransporteGoogleAds,
): Promise<RespostaDaApiGoogle<RelatorioPeriodoGoogleAds>> {
  const [campanhas, localizacoes, grupos, anuncios, palavras, termos, acoes] = await Promise.all([
    lerCampanhasCompletas(conexao, periodo, deps),
    lerLocalizacoesCampanhas(conexao, undefined, deps),
    lerGruposDeAnuncios(conexao, periodo, deps),
    lerAnunciosResponsivos(conexao, periodo, deps),
    lerPalavrasChave(conexao, periodo, deps),
    lerTermosDePesquisa(conexao, periodo, limiteTermos, deps),
    lerAcoesDeConversaoPeriodo(conexao, periodo, deps),
  ]);

  if (!campanhas.ok) return campanhas;
  if (!localizacoes.ok) return localizacoes;
  if (!grupos.ok) return grupos;
  if (!anuncios.ok) return anuncios;
  if (!palavras.ok) return palavras;
  if (!termos.ok) return termos;
  if (!acoes.ok) return acoes;

  const totImpr = campanhas.dados.reduce((s, c) => s + c.impressoes, 0);
  const totCl = campanhas.dados.reduce((s, c) => s + c.cliques, 0);
  const totGasto = arred2(campanhas.dados.reduce((s, c) => s + c.gasto_brl, 0));
  const totConv = arred2(campanhas.dados.reduce((s, c) => s + c.conversoes, 0));
  const totAllConv = arred2(campanhas.dados.reduce((s, c) => s + c.todas_conversoes, 0));
  const { cpa, cpa_formatado } = formatarCpa(totGasto, totConv);

  const acoesComCpa = new Set(acoes.dados.filter((a) => a.compoe_cpa).map((a) => a.nome));
  const acoesPrimariasSemConv = acoesHabilitadas
    .filter((a) => a.primaria_no_objetivo && !acoesComCpa.has(a.nome))
    .map((a) => a.nome);

  return {
    ok: true,
    dados: {
      periodo,
      totais: {
        impressoes: totImpr,
        cliques: totCl,
        gasto_brl: totGasto,
        conversoes: totConv,
        todas_conversoes: totAllConv,
        cpa,
        cpa_formatado,
      },
      acoes_de_conversao: acoes.dados,
      acoes_que_compoem_cpa: Array.from(acoesComCpa),
      acoes_primarias_sem_conversao: acoesPrimariasSemConv,
      campanhas: campanhas.dados,
      localizacoes: localizacoes.dados,
      grupos: grupos.dados,
      anuncios: anuncios.dados,
      palavras_chave: palavras.dados,
      termos_pesquisa: termos.dados,
    },
  };
}

function variacaoPct(atual: number | null, anterior: number | null): number | null {
  if (atual === null || anterior === null || anterior === 0) return null;
  return arred2(((atual - anterior) / anterior) * 100);
}

export async function gerarRelatorioCompletoGoogleAds(
  conexao: ConexaoGoogleParaApi,
  opcoes?: {
    from?: string;
    to?: string;
    compare_previous?: boolean;
    limite_termos?: number;
    agora?: Date;
  },
  deps?: DepsTransporteGoogleAds,
): Promise<RespostaDaApiGoogle<RelatorioComparativoGoogleAds>> {
  const [contaRes, defsRes] = await Promise.all([
    lerContaGoogle(conexao, deps),
    lerDefinicoesAcoesDeConversao(conexao, deps),
  ]);
  if (!contaRes.ok) return contaRes;
  if (!defsRes.ok) return defsRes;

  const conta = contaRes.dados;
  const comparar = opcoes?.compare_previous !== false;
  const limiteTermos = opcoes?.limite_termos ?? 300;

  let periodoAtual: PeriodoDatas;
  let periodoAnterior: PeriodoDatas | null = null;
  if (opcoes?.from && opcoes?.to) {
    periodoAtual = { de: opcoes.from, ate: opcoes.to };
    if (!validarPeriodo(periodoAtual)) {
      return { ok: false, falha: "recusado", detalhe: "Período from/to inválido (use YYYY-MM-DD)." };
    }
    if (comparar) periodoAnterior = periodoAnteriorEquivalente(periodoAtual);
  } else {
    const janelas = calcularJanelasSeteDiasCompletos(conta.fuso, opcoes?.agora);
    periodoAtual = janelas.atual;
    if (comparar) periodoAnterior = janelas.anterior;
  }

  const atualRes = await lerSnapshotPeriodo(conexao, periodoAtual, defsRes.dados, limiteTermos, deps);
  if (!atualRes.ok) return atualRes;

  let anteriorSnap: RelatorioPeriodoGoogleAds | null = null;
  if (periodoAnterior) {
    const antRes = await lerSnapshotPeriodo(conexao, periodoAnterior, defsRes.dados, limiteTermos, deps);
    if (!antRes.ok) return antRes;
    anteriorSnap = antRes.dados;
  }

  const comparativo = anteriorSnap
    ? {
        variacao_cliques_pct: variacaoPct(atualRes.dados.totais.cliques, anteriorSnap.totais.cliques),
        variacao_gasto_pct: variacaoPct(atualRes.dados.totais.gasto_brl, anteriorSnap.totais.gasto_brl),
        variacao_conversoes_pct: variacaoPct(atualRes.dados.totais.conversoes, anteriorSnap.totais.conversoes),
        variacao_cpa_pct: variacaoPct(atualRes.dados.totais.cpa, anteriorSnap.totais.cpa),
      }
    : null;

  return {
    ok: true,
    dados: {
      conta,
      acoes_habilitadas: defsRes.dados,
      atual: atualRes.dados,
      anterior: anteriorSnap,
      comparativo,
      lido_em: (opcoes?.agora ?? new Date()).toISOString(),
    },
  };
}

/**
 * Lê o status estrutural atual de campanhas, grupos, anúncios e palavras-chave
 * SEM filtro de data (inclui entidades PAUSED ou sem impressões recentes).
 */
export async function lerEstadoAtualEntidades(
  conexao: ConexaoGoogleParaApi,
  deps?: DepsTransporteGoogleAds,
): Promise<RespostaDaApiGoogle<EstadoAtualEntidadesGoogle>> {
  const qCamps = `
    SELECT campaign.id, campaign.resource_name, campaign.name, campaign.status,
           campaign.bidding_strategy_type, campaign.maximize_conversions.target_cpa_micros,
           campaign.campaign_budget, campaign_budget.amount_micros
    FROM campaign
    WHERE campaign.status != 'REMOVED'
  `;
  const qGroups = `
    SELECT campaign.id, campaign.name, campaign.status,
           ad_group.id, ad_group.name, ad_group.status
    FROM ad_group
    WHERE campaign.status != 'REMOVED'
      AND ad_group.status != 'REMOVED'
  `;
  const qAds = `
    SELECT campaign.id, campaign.name, campaign.status,
           ad_group.id, ad_group.name, ad_group.status,
           ad_group_ad.ad.id, ad_group_ad.status
    FROM ad_group_ad
    WHERE campaign.status != 'REMOVED'
      AND ad_group.status != 'REMOVED'
      AND ad_group_ad.status != 'REMOVED'
    LIMIT 500
  `;
  const qKws = `
    SELECT campaign.id, campaign.name, campaign.status,
           ad_group.id, ad_group.name, ad_group.status,
           ad_group_criterion.criterion_id, ad_group_criterion.status,
           ad_group_criterion.keyword.text, ad_group_criterion.keyword.match_type
    FROM keyword_view
    WHERE campaign.status != 'REMOVED'
      AND ad_group.status != 'REMOVED'
      AND ad_group_criterion.status != 'REMOVED'
    LIMIT 1000
  `;

  const [rc, rg, ra, rk] = await Promise.all([
    executarGaqlStream<Record<string, unknown>>(conexao, qCamps, deps),
    executarGaqlStream<Record<string, unknown>>(conexao, qGroups, deps),
    executarGaqlStream<Record<string, unknown>>(conexao, qAds, deps),
    executarGaqlStream<Record<string, unknown>>(conexao, qKws, deps),
  ]);

  if (!rc.ok) return rc;
  if (!rg.ok) return rg;
  if (!ra.ok) return ra;
  if (!rk.ok) return rk;

  const campaigns = new Map<string, EstadoCampanhaAtual>();
  for (const row of rc.dados) {
    const c = (row.campaign ?? {}) as Record<string, unknown>;
    const b = (row.campaignBudget ?? {}) as Record<string, unknown>;
    const mc = (c.maximizeConversions ?? {}) as Record<string, unknown>;
    const budgetMicros = b.amountMicros !== undefined ? num(b.amountMicros) : null;
    const targetCpaMicros = mc.targetCpaMicros !== undefined ? num(mc.targetCpaMicros) : null;
    const id = String(c.id ?? "");
    if (!id) continue;
    campaigns.set(id, {
      id,
      resource_name: String(c.resourceName ?? ""),
      nome: String(c.name ?? ""),
      status: String(c.status ?? ""),
      estrategia_lance: String(c.biddingStrategyType ?? ""),
      target_cpa_brl: targetCpaMicros && targetCpaMicros > 0 ? arred2(targetCpaMicros / 1_000_000) : null,
      budget_resource_name: String(c.campaignBudget ?? ""),
      orcamento_diario_brl: budgetMicros !== null ? arred2(budgetMicros / 1_000_000) : null,
    });
  }

  const ad_groups = new Map<string, EstadoGrupoAtual>();
  for (const row of rg.dados) {
    const c = (row.campaign ?? {}) as Record<string, unknown>;
    const ag = (row.adGroup ?? {}) as Record<string, unknown>;
    const id = String(ag.id ?? "");
    if (!id) continue;
    ad_groups.set(id, {
      id,
      nome: String(ag.name ?? ""),
      status: String(ag.status ?? ""),
      campaign_id: String(c.id ?? ""),
      campaign_name: String(c.name ?? ""),
      campaign_status: String(c.status ?? ""),
    });
  }

  const ads = new Map<string, EstadoAnuncioAtual>();
  for (const row of ra.dados) {
    const c = (row.campaign ?? {}) as Record<string, unknown>;
    const ag = (row.adGroup ?? {}) as Record<string, unknown>;
    const aga = (row.adGroupAd ?? {}) as Record<string, unknown>;
    const ad = (aga.ad ?? {}) as Record<string, unknown>;
    const adId = String(ad.id ?? "");
    const agId = String(ag.id ?? "");
    if (!adId || !agId) continue;
    ads.set(`${agId}~${adId}`, {
      ad_id: adId,
      ad_group_id: agId,
      ad_group_name: String(ag.name ?? ""),
      ad_group_status: String(ag.status ?? ""),
      campaign_id: String(c.id ?? ""),
      campaign_name: String(c.name ?? ""),
      campaign_status: String(c.status ?? ""),
      status: String(aga.status ?? ""),
    });
  }

  const keywords = new Map<string, EstadoPalavraChaveAtual>();
  for (const row of rk.dados) {
    const c = (row.campaign ?? {}) as Record<string, unknown>;
    const ag = (row.adGroup ?? {}) as Record<string, unknown>;
    const crit = (row.adGroupCriterion ?? {}) as Record<string, unknown>;
    const kw = (crit.keyword ?? {}) as Record<string, unknown>;
    const critId = String(crit.criterionId ?? "");
    const agId = String(ag.id ?? "");
    if (!critId || !agId) continue;
    keywords.set(`${agId}~${critId}`, {
      criterion_id: critId,
      texto: String(kw.text ?? ""),
      correspondencia: String(kw.matchType ?? ""),
      ad_group_id: agId,
      ad_group_name: String(ag.name ?? ""),
      ad_group_status: String(ag.status ?? ""),
      campaign_id: String(c.id ?? ""),
      campaign_name: String(c.name ?? ""),
      campaign_status: String(c.status ?? ""),
      status: String(crit.status ?? ""),
    });
  }

  return { ok: true, dados: { campaigns, ad_groups, ads, keywords } };
}
