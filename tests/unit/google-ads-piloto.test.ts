import { beforeEach, describe, expect, it, vi } from "vitest";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";

const { auditSpy } = vi.hoisted(() => ({
  auditSpy: vi.fn(),
}));

vi.mock("@/lib/audit", () => ({
  audit: (...args: unknown[]) => auditSpy(...args),
}));

import { createMcpServer } from "@/lib/mcp/server";
import { TOOL_CATALOG } from "@/lib/mcp/tools/catalog";
import {
  classificarTermosParaLimpeza,
  gerarPropostaSemanalGoogleAds,
} from "@/lib/plataformas-de-anuncio/google/otimizacao-semanal";
import {
  execucaoRealPilotoHabilitada,
  execucaoRealPilotoHabilitadaParaConta,
  lerAllowlistClientesPiloto,
  lerAllowlistExecucaoRealPiloto,
  lerAllowlistOrgsPiloto,
  listarContasAutorizadasPiloto,
  PILOT_DEFAULT_CUSTOMER_ID_CLEBER,
  PILOT_DEFAULT_ORG_ID_BGS,
  resolverConexaoAutorizadaPiloto,
} from "@/lib/plataformas-de-anuncio/google/piloto-escopo";
import {
  aprovarPlanoGoogleAdsPorHumano,
  executarPlanoGoogleAds,
} from "@/lib/plataformas-de-anuncio/google/piloto-execucao";
import {
  calcularJanelasSeteDiasCompletos,
  formatarCpa,
  gerarRelatorioCompletoGoogleAds,
} from "@/lib/plataformas-de-anuncio/google/piloto-leitura";
import {
  avaliarConfirmacaoDeGasto,
  calcularHashDoPlano,
  compilarMutateOperations,
  proporPlanoGoogleAds,
  verificarDuplicatasEConflitosNegativas,
} from "@/lib/plataformas-de-anuncio/google/piloto-planos";

const ORG_BGS = PILOT_DEFAULT_ORG_ID_BGS;
const ORG_ABRANGE = "9e34360e-4bc5-47be-a500-925896c1d798";
const OUTRA_ORG = "984903b4-3196-4dba-90c9-965690616986";
const USER_HUMANO = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const CLEBER_CID = PILOT_DEFAULT_CUSTOMER_ID_CLEBER;
const VMBC_CID = "5348458921";
const TOMAZ_CID = "6815667519";
const RONALDO_CID = "6016264388";
const BGS_MCC = "8824067650";
const ABRANGE_MCC = "1017712100";
const ABRANGE_SAMPLE_CID = "2982683100";
const NOVA_CONTA_CID = "7778889990";

const ESCOPO_BGS_CLEBER = {
  allowedOrgIds: lerAllowlistOrgsPiloto(ORG_BGS),
  allowedCustomerIds: lerAllowlistClientesPiloto(CLEBER_CID),
};

interface ContaDub {
  organization_id: string;
  customer_id: string;
  login_customer_id: string | null;
  label: string;
  refresh_token: string;
  agent_access_enabled: boolean;
  agent_admitted_at: string | null;
}

function criarSupabaseDub(opcoes?: {
  contas?: ContaDub[];
}) {
  const contas: ContaDub[] = opcoes?.contas
    ? opcoes.contas.map((c) => ({ ...c }))
    : [
        {
          organization_id: ORG_BGS,
          customer_id: CLEBER_CID,
          login_customer_id: BGS_MCC,
          label: "Cleber Naylor",
          refresh_token: "rt_cleber_secreto",
          agent_access_enabled: true,
          agent_admitted_at: "2026-12-18T12:00:00.000Z",
        },
        {
          organization_id: ORG_BGS,
          customer_id: VMBC_CID,
          login_customer_id: BGS_MCC,
          label: "VMBC - TRAB",
          refresh_token: "rt_vmbc_secreto",
          agent_access_enabled: true,
          agent_admitted_at: "2026-12-18T12:00:00.000Z",
        },
        {
          organization_id: ORG_BGS,
          customer_id: TOMAZ_CID,
          login_customer_id: BGS_MCC,
          label: "Tomaz Adv",
          refresh_token: "rt_tomaz_secreto",
          agent_access_enabled: true,
          agent_admitted_at: "2026-12-18T12:00:00.000Z",
        },
        {
          organization_id: ORG_BGS,
          customer_id: RONALDO_CID,
          login_customer_id: BGS_MCC,
          label: "Ronaldo Machado (Prev)",
          refresh_token: "rt_ronaldo_secreto",
          agent_access_enabled: true,
          agent_admitted_at: "2026-12-18T12:00:00.000Z",
        },
      ];
  const plans = new Map<string, Record<string, unknown>>();
  const idemp = new Map<string, Record<string, unknown>>();
  let planSeq = 1;

  const from = (table: string) => {
    const filtros: Record<string, unknown> = {};
    let exigirRtNaoNulo = false;
    let pendingInsert: Record<string, unknown> | null = null;
    let pendingUpdate: Record<string, unknown> | null = null;

    const builder: Record<string, unknown> = {
      select: () => builder,
      not: (col: string, op: string, val: unknown) => {
        if (table === "google_ads_reporting_accounts" && col === "refresh_token_encrypted" && op === "is" && val === null) {
          exigirRtNaoNulo = true;
        }
        return builder;
      },
      gt: () => builder,
      is: () => builder,
      or: () => builder,
      order: () => builder,
      eq: (col: string, val: unknown) => {
        filtros[col] = val;
        return builder;
      },
      insert: (row: Record<string, unknown>) => {
        if (table === "google_ads_change_plans") {
          const id = `11111111-1111-4111-8111-${String(planSeq++).padStart(12, "0")}`;
          const saved = {
            human_approved_by_user_id: null,
            human_approved_plan_hash: null,
            human_approved_spend_reactivation: false,
            human_approved_at: null,
            ...row,
            id,
          };
          plans.set(id, saved);
          pendingInsert = saved;
        } else if (table === "idempotency_keys") {
          const key = `${row.organization_id}|${row.endpoint}|${row.key}`;
          if (idemp.has(key)) {
            pendingInsert = { __dup: true };
          } else {
            idemp.set(key, { ...row });
            pendingInsert = { ...row };
          }
        }
        return builder;
      },
      update: (patch: Record<string, unknown>) => {
        pendingUpdate = patch;
        return builder;
      },
      delete: () => {
        if (table === "idempotency_keys") {
          const key = `${filtros.organization_id}|${filtros.endpoint}|${filtros.key}`;
          idemp.delete(key);
        }
        return builder;
      },
      maybeSingle: async () => {
        if (table === "google_ads_reporting_accounts") {
          const c = contas.find(
            (x) => x.customer_id === filtros.customer_id && x.organization_id === filtros.organization_id,
          );
          if (!c) return { data: null, error: null };
          return {
            data: {
              customer_id: c.customer_id,
              login_customer_id: c.login_customer_id,
              label: c.label,
              agent_access_enabled: c.agent_access_enabled,
              agent_admitted_at: c.agent_admitted_at,
              refresh_token_encrypted: c.refresh_token ? `enc:${c.refresh_token}` : null,
            },
            error: null,
          };
        }
        if (table === "ad_platform_connections") {
          return { data: null, error: null };
        }
        if (table === "google_ads_change_plans") {
          const row = plans.get(String(filtros.id ?? ""));
          if (!row || row.organization_id !== filtros.organization_id) {
            return { data: null, error: null };
          }
          return { data: row, error: null };
        }
        if (table === "idempotency_keys") {
          const key = `${filtros.organization_id}|${filtros.endpoint}|${filtros.key}`;
          return { data: idemp.get(key) ?? null, error: null };
        }
        return { data: null, error: null };
      },
      single: async () => {
        if (pendingInsert) {
          if ((pendingInsert as { __dup?: boolean }).__dup) {
            return { data: null, error: { code: "23505", message: "duplicate key" } };
          }
          return { data: pendingInsert, error: null };
        }
        return { data: null, error: null };
      },
      then: (resolve: (val: unknown) => void) => {
        if (pendingUpdate && table === "google_ads_change_plans") {
          const id = String(filtros.id ?? "");
          const cur = plans.get(id);
          if (cur && cur.organization_id === filtros.organization_id) {
            plans.set(id, { ...cur, ...pendingUpdate });
          }
          return resolve({ data: null, error: null });
        }
        if (pendingUpdate && table === "idempotency_keys") {
          const key = `${filtros.organization_id}|${filtros.endpoint}|${filtros.key}`;
          const cur = idemp.get(key);
          if (cur) idemp.set(key, { ...cur, ...pendingUpdate });
          return resolve({ data: null, error: null });
        }
        if (table === "google_ads_reporting_accounts") {
          const filtradas = contas.filter((c) => {
            if (filtros.organization_id !== undefined && c.organization_id !== filtros.organization_id) return false;
            if (filtros.agent_access_enabled !== undefined && c.agent_access_enabled !== filtros.agent_access_enabled) return false;
            if (exigirRtNaoNulo && !c.refresh_token) return false;
            return true;
          });
          return resolve({
            data: filtradas.map((c) => ({
              ...c,
              refresh_token_encrypted: c.refresh_token ? `enc:${c.refresh_token}` : null,
            })),
            error: null,
          });
        }
        return resolve({ data: [], error: null });
      },
    };
    return builder;
  };

  const rpc = async (fn: string, args: Record<string, unknown>) => {
    if (fn === "fn_decrypt_oauth") {
      const cipher = String(args.ciphertext ?? "");
      return { data: cipher.replace(/^\\x/, "").replace(/^enc:/, ""), error: null };
    }
    return { data: null, error: null };
  };

  return {
    admin: { from, rpc } as never,
    plans,
    adicionarConta: (conta: ContaDub) => {
      contas.push({ ...conta });
    },
    definirAdmissao: (orgId: string, customerId: string, enabled: boolean) => {
      const alvo = contas.find((c) => c.organization_id === orgId && c.customer_id === customerId);
      if (alvo) {
        alvo.agent_access_enabled = enabled;
        alvo.agent_admitted_at = enabled ? new Date().toISOString() : null;
      }
    },
    removerConta: (orgId: string, customerId: string) => {
      const idx = contas.findIndex((c) => c.organization_id === orgId && c.customer_id === customerId);
      if (idx >= 0) contas.splice(idx, 1);
    },
  };
}

function criarFetchCleberMock(opcoes?: {
  customerId?: string;
  descriptiveName?: string;
  mutateHandler?: (body: Record<string, unknown>, callIndex: number) => { status: number; json: unknown };
}) {
  const customerIdMock = opcoes?.customerId ?? CLEBER_CID;
  const descriptiveNameMock = opcoes?.descriptiveName ?? "Cleber Mauricio Naylor";
  const mutateCalls: Array<Record<string, unknown>> = [];
  const fetchImpl: typeof fetch = async (input, init) => {
    const url = String(input);
    const body = init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : {};

    if (url.endsWith("googleAds:mutate")) {
      mutateCalls.push(body);
      if (opcoes?.mutateHandler) {
        const res = opcoes.mutateHandler(body, mutateCalls.length);
        return new Response(JSON.stringify(res.json), { status: res.status });
      }
      return new Response(JSON.stringify({ mutateOperationResponses: [{ ok: true }] }), { status: 200 });
    }

    const q = String(body.query ?? "");
    if (q.includes("FROM customer LIMIT 1")) {
      return new Response(
        JSON.stringify([
          {
            results: [
              {
                customer: {
                  id: customerIdMock,
                  descriptiveName: descriptiveNameMock,
                  timeZone: "America/Sao_Paulo",
                  currencyCode: "BRL",
                  status: "ENABLED",
                },
              },
            ],
          },
        ]),
        { status: 200 },
      );
    }
    if (q.includes("FROM conversion_action")) {
      return new Response(
        JSON.stringify([
          {
            results: [
              {
                conversionAction: {
                  resourceName: "customers/3842554719/conversionActions/1",
                  name: "Contato - Whatsapp",
                  category: "CONTACT",
                  type: "WEBPAGE",
                  status: "ENABLED",
                  primaryForGoal: true,
                },
              },
              {
                conversionAction: {
                  resourceName: "customers/3842554719/conversionActions/2",
                  name: "Lead Qualificado Offline",
                  category: "QUALIFIED_LEAD",
                  type: "UPLOAD_CLICKS",
                  status: "ENABLED",
                  primaryForGoal: true,
                },
              },
            ],
          },
        ]),
        { status: 200 },
      );
    }
    if (q.includes("FROM campaign") && q.includes("campaign.status != 'REMOVED'")) {
      return new Response(
        JSON.stringify([
          {
            results: [
              {
                campaign: {
                  id: "23828877112",
                  resourceName: "customers/3842554719/campaigns/23828877112",
                  name: "[BRS]-[LEADS]-[JL]-[SEARCH]-[LEAD]-[TRABALHISTA]",
                  status: "ENABLED",
                  advertisingChannelType: "SEARCH",
                  biddingStrategyType: "MAXIMIZE_CONVERSIONS",
                  campaignBudget: "customers/3842554719/campaignBudgets/9001",
                  networkSettings: {
                    targetGoogleSearch: true,
                    targetSearchNetwork: false,
                    targetContentNetwork: false,
                  },
                },
                campaignBudget: { amountMicros: "300000000" },
                metrics: {
                  impressions: "9748",
                  clicks: "387",
                  costMicros: "1075940000",
                  conversions: "86",
                  allConversions: "86",
                },
              },
              {
                campaign: {
                  id: "23899999999",
                  resourceName: "customers/3842554719/campaigns/23899999999",
                  name: "Campanha Pausada Piloto",
                  status: "PAUSED",
                  advertisingChannelType: "SEARCH",
                  biddingStrategyType: "MAXIMIZE_CONVERSIONS",
                  campaignBudget: "customers/3842554719/campaignBudgets/9002",
                },
                campaignBudget: { amountMicros: "100000000" },
              },
            ],
          },
        ]),
        { status: 200 },
      );
    }
    if (q.includes("FROM campaign WHERE campaign.name =")) {
      return new Response(
        JSON.stringify([{ results: [{ campaign: { id: "999000111", name: "Nova Campanha BGS", status: "PAUSED" } }] }]),
        { status: 200 },
      );
    }
    if (q.includes("FROM campaign WHERE campaign.id =")) {
      return new Response(
        JSON.stringify([
          {
            results: [
              {
                campaign: { id: "23828877112", name: "[BRS]-[LEADS]-[JL]-[SEARCH]-[LEAD]-[TRABALHISTA]", status: "ENABLED" },
                campaignBudget: { amountMicros: "350000000" },
              },
            ],
          },
        ]),
        { status: 200 },
      );
    }
    if (q.includes("campaign_criterion.type = 'LOCATION'")) {
      return new Response(
        JSON.stringify([
          {
            results: [
              {
                campaign: { id: "23828877112", name: "[BRS]-[LEADS]-[JL]-[SEARCH]-[LEAD]-[TRABALHISTA]" },
                campaignCriterion: {
                  criterionId: "1001655",
                  resourceName: "customers/3842554719/campaignCriteria/23828877112~1001655",
                  negative: false,
                  location: { geoTargetConstant: "geoTargetConstants/1001655" },
                },
              },
            ],
          },
        ]),
        { status: 200 },
      );
    }
    if (q.includes("FROM ad_group") && !q.includes("ad_group_ad") && !q.includes("WHERE ad_group.id =")) {
      return new Response(
        JSON.stringify([
          {
            results: [
              {
                campaign: { id: "23828877112", name: "[BRS]-[LEADS]-[JL]-[SEARCH]-[LEAD]-[TRABALHISTA]", status: "ENABLED" },
                adGroup: {
                  id: "197804278922",
                  resourceName: "customers/3842554719/adGroups/197804278922",
                  name: "Advogado Trabalhista",
                  status: "ENABLED",
                },
                metrics: { impressions: "9748", clicks: "387", costMicros: "1075940000", conversions: "86", allConversions: "86" },
              },
              {
                campaign: { id: "23828877112", name: "[BRS]-[LEADS]-[JL]-[SEARCH]-[LEAD]-[TRABALHISTA]", status: "ENABLED" },
                adGroup: {
                  id: "197804278923",
                  resourceName: "customers/3842554719/adGroups/197804278923",
                  name: "Grupo Pausado em Campanha Ativa",
                  status: "PAUSED",
                },
              },
              {
                campaign: { id: "23899999999", name: "Campanha Pausada Piloto", status: "PAUSED" },
                adGroup: {
                  id: "197804278999",
                  resourceName: "customers/3842554719/adGroups/197804278999",
                  name: "Grupo em Campanha Pausada",
                  status: "PAUSED",
                },
              },
            ],
          },
        ]),
        { status: 200 },
      );
    }
    if (q.includes("FROM ad_group WHERE ad_group.id =")) {
      return new Response(
        JSON.stringify([{ results: [{ adGroup: { id: "197804278923", name: "Grupo Pausado em Campanha Ativa", status: "ENABLED" } }] }]),
        { status: 200 },
      );
    }
    if (q.includes("FROM ad_group_ad") && !q.includes("AND ad_group_ad.ad.id =")) {
      return new Response(
        JSON.stringify([
          {
            results: [
              {
                campaign: { id: "23828877112", name: "[BRS]-[LEADS]-[JL]-[SEARCH]-[LEAD]-[TRABALHISTA]", status: "ENABLED" },
                adGroup: { id: "197804278922", name: "Advogado Trabalhista", status: "ENABLED" },
                adGroupAd: {
                  resourceName: "customers/3842554719/adGroupAds/197804278922~807920471175",
                  status: "PAUSED",
                  adStrength: "EXCELLENT",
                  ad: {
                    id: "807920471175",
                    type: "RESPONSIVE_SEARCH_AD",
                    finalUrls: ["https://clebernaylor.com.br"],
                    responsiveSearchAd: {
                      headlines: [{ text: "Advogado Trabalhista RJ" }],
                      descriptions: [{ text: "Especialista em direitos trabalhistas." }],
                    },
                  },
                },
                metrics: { impressions: "3200", clicks: "126", costMicros: "349420000", conversions: "25", allConversions: "25" },
              },
            ],
          },
        ]),
        { status: 200 },
      );
    }
    if (q.includes("AND ad_group_ad.ad.id =")) {
      return new Response(
        JSON.stringify([{ results: [{ adGroup: { id: "197804278922" }, adGroupAd: { ad: { id: "807920471175" }, status: "ENABLED" } }] }]),
        { status: 200 },
      );
    }
    if (q.includes("FROM keyword_view") && !q.includes("AND ad_group_criterion.criterion_id =")) {
      return new Response(
        JSON.stringify([
          {
            results: [
              {
                campaign: { id: "23828877112", name: "[BRS]-[LEADS]-[JL]-[SEARCH]-[LEAD]-[TRABALHISTA]", status: "ENABLED" },
                adGroup: { id: "197804278922", name: "Advogado Trabalhista", status: "ENABLED" },
                adGroupCriterion: {
                  criterionId: "111",
                  resourceName: "customers/3842554719/adGroupCriteria/197804278922~111",
                  status: "ENABLED",
                  keyword: { text: "advogado trabalhista", matchType: "BROAD" },
                },
                metrics: { impressions: "9713", clicks: "385", costMicros: "1062970000", conversions: "85", allConversions: "85" },
              },
              {
                campaign: { id: "23828877112", name: "[BRS]-[LEADS]-[JL]-[SEARCH]-[LEAD]-[TRABALHISTA]", status: "ENABLED" },
                adGroup: { id: "197804278922", name: "Advogado Trabalhista", status: "ENABLED" },
                adGroupCriterion: {
                  criterionId: "222",
                  resourceName: "customers/3842554719/adGroupCriteria/197804278922~222",
                  status: "PAUSED",
                  keyword: { text: "advogado trabalhista são gonçalo", matchType: "BROAD" },
                },
                metrics: { impressions: "10", clicks: "1", costMicros: "1490000", conversions: "0", allConversions: "0" },
              },
            ],
          },
        ]),
        { status: 200 },
      );
    }
    if (q.includes("AND ad_group_criterion.criterion_id =")) {
      return new Response(
        JSON.stringify([{ results: [{ adGroup: { id: "197804278922" }, adGroupCriterion: { criterionId: "222", status: "ENABLED" } }] }]),
        { status: 200 },
      );
    }
    if (q.includes("FROM search_term_view")) {
      return new Response(
        JSON.stringify([
          {
            results: [
              {
                campaign: { id: "23828877112", name: "[BRS]-[LEADS]-[JL]-[SEARCH]-[LEAD]-[TRABALHISTA]" },
                adGroup: { id: "197804278922", name: "Advogado Trabalhista" },
                searchTermView: { searchTerm: "jurisbrasil", status: "NONE" },
                metrics: { impressions: "3", clicks: "2", costMicros: "3830000", conversions: "0", allConversions: "0" },
              },
              {
                campaign: { id: "23828877112", name: "[BRS]-[LEADS]-[JL]-[SEARCH]-[LEAD]-[TRABALHISTA]" },
                adGroup: { id: "197804278922", name: "Advogado Trabalhista" },
                searchTermView: { searchTerm: "advogado ilha do governador", status: "NONE" },
                metrics: { impressions: "4", clicks: "2", costMicros: "14580000", conversions: "0", allConversions: "0" },
              },
            ],
          },
        ]),
        { status: 200 },
      );
    }
    if (q.includes("segments.conversion_action")) {
      return new Response(
        JSON.stringify([
          {
            results: [
              {
                segments: {
                  conversionAction: "customers/3842554719/conversionActions/1",
                  conversionActionName: "Contato - Whatsapp",
                  conversionActionCategory: "CONTACT",
                },
                metrics: { conversions: "214", allConversions: "214" },
              },
            ],
          },
        ]),
        { status: 200 },
      );
    }
    if (q.includes("negative = TRUE")) {
      return new Response(
        JSON.stringify([
          {
            results: [
              {
                campaign: { id: "23828877112", name: "[BRS]-[LEADS]-[JL]-[SEARCH]-[LEAD]-[TRABALHISTA]" },
                campaignCriterion: { keyword: { text: "modelo de petição", matchType: "PHRASE" } },
              },
            ],
          },
        ]),
        { status: 200 },
      );
    }
    return new Response(JSON.stringify([{ results: [] }]), { status: 200 });
  };

  return { fetchImpl, mutateCalls };
}

const TRANSPORTE_CONFIG = {
  clientId: "cid-test",
  clientSecret: "csec-test",
  developerToken: "dev-test",
  redirectUri: "https://crm.seguevenda.app.br/api/v1/plataformas-de-anuncio/google/callback",
};

describe("Piloto Google Ads (carteira BGS)", () => {
  beforeEach(() => {
    auditSpy.mockClear();
  });

  it("1. admite as 4 contas da BGS pelo banco sem IDs fixos no .env, isola organizações e respeita teto opcional de emergência", async () => {
    const { admin } = criarSupabaseDub();

    // Sem IDs fixos no .env => valem todas as contas expressamente admitidas no banco para a org
    const semTetoEnv = {
      allowedOrgIds: lerAllowlistOrgsPiloto(""),
      allowedCustomerIds: lerAllowlistClientesPiloto(""),
      liveExecutionEnabled: "true",
      liveExecutionCustomerIds: lerAllowlistExecucaoRealPiloto(""),
    };
    const listaBgs = await listarContasAutorizadasPiloto(admin, ORG_BGS, semTetoEnv);
    expect(listaBgs.ok).toBe(true);
    if (!listaBgs.ok) return;
    expect(listaBgs.contas.map((c) => c.customerId)).toEqual([CLEBER_CID, VMBC_CID, TOMAZ_CID, RONALDO_CID]);
    expect(listaBgs.contas.every((c) => c.live_execution_enabled === true)).toBe(true);

    // Outra organização (Abrange ainda sem contas admitidas) não vê contas da BGS
    const listaAbrangeVazia = await listarContasAutorizadasPiloto(admin, ORG_ABRANGE, semTetoEnv);
    expect(listaAbrangeVazia.ok).toBe(true);
    if (listaAbrangeVazia.ok) expect(listaAbrangeVazia.contas).toEqual([]);

    const crossOrg = await resolverConexaoAutorizadaPiloto(admin, OUTRA_ORG, CLEBER_CID, semTetoEnv);
    expect(crossOrg.ok).toBe(false);
    if (!crossOrg.ok) expect(crossOrg.falha).toBe("sem_permissao");

    // Conta fora do cadastro (visível só na MCC) é recusada
    const foraCadastro = await resolverConexaoAutorizadaPiloto(admin, ORG_BGS, ABRANGE_SAMPLE_CID, semTetoEnv);
    expect(foraCadastro.ok).toBe(false);
    if (!foraCadastro.ok) {
      expect(foraCadastro.falha).toBe("sem_permissao");
      expect(foraCadastro.detalhe).toContain("MCC");
    }
    expect(JSON.stringify(foraCadastro)).not.toContain("secreto");

    // Teto opcional de emergência no .env continua funcionando se preenchido
    const listaTeto = await listarContasAutorizadasPiloto(admin, ORG_BGS, ESCOPO_BGS_CLEBER);
    expect(listaTeto.ok).toBe(true);
    if (listaTeto.ok) expect(listaTeto.contas.map((c) => c.customerId)).toEqual([CLEBER_CID]);

    const negadoTetoVmbc = await resolverConexaoAutorizadaPiloto(admin, ORG_BGS, VMBC_CID, ESCOPO_BGS_CLEBER);
    expect(negadoTetoVmbc.ok).toBe(false);

    // Cleber autorizado com máscara e sem vazamento
    const okCleber = await resolverConexaoAutorizadaPiloto(admin, ORG_BGS, "384-255-4719", semTetoEnv);
    expect(okCleber.ok).toBe(true);
  });

  it("2. servidor MCP (/api/mcp) expõe as 5 ferramentas do piloto mesmo marcadas apenasHumano para token manager", async () => {
    const toolsCatalog = TOOL_CATALOG.filter((t) => t.name.startsWith("crm_google_ads_"));
    expect(toolsCatalog).toHaveLength(5);
    expect(toolsCatalog.every((t) => t.apenasHumano === true)).toBe(true);

    const server = createMcpServer(
      {
        organizationId: ORG_BGS,
        role: "manager",
        actor: { type: "api_token", id: "5e504d38-b222-4f61-ac69-f8a909f6f549" } as never,
        apiTokenId: "5e504d38-b222-4f61-ac69-f8a909f6f549",
        scopes: ["mcp:read", "mcp:write", "role:manager"],
        orgSuspensa: false,
      } as never,
      "req-mcp-test",
    );

    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    const client = new Client({ name: "jalin-test", version: "1.0.0" });
    await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);

    const listRes = await client.listTools();
    const names = new Set(listRes.tools.map((t) => t.name));
    expect(names.has("crm_google_ads_list_accounts")).toBe(true);
    expect(names.has("crm_google_ads_get_report")).toBe(true);
    expect(names.has("crm_google_ads_weekly_proposal")).toBe(true);
    expect(names.has("crm_google_ads_propose_changes")).toBe(true);
    expect(names.has("crm_google_ads_execute_plan")).toBe(true);

    await client.close();
  });

  it("3. calcula 7 dias completos no fuso da conta, formata CPA='—' com 0 conversões e identifica ações de conversão do CPA", async () => {
    const agora = new Date("2026-12-18T14:08:14Z");
    const janelas = calcularJanelasSeteDiasCompletos("America/Sao_Paulo", agora);
    expect(janelas.atual).toEqual({ de: "2026-12-11", ate: "2026-12-17" });
    expect(janelas.anterior).toEqual({ de: "2026-12-04", ate: "2026-12-10" });

    expect(formatarCpa(14.58, 0)).toEqual({ cpa: null, cpa_formatado: "—" });
    expect(formatarCpa(25, 2)).toEqual({ cpa: 12.5, cpa_formatado: "R$ 12,50" });

    const { fetchImpl } = criarFetchCleberMock();
    const rel = await gerarRelatorioCompletoGoogleAds(
      { customerId: CLEBER_CID, loginCustomerId: BGS_MCC, refreshToken: "rt" },
      { agora },
      { fetchImpl, appConfig: TRANSPORTE_CONFIG, accessToken: "at-test" },
    );
    expect(rel.ok).toBe(true);
    if (!rel.ok) return;

    expect(rel.dados.atual.campanhas.length).toBeGreaterThanOrEqual(1);
    expect(rel.dados.atual.grupos.length).toBeGreaterThanOrEqual(1);
    expect(rel.dados.atual.anuncios).toHaveLength(1);
    expect(rel.dados.atual.palavras_chave[1]?.cpa_formatado).toBe("—");
    expect(rel.dados.atual.termos_pesquisa).toHaveLength(2);
    expect(rel.dados.atual.acoes_que_compoem_cpa).toEqual(["Contato - Whatsapp"]);
    expect(rel.dados.atual.acoes_primarias_sem_conversao).toEqual(["Lead Qualificado Offline"]);
  });

  it("4. cria campanha de Pesquisa sempre PAUSED e exige dados de suporte em otimizações", async () => {
    const { admin } = criarSupabaseDub();
    const { fetchImpl, mutateCalls } = criarFetchCleberMock();
    const transporte = { fetchImpl, appConfig: TRANSPORTE_CONFIG, accessToken: "at-test" };

    const tentativaAtiva = await proporPlanoGoogleAds(
      { admin, organizationId: ORG_BGS, actor: { type: "user", id: USER_HUMANO }, escopoOverride: ESCOPO_BGS_CLEBER, transporte },
      {
        customer_id: CLEBER_CID,
        kind: "creation",
        reason: "Criar nova campanha",
        operations: [
          {
            type: "create_search_campaign",
            name: "Nova Campanha BGS",
            daily_budget_brl: 80,
            initial_status: "ENABLED",
            bidding: { strategy: "MAXIMIZE_CONVERSIONS", target_cpa_brl: 18 },
            location_geo_target_ids: ["1001655"],
            ad_groups: [
              {
                name: "Rescisão RJ",
                keywords: [{ text: "advogado rescisao rj", match_type: "PHRASE" }],
                responsive_search_ads: [
                  {
                    final_urls: ["https://clebernaylor.com.br"],
                    headlines: ["Advogado Trabalhista RJ", "Calculo de Rescisao", "Fale no WhatsApp"],
                    descriptions: ["Atendimento trabalhista no Rio e Niteroi.", "Fale com nossa equipe hoje."],
                  },
                ],
              },
            ],
          },
        ],
      },
    );
    expect(tentativaAtiva.ok).toBe(false);

    const semDados = await proporPlanoGoogleAds(
      { admin, organizationId: ORG_BGS, actor: { type: "user", id: USER_HUMANO }, escopoOverride: ESCOPO_BGS_CLEBER, transporte },
      {
        customer_id: CLEBER_CID,
        kind: "optimization",
        reason: "Aumentar orçamento",
        operations: [{ type: "edit_campaign", campaign_id: "23828877112", daily_budget_brl: 350 }],
      },
    );
    expect(semDados.ok).toBe(false);

    const planoOk = await proporPlanoGoogleAds(
      { admin, organizationId: ORG_BGS, actor: { type: "user", id: USER_HUMANO }, escopoOverride: ESCOPO_BGS_CLEBER, transporte },
      {
        customer_id: CLEBER_CID,
        kind: "creation",
        reason: "Nova campanha segmentada para rescisão no RJ",
        operations: [
          {
            type: "create_search_campaign",
            name: "Nova Campanha BGS",
            daily_budget_brl: 80,
            bidding: { strategy: "MAXIMIZE_CONVERSIONS", target_cpa_brl: 18 },
            location_geo_target_ids: ["1001655"],
            ad_groups: [
              {
                name: "Rescisão RJ",
                keywords: [{ text: "advogado rescisao rj", match_type: "PHRASE" }],
                responsive_search_ads: [
                  {
                    final_urls: ["https://clebernaylor.com.br"],
                    headlines: ["Advogado Trabalhista RJ", "Calculo de Rescisao", "Fale no WhatsApp"],
                    descriptions: ["Atendimento trabalhista no Rio e Niteroi.", "Fale com nossa equipe hoje."],
                  },
                ],
              },
            ],
          },
        ],
      },
    );

    expect(planoOk.ok).toBe(true);
    if (!planoOk.ok) return;
    expect(planoOk.dados.google_validation.ok).toBe(true);
    expect(planoOk.dados.review_reference).toMatch(/^PLANO-[A-F0-9]{8}$/);
    expect(planoOk.dados.execution_mode_available).toBe("dry_run_only");
    expect(mutateCalls[0]?.validateOnly).toBe(true);
    const ops = mutateCalls[0]?.mutateOperations as Array<Record<string, Record<string, Record<string, unknown>>>>;
    const campCreate = ops.find((o) => o.campaignOperation)?.campaignOperation?.create;
    expect(campCreate?.status).toBe("PAUSED");
    expect(campCreate?.containsEuPoliticalAdvertising).toBe("DOES_NOT_CONTAIN_EU_POLITICAL_ADVERTISING");
  });

  it("5. bloqueia autoaprovação pelo agente, bloqueia escrita real com LIVE_EXECUTION_ENABLED!=true, exige aprovação humana verificável por sessão, confirma pós-execução e evita duplicata", async () => {
    const { admin } = criarSupabaseDub();
    const { fetchImpl, mutateCalls } = criarFetchCleberMock();
    const transporte = { fetchImpl, appConfig: TRANSPORTE_CONFIG, accessToken: "at-test" };

    expect(execucaoRealPilotoHabilitada(undefined)).toBe(false);
    expect(execucaoRealPilotoHabilitada("false")).toBe(false);

    const plano = await proporPlanoGoogleAds(
      {
        admin,
        organizationId: ORG_BGS,
        actor: { type: "api_token", id: "tok-gpt" },
        escopoOverride: ESCOPO_BGS_CLEBER,
        liveExecutionEnabledOverride: "false",
        transporte,
      },
      {
        customer_id: CLEBER_CID,
        kind: "negatives",
        reason: "Adicionar negativa fora do escopo",
        operations: [
          {
            type: "add_negative_keywords",
            level: "campaign",
            campaign_id: "23828877112",
            negatives: [{ text: "jurisbrasil", match_type: "PHRASE" }],
          },
        ],
      },
    );
    expect(plano.ok).toBe(true);
    if (!plano.ok) return;

    // 1) dry_run padrão funciona mesmo com execução real desligada
    const dryRun = await executarPlanoGoogleAds(
      {
        admin,
        organizationId: ORG_BGS,
        actor: { type: "api_token", id: "tok-gpt" },
        escopoOverride: ESCOPO_BGS_CLEBER,
        liveExecutionEnabledOverride: "false",
        transporte,
      },
      {
        plan_id: plano.dados.plan_id,
        plan_hash: plano.dados.plan_hash,
      },
    );
    expect(dryRun.ok).toBe(true);
    if (dryRun.ok) {
      expect(dryRun.dados.dry_run).toBe(true);
      expect(dryRun.dados.status).toBe("dry_run_ok");
    }

    // 2) dry_run=false bloqueado quando flag de execução real está desligada
    const bloqueadoFlag = await executarPlanoGoogleAds(
      {
        admin,
        organizationId: ORG_BGS,
        actor: { type: "api_token", id: "tok-gpt" },
        escopoOverride: ESCOPO_BGS_CLEBER,
        liveExecutionEnabledOverride: "false",
        transporte,
      },
      {
        plan_id: plano.dados.plan_id,
        plan_hash: plano.dados.plan_hash,
        dry_run: false,
      },
    );
    expect(bloqueadoFlag.ok).toBe(false);
    if (!bloqueadoFlag.ok) expect(bloqueadoFlag.erro).toBe("live_execution_blocked");

      // 3) Mesmo com flag ligada, execução real falha sem aprovação humana verificável
    const semAprovacaoHumana = await executarPlanoGoogleAds(
      {
        admin,
        organizationId: ORG_BGS,
        actor: { type: "api_token", id: "tok-gpt" },
        escopoOverride: ESCOPO_BGS_CLEBER,
        liveExecutionEnabledOverride: "true",
        liveExecutionCustomersOverride: CLEBER_CID,
        transporte,
      },
      {
        plan_id: plano.dados.plan_id,
        plan_hash: plano.dados.plan_hash,
        dry_run: false,
      },
    );
    expect(semAprovacaoHumana.ok).toBe(false);
    if (!semAprovacaoHumana.ok) expect(semAprovacaoHumana.erro).toBe("human_approval_required");

    // 4) Agente via token não consegue se autoaprovar
    const autoAprovacaoNegada = await aprovarPlanoGoogleAdsPorHumano(
      {
        admin,
        organizationId: ORG_BGS,
        via: "token",
        actorUserId: USER_HUMANO,
        escopoOverride: ESCOPO_BGS_CLEBER,
      },
      { plan_id: plano.dados.plan_id, plan_hash: plano.dados.plan_hash },
    );
    expect(autoAprovacaoNegada.ok).toBe(false);
    if (!autoAprovacaoNegada.ok) expect(autoAprovacaoNegada.erro).toBe("human_session_required");

    // 5) Sessão humana com hash errado falha
    const hashErrado = await aprovarPlanoGoogleAdsPorHumano(
      {
        admin,
        organizationId: ORG_BGS,
        via: "session",
        actorUserId: USER_HUMANO,
        escopoOverride: ESCOPO_BGS_CLEBER,
      },
      { plan_id: plano.dados.plan_id, plan_hash: "0".repeat(64) },
    );
    expect(hashErrado.ok).toBe(false);
    if (!hashErrado.ok) expect(hashErrado.erro).toBe("approval_hash_mismatch");

    // 6) Aprovação humana verificável por sessão + hash exato libera execução com flag ativa
    const aprovOk = await aprovarPlanoGoogleAdsPorHumano(
      {
        admin,
        organizationId: ORG_BGS,
        via: "session",
        actorUserId: USER_HUMANO,
        escopoOverride: ESCOPO_BGS_CLEBER,
      },
      { plan_id: plano.dados.plan_id, plan_hash: plano.dados.plan_hash },
    );
    expect(aprovOk.ok).toBe(true);

    const callsAntes = mutateCalls.length;
    const execOk = await executarPlanoGoogleAds(
      {
        admin,
        organizationId: ORG_BGS,
        actor: { type: "api_token", id: "tok-gpt" },
        escopoOverride: ESCOPO_BGS_CLEBER,
        liveExecutionEnabledOverride: "true",
        liveExecutionCustomersOverride: CLEBER_CID,
        transporte,
      },
      {
        plan_id: plano.dados.plan_id,
        plan_hash: plano.dados.plan_hash,
        dry_run: false,
      },
    );
    expect(execOk.ok).toBe(true);
    if (!execOk.ok) return;
    expect(execOk.dados.status).toBe("executed");
    expect(execOk.dados.human_approval_verified).toBe(true);
    expect(execOk.dados.confirmed_changes.length).toBeGreaterThan(0);
    expect(mutateCalls.length).toBe(callsAntes + 1);

    // 7) Repetição idêntica devolve deduplicated=true sem nova chamada à API
    const replay = await executarPlanoGoogleAds(
      {
        admin,
        organizationId: ORG_BGS,
        actor: { type: "api_token", id: "tok-gpt" },
        escopoOverride: ESCOPO_BGS_CLEBER,
        liveExecutionEnabledOverride: "true",
        liveExecutionCustomersOverride: CLEBER_CID,
        transporte,
      },
      {
        plan_id: plano.dados.plan_id,
        plan_hash: plano.dados.plan_hash,
        dry_run: false,
      },
    );
    expect(replay.ok).toBe(true);
    if (replay.ok) expect(replay.dados.deduplicated).toBe(true);
    expect(mutateCalls.length).toBe(callsAntes + 1);
  });

  it("6. exige confirmação de gasto ao reativar grupo, anúncio ou palavra-chave em campanha ativa (e dispensa em campanha pausada)", async () => {
    const { admin } = criarSupabaseDub();
    const { fetchImpl } = criarFetchCleberMock();
    const transporte = { fetchImpl, appConfig: TRANSPORTE_CONFIG, accessToken: "at-test" };

    // Teste unitário direto da regra nos 3 níveis + campanha pausada
    const estadoFake = {
      campaigns: new Map([
        ["c-ativa", { id: "c-ativa", resource_name: "", nome: "Ativa", status: "ENABLED", estrategia_lance: "", target_cpa_brl: null, budget_resource_name: "", orcamento_diario_brl: 100 }],
        ["c-pausada", { id: "c-pausada", resource_name: "", nome: "Pausada", status: "PAUSED", estrategia_lance: "", target_cpa_brl: null, budget_resource_name: "", orcamento_diario_brl: 100 }],
      ]),
      ad_groups: new Map([
        ["g-pausado-camp-ativa", { id: "g-pausado-camp-ativa", nome: "G1", status: "PAUSED", campaign_id: "c-ativa", campaign_name: "Ativa", campaign_status: "ENABLED" }],
        ["g-ativo-camp-ativa", { id: "g-ativo-camp-ativa", nome: "G2", status: "ENABLED", campaign_id: "c-ativa", campaign_name: "Ativa", campaign_status: "ENABLED" }],
        ["g-pausado-camp-pausada", { id: "g-pausado-camp-pausada", nome: "G3", status: "PAUSED", campaign_id: "c-pausada", campaign_name: "Pausada", campaign_status: "PAUSED" }],
      ]),
      ads: new Map([
        ["g-ativo-camp-ativa~ad-1", { ad_id: "ad-1", ad_group_id: "g-ativo-camp-ativa", ad_group_name: "G2", ad_group_status: "ENABLED", campaign_id: "c-ativa", campaign_name: "Ativa", campaign_status: "ENABLED", status: "PAUSED" }],
      ]),
      keywords: new Map([
        ["g-ativo-camp-ativa~kw-1", { criterion_id: "kw-1", texto: "teste", correspondencia: "PHRASE", ad_group_id: "g-ativo-camp-ativa", ad_group_name: "G2", ad_group_status: "ENABLED", campaign_id: "c-ativa", campaign_name: "Ativa", campaign_status: "ENABLED", status: "PAUSED" }],
      ]),
    };

    expect(
      avaliarConfirmacaoDeGasto(
        [{ type: "set_status", entity_type: "ad_group", entity_id: "g-pausado-camp-ativa", target_status: "ENABLED" }],
        estadoFake,
      ).requires_spend_confirmation,
    ).toBe(true);
    expect(
      avaliarConfirmacaoDeGasto(
        [{ type: "set_status", entity_type: "ad", entity_id: "ad-1", ad_group_id: "g-ativo-camp-ativa", target_status: "ENABLED" }],
        estadoFake,
      ).requires_spend_confirmation,
    ).toBe(true);
    expect(
      avaliarConfirmacaoDeGasto(
        [{ type: "set_status", entity_type: "keyword", entity_id: "kw-1", ad_group_id: "g-ativo-camp-ativa", target_status: "ENABLED" }],
        estadoFake,
      ).requires_spend_confirmation,
    ).toBe(true);
    expect(
      avaliarConfirmacaoDeGasto(
        [{ type: "set_status", entity_type: "ad_group", entity_id: "g-pausado-camp-pausada", target_status: "ENABLED" }],
        estadoFake,
      ).requires_spend_confirmation,
    ).toBe(false);

    // Fluxo completo via banco para reativar grupo, anúncio e palavra-chave em campanha ativa do Cleber
    const casosReativacao = [
      {
        nome: "ad_group",
        op: { type: "set_status" as const, entity_type: "ad_group" as const, entity_id: "197804278923", target_status: "ENABLED" as const },
      },
      {
        nome: "ad",
        op: { type: "set_status" as const, entity_type: "ad" as const, entity_id: "807920471175", ad_group_id: "197804278922", target_status: "ENABLED" as const },
      },
      {
        nome: "keyword",
        op: { type: "set_status" as const, entity_type: "keyword" as const, entity_id: "222", ad_group_id: "197804278922", target_status: "ENABLED" as const },
      },
    ];

    for (const caso of casosReativacao) {
      const prop = await proporPlanoGoogleAds(
        { admin, organizationId: ORG_BGS, actor: { type: "api_token", id: "tok" }, escopoOverride: ESCOPO_BGS_CLEBER, transporte },
        {
          customer_id: CLEBER_CID,
          kind: "status",
          reason: `Reativar ${caso.nome} em campanha ativa`,
          operations: [caso.op],
        },
      );
      expect(prop.ok).toBe(true);
      if (!prop.ok) return;
      expect(prop.dados.requires_spend_confirmation).toBe(true);

      // Aprovação sem confirm_spend_reactivation=true é recusada
      const aprovSemConfirm = await aprovarPlanoGoogleAdsPorHumano(
        { admin, organizationId: ORG_BGS, via: "session", actorUserId: USER_HUMANO, escopoOverride: ESCOPO_BGS_CLEBER },
        { plan_id: prop.dados.plan_id, plan_hash: prop.dados.plan_hash, confirm_spend_reactivation: false },
      );
      expect(aprovSemConfirm.ok).toBe(false);
      if (!aprovSemConfirm.ok) expect(aprovSemConfirm.erro).toBe("spend_confirmation_required");

      // Aprovação + execução com confirm_spend_reactivation=true conclui
      const aprovComConfirm = await aprovarPlanoGoogleAdsPorHumano(
        { admin, organizationId: ORG_BGS, via: "session", actorUserId: USER_HUMANO, escopoOverride: ESCOPO_BGS_CLEBER },
        { plan_id: prop.dados.plan_id, plan_hash: prop.dados.plan_hash, confirm_spend_reactivation: true },
      );
      expect(aprovComConfirm.ok).toBe(true);

      const execSemConfirm = await executarPlanoGoogleAds(
        { admin, organizationId: ORG_BGS, actor: { type: "api_token", id: "tok-gpt" }, escopoOverride: ESCOPO_BGS_CLEBER, liveExecutionEnabledOverride: "true", liveExecutionCustomersOverride: CLEBER_CID, transporte },
        { plan_id: prop.dados.plan_id, plan_hash: prop.dados.plan_hash, dry_run: false, confirm_spend_reactivation: false },
      );
      expect(execSemConfirm.ok).toBe(false);
      if (!execSemConfirm.ok) expect(execSemConfirm.erro).toBe("spend_confirmation_required");

      const execComConfirm = await executarPlanoGoogleAds(
        { admin, organizationId: ORG_BGS, actor: { type: "api_token", id: "tok-gpt" }, escopoOverride: ESCOPO_BGS_CLEBER, liveExecutionEnabledOverride: "true", liveExecutionCustomersOverride: CLEBER_CID, transporte },
        { plan_id: prop.dados.plan_id, plan_hash: prop.dados.plan_hash, dry_run: false, confirm_spend_reactivation: true },
      );
      expect(execComConfirm.ok).toBe(true);
      if (execComConfirm.ok) expect(execComConfirm.dados.status).toBe("executed");
    }
  });

  it("7. reporta partial_failure quando a Google Ads API retorna partialFailureError após aprovação humana", async () => {
    const { admin } = criarSupabaseDub();
    const { fetchImpl } = criarFetchCleberMock({
      mutateHandler: (body) => {
        if (body.validateOnly) return { status: 200, json: {} };
        return {
          status: 200,
          json: {
            mutateOperationResponses: [{ campaignCriterionResult: { resourceName: "ok" } }, {}],
            partialFailureError: { message: "DUPLICATE_KEYWORD na segunda operação" },
          },
        };
      },
    });
    const transporte = { fetchImpl, appConfig: TRANSPORTE_CONFIG, accessToken: "at-test" };

    const prop = await proporPlanoGoogleAds(
      { admin, organizationId: ORG_BGS, actor: { type: "user", id: USER_HUMANO }, escopoOverride: ESCOPO_BGS_CLEBER, transporte },
      {
        customer_id: CLEBER_CID,
        kind: "negatives",
        reason: "Adicionar negativas aprovadas",
        operations: [
          {
            type: "add_negative_keywords",
            level: "campaign",
            campaign_id: "23828877112",
            negatives: [{ text: "jurisbrasil", match_type: "PHRASE" }],
          },
        ],
      },
    );
    expect(prop.ok).toBe(true);
    if (!prop.ok) return;

    await aprovarPlanoGoogleAdsPorHumano(
      { admin, organizationId: ORG_BGS, via: "session", actorUserId: USER_HUMANO, escopoOverride: ESCOPO_BGS_CLEBER },
      { plan_id: prop.dados.plan_id, plan_hash: prop.dados.plan_hash },
    );

    const exec = await executarPlanoGoogleAds(
      { admin, organizationId: ORG_BGS, actor: { type: "user", id: USER_HUMANO }, escopoOverride: ESCOPO_BGS_CLEBER, liveExecutionEnabledOverride: "true", liveExecutionCustomersOverride: CLEBER_CID, transporte },
      {
        plan_id: prop.dados.plan_id,
        plan_hash: prop.dados.plan_hash,
        dry_run: false,
      },
    );
    expect(exec.ok).toBe(true);
    if (!exec.ok) return;
    expect(exec.dados.status).toBe("partial_failure");
    expect(exec.dados.partial_errors[0]).toContain("DUPLICATE_KEYWORD");
  });

  it("8. verifica duplicatas/conflitos em negativas e separa negativas recomendadas de termos em revisão na rotina semanal", async () => {
    const negCheck = verificarDuplicatasEConflitosNegativas(
      {
        type: "add_negative_keywords",
        level: "campaign",
        campaign_id: "23828877112",
        negatives: [
          { text: "Modelo de Petição", match_type: "PHRASE" },
          { text: "advogado trabalhista", match_type: "EXACT" },
          { text: "jurisbrasil", match_type: "PHRASE" },
        ],
      },
      [
        {
          nivel: "campaign",
          campaign_id: "23828877112",
          campaign_name: "Camp 1",
          ad_group_id: null,
          ad_group_name: null,
          texto: "modelo de petição",
          correspondencia: "PHRASE",
        },
      ],
      [
        {
          criterion_id: "111",
          resource_name: "r1",
          campaign_id: "23828877112",
          campaign_name: "Camp 1",
          ad_group_id: "197804278922",
          ad_group_name: "Grupo",
          texto: "advogado trabalhista",
          correspondencia: "BROAD",
          status: "ENABLED",
          cpc_bid_brl: null,
          impressoes: 100,
          cliques: 10,
          gasto_brl: 50,
          conversoes: 2,
          todas_conversoes: 2,
          cpa: 25,
          cpa_formatado: "R$ 25,00",
        },
      ],
    );
    expect(negCheck.checks[0]?.duplicate).toBe(true);
    expect(negCheck.checks[1]?.conflicting_positive_keywords).toHaveLength(1);
    expect(negCheck.aplicaveis.map((a) => a.text)).toEqual(["advogado trabalhista", "jurisbrasil"]);

    const { admin } = criarSupabaseDub();
    const { fetchImpl, mutateCalls } = criarFetchCleberMock();
    const transporte = { fetchImpl, appConfig: TRANSPORTE_CONFIG, accessToken: "at-test" };

    const classificacao = classificarTermosParaLimpeza(
      [
        {
          termo: "jurisbrasil",
          status_termo: "NONE",
          campaign_id: "23828877112",
          campaign_name: "Camp 1",
          ad_group_id: "197804278922",
          ad_group_name: "Advogado Trabalhista",
          impressoes: 5,
          cliques: 2,
          gasto_brl: 3.83,
          conversoes: 0,
          todas_conversoes: 0,
          cpa: null,
          cpa_formatado: "—",
        },
        {
          termo: "advogado ilha do governador",
          status_termo: "NONE",
          campaign_id: "23828877112",
          campaign_name: "Camp 1",
          ad_group_id: "197804278922",
          ad_group_name: "Advogado Trabalhista",
          impressoes: 4,
          cliques: 2,
          gasto_brl: 14.58,
          conversoes: 0,
          todas_conversoes: 0,
          cpa: null,
          cpa_formatado: "—",
        },
      ],
      [],
      [],
    );
    expect(classificacao.negativas_recomendadas.map((n) => n.termo)).toEqual(["jurisbrasil"]);
    expect(classificacao.termos_para_revisao.map((r) => r.termo)).toEqual(["advogado ilha do governador"]);

    const semanal = await gerarPropostaSemanalGoogleAds({
      admin,
      organizationId: ORG_BGS,
      customerId: CLEBER_CID,
      actor: { type: "cron", id: "semanal" },
      escopoOverride: ESCOPO_BGS_CLEBER,
      liveExecutionEnabledOverride: "false",
      transporte,
      stagePlan: true,
    });
    expect(semanal.ok).toBe(true);
    if (!semanal.ok) return;

    expect(semanal.dados.aguardando_aprovacao_no_chat).toBe(true);
    expect(semanal.dados.negativas_recomendadas.map((n) => n.termo)).toEqual(["jurisbrasil"]);
    expect(semanal.dados.termos_para_revisao.map((r) => r.termo)).toEqual(["advogado ilha do governador"]);
    expect(semanal.dados.plano_sugerido_para_aprovacao?.review_reference).toMatch(/^PLANO-[A-F0-9]{8}$/);
    expect(mutateCalls.every((c) => c.validateOnly === true)).toBe(true);
  });

  it("9. compila edit_campaign com updateMask e gera hash determinístico", () => {
    const h1 = calcularHashDoPlano({ a: 1, b: [2, 3] });
    const h2 = calcularHashDoPlano({ b: [2, 3], a: 1 });
    expect(h1).toEqual(h2);

    const compiled = compilarMutateOperations(
      CLEBER_CID,
      [
        {
          type: "edit_campaign",
          campaign_id: "23828877112",
          daily_budget_brl: 350,
          bidding: { strategy: "MAXIMIZE_CONVERSIONS", target_cpa_brl: 15 },
          locations_to_add: ["1001634"],
          locations_to_remove: ["1001655"],
          ads_to_add: [],
          ads_to_update: [],
          keywords_to_add: [],
          keywords_to_update: [],
        },
      ],
      {
        budgetPorCampanha: new Map([["23828877112", "customers/3842554719/campaignBudgets/9001"]]),
        locCriterionPorCampanhaEGeo: new Map([
          ["23828877112|1001655", "customers/3842554719/campaignCriteria/23828877112~1001655"],
        ]),
        negativasFiltradasPorOp: new Map(),
      },
    );
    expect(compiled.mutateOperations).toHaveLength(4);
    expect(compiled.mutateOperations[0]?.campaignBudgetOperation).toMatchObject({
      update: { amountMicros: "350000000" },
      updateMask: "amountMicros",
    });
    expect(compiled.mutateOperations[1]?.campaignOperation).toMatchObject({
      updateMask: "maximizeConversions.targetCpaMicros",
    });
  });

  it("10. controla escrita real com flag global + teto opcional de emergência (sem IDs fixos libera toda conta admitida)", async () => {
    expect(execucaoRealPilotoHabilitadaParaConta(RONALDO_CID, "true", "")).toBe(true);
    expect(execucaoRealPilotoHabilitadaParaConta(CLEBER_CID, "true", "")).toBe(true);
    expect(execucaoRealPilotoHabilitadaParaConta(RONALDO_CID, "true", RONALDO_CID)).toBe(true);
    expect(execucaoRealPilotoHabilitadaParaConta(CLEBER_CID, "true", RONALDO_CID)).toBe(false);
    expect(execucaoRealPilotoHabilitadaParaConta(RONALDO_CID, "false", "")).toBe(false);
    expect(execucaoRealPilotoHabilitadaParaConta(RONALDO_CID, "false", RONALDO_CID)).toBe(false);

    const { admin } = criarSupabaseDub();
    const { fetchImpl } = criarFetchCleberMock();
    const transporte = { fetchImpl, appConfig: TRANSPORTE_CONFIG, accessToken: "at-test" };

    const escopoTetoVmbc = {
      allowedOrgIds: lerAllowlistOrgsPiloto(ORG_BGS),
      allowedCustomerIds: lerAllowlistClientesPiloto(`${CLEBER_CID},${VMBC_CID}`),
      liveExecutionEnabled: "true",
      liveExecutionCustomerIds: lerAllowlistExecucaoRealPiloto(VMBC_CID),
    };

    const lista = await listarContasAutorizadasPiloto(admin, ORG_BGS, escopoTetoVmbc);
    expect(lista.ok).toBe(true);
    if (!lista.ok) return;
    const porId = new Map(lista.contas.map((c) => [c.customerId, c.live_execution_enabled]));
    expect(porId.get(CLEBER_CID)).toBe(false);
    expect(porId.get(VMBC_CID)).toBe(true);

    // Plano para Cleber permanece bloqueado quando o teto opcional de emergência não inclui a conta
    const planoCleber = await proporPlanoGoogleAds(
      {
        admin,
        organizationId: ORG_BGS,
        actor: { type: "api_token", id: "tok-gpt" },
        escopoOverride: escopoTetoVmbc,
        liveExecutionEnabledOverride: "true",
        liveExecutionCustomersOverride: VMBC_CID,
        transporte,
      },
      {
        customer_id: CLEBER_CID,
        kind: "negatives",
        reason: "Teste negativa com teto opcional de emergência",
        operations: [
          {
            type: "add_negative_keywords",
            level: "campaign",
            campaign_id: "23828877112",
            negatives: [{ text: "jurisbrasil", match_type: "PHRASE" }],
          },
        ],
      },
    );
    expect(planoCleber.ok).toBe(true);
    if (!planoCleber.ok) return;
    expect(planoCleber.dados.live_execution_enabled).toBe(false);
    expect(planoCleber.dados.execution_mode_available).toBe("dry_run_only");

    await aprovarPlanoGoogleAdsPorHumano(
      { admin, organizationId: ORG_BGS, via: "session", actorUserId: USER_HUMANO, escopoOverride: escopoTetoVmbc },
      { plan_id: planoCleber.dados.plan_id, plan_hash: planoCleber.dados.plan_hash },
    );

    const dryCleber = await executarPlanoGoogleAds(
      {
        admin,
        organizationId: ORG_BGS,
        actor: { type: "api_token", id: "tok-gpt" },
        escopoOverride: escopoTetoVmbc,
        liveExecutionEnabledOverride: "true",
        liveExecutionCustomersOverride: VMBC_CID,
        transporte,
      },
      { plan_id: planoCleber.dados.plan_id, plan_hash: planoCleber.dados.plan_hash, dry_run: true },
    );
    expect(dryCleber.ok).toBe(true);
    if (dryCleber.ok) expect(dryCleber.dados.status).toBe("dry_run_ok");

    const liveCleberBloqueado = await executarPlanoGoogleAds(
      {
        admin,
        organizationId: ORG_BGS,
        actor: { type: "api_token", id: "tok-gpt" },
        escopoOverride: escopoTetoVmbc,
        liveExecutionEnabledOverride: "true",
        liveExecutionCustomersOverride: VMBC_CID,
        transporte,
      },
      { plan_id: planoCleber.dados.plan_id, plan_hash: planoCleber.dados.plan_hash, dry_run: false },
    );
    expect(liveCleberBloqueado.ok).toBe(false);
    if (!liveCleberBloqueado.ok) {
      expect(liveCleberBloqueado.erro).toBe("live_execution_blocked");
      expect(liveCleberBloqueado.detalhe).toContain("GOOGLE_ADS_PILOT_LIVE_EXECUTION_CUSTOMERS");
    }
  });

  it("11. admite conta nova dinamicamente sem .env, isola BGS vs Abrange e corta acesso na hora ao revogar/remover", async () => {
    const db = criarSupabaseDub();
    const { fetchImpl } = criarFetchCleberMock({
      customerId: NOVA_CONTA_CID,
      descriptiveName: "Cliente Novo Abrange",
    });
    const transporte = { fetchImpl, appConfig: TRANSPORTE_CONFIG, accessToken: "at-test" };
    const semTeto = {
      allowedOrgIds: lerAllowlistOrgsPiloto(""),
      allowedCustomerIds: lerAllowlistClientesPiloto(""),
      liveExecutionEnabled: "true",
      liveExecutionCustomerIds: lerAllowlistExecucaoRealPiloto(""),
    };

    // 1) Nova conta conectada na Abrange (MCC 1017712100), ainda NÃO admitida (agent_access_enabled=false)
    db.adicionarConta({
      organization_id: ORG_ABRANGE,
      customer_id: NOVA_CONTA_CID,
      login_customer_id: ABRANGE_MCC,
      label: "Cliente Novo Abrange",
      refresh_token: "rt_abrange_novo_secreto",
      agent_access_enabled: false,
      agent_admitted_at: null,
    });

    const recusadaAntes = await resolverConexaoAutorizadaPiloto(db.admin, ORG_ABRANGE, NOVA_CONTA_CID, semTeto);
    expect(recusadaAntes.ok).toBe(false);
    if (!recusadaAntes.ok) {
      expect(recusadaAntes.falha).toBe("sem_permissao");
      expect(recusadaAntes.detalhe).toContain("admitida");
    }

    // 2) Admin admite a conta na Abrange => imediatamente disponível sem tocar no .env
    db.definirAdmissao(ORG_ABRANGE, NOVA_CONTA_CID, true);
    const listaAbrange = await listarContasAutorizadasPiloto(db.admin, ORG_ABRANGE, semTeto);
    expect(listaAbrange.ok).toBe(true);
    if (listaAbrange.ok) {
      expect(listaAbrange.contas.map((c) => c.customerId)).toEqual([NOVA_CONTA_CID]);
      expect(listaAbrange.contas[0]?.loginCustomerId).toBe(ABRANGE_MCC);
      expect(listaAbrange.contas[0]?.live_execution_enabled).toBe(true);
    }

    // BGS não enxerga e não acessa a conta da Abrange (isolamento absoluto)
    const bgsTentaAbrange = await resolverConexaoAutorizadaPiloto(db.admin, ORG_BGS, NOVA_CONTA_CID, semTeto);
    expect(bgsTentaAbrange.ok).toBe(false);
    const abrangeTentaBgs = await resolverConexaoAutorizadaPiloto(db.admin, ORG_ABRANGE, CLEBER_CID, semTeto);
    expect(abrangeTentaBgs.ok).toBe(false);

    // 3) Proposta + aprovação humana na Abrange + dry_run funcionam na conta recém-admitida
    const propAbrange = await proporPlanoGoogleAds(
      {
        admin: db.admin,
        organizationId: ORG_ABRANGE,
        actor: { type: "api_token", id: "tok-abrange" },
        escopoOverride: semTeto,
        liveExecutionEnabledOverride: "true",
        liveExecutionCustomersOverride: "",
        transporte,
      },
      {
        customer_id: NOVA_CONTA_CID,
        kind: "negatives",
        reason: "Negativa em nova conta admitida da Abrange",
        operations: [
          {
            type: "add_negative_keywords",
            level: "campaign",
            campaign_id: "23828877112",
            negatives: [{ text: "jurisbrasil", match_type: "PHRASE" }],
          },
        ],
      },
    );
    expect(propAbrange.ok).toBe(true);
    if (!propAbrange.ok) return;
    expect(propAbrange.dados.live_execution_enabled).toBe(true);

    const aprovBgsCruzada = await aprovarPlanoGoogleAdsPorHumano(
      { admin: db.admin, organizationId: ORG_BGS, via: "session", actorUserId: USER_HUMANO, escopoOverride: semTeto },
      { plan_id: propAbrange.dados.plan_id, plan_hash: propAbrange.dados.plan_hash },
    );
    expect(aprovBgsCruzada.ok).toBe(false);

    const aprovAbrange = await aprovarPlanoGoogleAdsPorHumano(
      { admin: db.admin, organizationId: ORG_ABRANGE, via: "session", actorUserId: USER_HUMANO, escopoOverride: semTeto },
      { plan_id: propAbrange.dados.plan_id, plan_hash: propAbrange.dados.plan_hash },
    );
    expect(aprovAbrange.ok).toBe(true);

    // Plano expirado continua bloqueado (410 plan_expired) mesmo com escrita global ligada
    const row = db.plans.get(propAbrange.dados.plan_id);
    if (row) {
      db.plans.set(propAbrange.dados.plan_id, {
        ...row,
        status: "expired",
        expires_at: new Date(Date.now() - 60_000).toISOString(),
      });
    }
    const execExpirado = await executarPlanoGoogleAds(
      {
        admin: db.admin,
        organizationId: ORG_ABRANGE,
        actor: { type: "api_token", id: "tok-abrange" },
        escopoOverride: semTeto,
        liveExecutionEnabledOverride: "true",
        liveExecutionCustomersOverride: "",
        transporte,
      },
      { plan_id: propAbrange.dados.plan_id, plan_hash: propAbrange.dados.plan_hash, dry_run: false },
    );
    expect(execExpirado.ok).toBe(false);
    if (!execExpirado.ok) expect(execExpirado.erro).toBe("plan_expired");

    // 4) Novo plano aprovado => revogar admissão corta acesso IMEDIATAMENTE (inclusive dry_run e execução real)
    const propAbrange2 = await proporPlanoGoogleAds(
      {
        admin: db.admin,
        organizationId: ORG_ABRANGE,
        actor: { type: "api_token", id: "tok-abrange" },
        escopoOverride: semTeto,
        liveExecutionEnabledOverride: "true",
        liveExecutionCustomersOverride: "",
        transporte,
      },
      {
        customer_id: NOVA_CONTA_CID,
        kind: "negatives",
        reason: "Teste corte imediato pós-revogação",
        operations: [
          {
            type: "add_negative_keywords",
            level: "campaign",
            campaign_id: "23828877112",
            negatives: [{ text: "jurisbrasil", match_type: "PHRASE" }],
          },
        ],
      },
    );
    expect(propAbrange2.ok).toBe(true);
    if (!propAbrange2.ok) return;

    await aprovarPlanoGoogleAdsPorHumano(
      { admin: db.admin, organizationId: ORG_ABRANGE, via: "session", actorUserId: USER_HUMANO, escopoOverride: semTeto },
      { plan_id: propAbrange2.dados.plan_id, plan_hash: propAbrange2.dados.plan_hash },
    );

    const dryAntesRevogar = await executarPlanoGoogleAds(
      {
        admin: db.admin,
        organizationId: ORG_ABRANGE,
        actor: { type: "api_token", id: "tok-abrange" },
        escopoOverride: semTeto,
        liveExecutionEnabledOverride: "true",
        liveExecutionCustomersOverride: "",
        transporte,
      },
      { plan_id: propAbrange2.dados.plan_id, plan_hash: propAbrange2.dados.plan_hash, dry_run: true },
    );
    expect(dryAntesRevogar.ok).toBe(true);

    // Revogar acesso no banco => falha imediatamente
    db.definirAdmissao(ORG_ABRANGE, NOVA_CONTA_CID, false);
    const aposRevogar = await executarPlanoGoogleAds(
      {
        admin: db.admin,
        organizationId: ORG_ABRANGE,
        actor: { type: "api_token", id: "tok-abrange" },
        escopoOverride: semTeto,
        liveExecutionEnabledOverride: "true",
        liveExecutionCustomersOverride: "",
        transporte,
      },
      { plan_id: propAbrange2.dados.plan_id, plan_hash: propAbrange2.dados.plan_hash, dry_run: false },
    );
    expect(aposRevogar.ok).toBe(false);
    if (!aposRevogar.ok) expect(aposRevogar.erro).toBe("sem_permissao");

    // Readmitir e depois remover completamente => também falha imediatamente
    db.definirAdmissao(ORG_ABRANGE, NOVA_CONTA_CID, true);
    db.removerConta(ORG_ABRANGE, NOVA_CONTA_CID);
    const aposRemover = await executarPlanoGoogleAds(
      {
        admin: db.admin,
        organizationId: ORG_ABRANGE,
        actor: { type: "api_token", id: "tok-abrange" },
        escopoOverride: semTeto,
        liveExecutionEnabledOverride: "true",
        liveExecutionCustomersOverride: "",
        transporte,
      },
      { plan_id: propAbrange2.dados.plan_id, plan_hash: propAbrange2.dados.plan_hash, dry_run: true },
    );
    expect(aposRemover.ok).toBe(false);
    if (!aposRemover.ok) expect(aposRemover.erro).toBe("sem_permissao");
  });
});
