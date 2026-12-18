import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { auditSpy } = vi.hoisted(() => ({
  auditSpy: vi.fn(),
}));

vi.mock("@/lib/audit", () => ({
  audit: (...args: unknown[]) => auditSpy(...args),
}));

import { conferirMccGoogleAds } from "@/lib/plataformas-de-anuncio/google/api-google-ads";
import { emitirEstado, verificarEstado } from "@/lib/plataformas-de-anuncio/google/estado";
import {
  admitirContasSelecionadasDaMcc,
  consultarClientesDaMccDaOrganizacao,
  desconectarMccDaOrganizacao,
} from "@/lib/plataformas-de-anuncio/google/mcc-google-ads";
import {
  lerAllowlistClientesPiloto,
  lerAllowlistExecucaoRealPiloto,
  lerAllowlistOrgsPiloto,
  listarContasAutorizadasPiloto,
  PILOT_DEFAULT_ORG_ID_BGS,
  resolverConexaoAutorizadaPiloto,
} from "@/lib/plataformas-de-anuncio/google/piloto-escopo";
import {
  aprovarPlanoGoogleAdsPorHumano,
  executarPlanoGoogleAds,
} from "@/lib/plataformas-de-anuncio/google/piloto-execucao";
import { gerarRelatorioCompletoGoogleAds } from "@/lib/plataformas-de-anuncio/google/piloto-leitura";
import { proporPlanoGoogleAds } from "@/lib/plataformas-de-anuncio/google/piloto-planos";

const ORG_ABRANGE = "9e34360e-4bc5-47be-a500-925896c1d798";
const ORG_BGS = PILOT_DEFAULT_ORG_ID_BGS;
const USER_ADMIN = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const AUTH_SESSION = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const SEGREDO = "segredo-interno-para-teste-de-mcc-123456";
const MCC_ABRANGE = "1017712100";
const CID_A = "1112223334";
const CID_B = "2223334445";
const CID_C_NAO_SELECIONADA = "3334445556";
const CID_INDIVIDUAL_ABRANGE = "5556667778";
const CID_BGS_INDIVIDUAL = "3842554719";
const BGS_MCC = "8824067650";
const CID_FORA_DA_MCC = "9998887776";

const TRANSPORTE_CONFIG = {
  clientId: "cid-test",
  clientSecret: "csec-test",
  developerToken: "dev-test",
  redirectUri: "https://crm.seguevenda.app.br/api/v1/plataformas-de-anuncio/google/callback",
};

interface MccRow {
  organization_id: string;
  mcc_customer_id: string;
  label: string;
  refresh_token_encrypted: string;
  connected_by_user_id: string | null;
  created_at: string;
  updated_at: string;
}

interface ReportingRow {
  organization_id: string;
  customer_id: string;
  login_customer_id: string | null;
  label: string;
  refresh_token_encrypted: string;
  source_mcc_customer_id: string | null;
  agent_access_enabled: boolean;
  agent_admitted_by_user_id: string | null;
  agent_admitted_at: string | null;
}

function criarSupabaseMccDub() {
  const mccs: MccRow[] = [
    {
      organization_id: ORG_ABRANGE,
      mcc_customer_id: MCC_ABRANGE,
      label: "MCC Abrange",
      refresh_token_encrypted: "enc:rt_mcc_abrange_secreto",
      connected_by_user_id: USER_ADMIN,
      created_at: "2026-12-18T18:00:00.000Z",
      updated_at: "2026-12-18T18:00:00.000Z",
    },
  ];
  const reporting: ReportingRow[] = [
    {
      organization_id: ORG_ABRANGE,
      customer_id: CID_A,
      login_customer_id: MCC_ABRANGE,
      label: "Cliente A Preexistente",
      refresh_token_encrypted: "enc:rt_mcc_abrange_secreto",
      source_mcc_customer_id: null,
      agent_access_enabled: false,
      agent_admitted_by_user_id: null,
      agent_admitted_at: null,
    },
    {
      organization_id: ORG_BGS,
      customer_id: CID_BGS_INDIVIDUAL,
      login_customer_id: BGS_MCC,
      label: "Cleber Naylor",
      refresh_token_encrypted: "enc:rt_bgs_cleber_secreto",
      source_mcc_customer_id: null,
      agent_access_enabled: true,
      agent_admitted_by_user_id: USER_ADMIN,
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
    let pendingDelete = false;

    const executarDelete = () => {
      if (table === "google_ads_mcc_connections") {
        const removidos: MccRow[] = [];
        for (let i = mccs.length - 1; i >= 0; i--) {
          const m = mccs[i]!;
          if (
            (filtros.organization_id === undefined || m.organization_id === filtros.organization_id) &&
            (filtros.mcc_customer_id === undefined || m.mcc_customer_id === filtros.mcc_customer_id)
          ) {
            removidos.push(m);
            mccs.splice(i, 1);
          }
        }
        return removidos;
      }
      if (table === "google_ads_reporting_accounts") {
        const removidos: ReportingRow[] = [];
        for (let i = reporting.length - 1; i >= 0; i--) {
          const r = reporting[i]!;
          if (
            (filtros.organization_id === undefined || r.organization_id === filtros.organization_id) &&
            (filtros.source_mcc_customer_id === undefined || r.source_mcc_customer_id === filtros.source_mcc_customer_id) &&
            (filtros.customer_id === undefined || r.customer_id === filtros.customer_id)
          ) {
            removidos.push(r);
            reporting.splice(i, 1);
          }
        }
        return removidos;
      }
      return [];
    };

    const builder: Record<string, unknown> = {
      select: () => builder,
      not: (col: string, op: string, val: unknown) => {
        if (table === "google_ads_reporting_accounts" && col === "refresh_token_encrypted" && op === "is" && val === null) {
          exigirRtNaoNulo = true;
        }
        return builder;
      },
      order: () => builder,
      eq: (col: string, val: unknown) => {
        filtros[col] = val;
        return builder;
      },
      delete: () => {
        pendingDelete = true;
        return builder;
      },
      upsert: async (input: ReportingRow | ReportingRow[]) => {
        if (table === "google_ads_reporting_accounts") {
          const rows = Array.isArray(input) ? input : [input];
          for (const row of rows) {
            const idx = reporting.findIndex(
              (r) => r.organization_id === row.organization_id && r.customer_id === row.customer_id,
            );
            if (idx >= 0) reporting[idx] = { ...reporting[idx], ...row };
            else reporting.push({ ...row });
          }
        }
        return { data: null, error: null };
      },
      insert: (row: Record<string, unknown>) => {
        if (table === "google_ads_change_plans") {
          const id = `22222222-2222-4222-8222-${String(planSeq++).padStart(12, "0")}`;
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
          idemp.set(key, { ...row });
          pendingInsert = { ...row };
        }
        return builder;
      },
      update: (patch: Record<string, unknown>) => {
        pendingUpdate = patch;
        return builder;
      },
      maybeSingle: async () => {
        if (pendingDelete) {
          const removidos = executarDelete();
          return { data: removidos[0] ?? null, error: null };
        }
        if (table === "google_ads_mcc_connections") {
          const row = mccs.find(
            (m) => m.organization_id === filtros.organization_id && m.mcc_customer_id === filtros.mcc_customer_id,
          );
          return { data: row ?? null, error: null };
        }
        if (table === "google_ads_reporting_accounts") {
          const row = reporting.find(
            (r) => r.organization_id === filtros.organization_id && r.customer_id === filtros.customer_id,
          );
          return { data: row ?? null, error: null };
        }
        if (table === "google_ads_change_plans") {
          const row = plans.get(String(filtros.id ?? ""));
          if (!row || row.organization_id !== filtros.organization_id) return { data: null, error: null };
          return { data: row, error: null };
        }
        return { data: null, error: null };
      },
      single: async () => {
        if (pendingInsert) return { data: pendingInsert, error: null };
        return { data: null, error: null };
      },
      then: (resolve: (v: unknown) => void) => {
        if (pendingDelete) {
          return resolve({ data: executarDelete(), error: null });
        }
        if (pendingUpdate && table === "google_ads_change_plans") {
          const id = String(filtros.id ?? "");
          const cur = plans.get(id);
          if (cur && cur.organization_id === filtros.organization_id) {
            plans.set(id, { ...cur, ...pendingUpdate });
          }
          return resolve({ data: null, error: null });
        }
        if (table === "google_ads_mcc_connections") {
          const rows = mccs.filter((m) =>
            filtros.organization_id === undefined || m.organization_id === filtros.organization_id,
          );
          return resolve({ data: rows, error: null });
        }
        if (table === "google_ads_reporting_accounts") {
          const rows = reporting.filter((r) => {
            if (filtros.organization_id !== undefined && r.organization_id !== filtros.organization_id) return false;
            if (filtros.agent_access_enabled !== undefined && r.agent_access_enabled !== filtros.agent_access_enabled) return false;
            if (exigirRtNaoNulo && !r.refresh_token_encrypted) return false;
            return true;
          });
          return resolve({ data: rows, error: null });
        }
        return resolve({ data: [], error: null });
      },
    };
    return builder;
  };

  const rpc = async (fn: string, args: Record<string, unknown>) => {
    if (fn === "fn_decrypt_oauth") {
      return { data: String(args.ciphertext ?? "").replace(/^enc:/, ""), error: null };
    }
    return { data: null, error: null };
  };

  return { admin: { from, rpc } as never, reporting, mccs, plans };
}

function criarFetchMccAbrangeMock() {
  const loginHeaders: string[] = [];
  const mutateCalls: Array<Record<string, unknown>> = [];

  const fetchImpl: typeof fetch = async (input, init) => {
    const url = String(input);
    const headers = (init?.headers ?? {}) as Record<string, string>;
    if (headers["login-customer-id"]) loginHeaders.push(headers["login-customer-id"]);
    const body = init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : {};

    if (url.endsWith("googleAds:mutate")) {
      mutateCalls.push(body);
      return new Response(JSON.stringify({ mutateOperationResponses: [{ ok: true }] }), { status: 200 });
    }

    const q = String(body.query ?? "");
    if (q.includes("FROM customer_client")) {
      return new Response(
        JSON.stringify([
          {
            results: [
              {
                customerClient: {
                  id: CID_A,
                  descriptiveName: "Abrange Auto Alpha",
                  manager: false,
                  status: "ENABLED",
                  currencyCode: "BRL",
                  timeZone: "America/Sao_Paulo",
                  level: "1",
                  testAccount: false,
                },
              },
              {
                customerClient: {
                  id: CID_B,
                  descriptiveName: "Abrange Veiculos Beta",
                  manager: false,
                  status: "ENABLED",
                  currencyCode: "BRL",
                  timeZone: "America/Sao_Paulo",
                  level: "1",
                  testAccount: false,
                },
              },
              {
                customerClient: {
                  id: CID_C_NAO_SELECIONADA,
                  descriptiveName: "Abrange Fora Da Selecao",
                  manager: false,
                  status: "ENABLED",
                  currencyCode: "BRL",
                  timeZone: "America/Sao_Paulo",
                  level: "1",
                  testAccount: false,
                },
              },
              {
                customerClient: {
                  id: "4445556667",
                  descriptiveName: "Sub-MCC Ignorada",
                  manager: true,
                  status: "ENABLED",
                  level: "1",
                },
              },
            ],
          },
        ]),
        { status: 200 },
      );
    }

    if (q.includes("FROM customer LIMIT 1")) {
      return new Response(
        JSON.stringify([
          {
            results: [
              {
                customer: {
                  id: CID_A,
                  descriptiveName: "Abrange Auto Alpha",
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

    if (q.includes("FROM campaign") && q.includes("campaign.status != 'REMOVED'")) {
      return new Response(
        JSON.stringify([
          {
            results: [
              {
                campaign: {
                  id: "700111222",
                  resourceName: `customers/${CID_A}/campaigns/700111222`,
                  name: "Abrange Pesquisa Alpha",
                  status: "ENABLED",
                  advertisingChannelType: "SEARCH",
                  biddingStrategyType: "MAXIMIZE_CONVERSIONS",
                  campaignBudget: `customers/${CID_A}/campaignBudgets/8001`,
                },
                campaignBudget: { amountMicros: "150000000" },
                metrics: { impressions: "1200", clicks: "85", costMicros: "240000000", conversions: "12", allConversions: "12" },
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
                  resourceName: `customers/${CID_A}/conversionActions/1`,
                  name: "WhatsApp Abrange",
                  category: "CONTACT",
                  type: "WEBPAGE",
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

    if (q.includes("segments.conversion_action")) {
      return new Response(
        JSON.stringify([
          {
            results: [
              {
                segments: { conversionActionName: "WhatsApp Abrange", conversionActionCategory: "CONTACT" },
                metrics: { conversions: "12", allConversions: "12" },
              },
            ],
          },
        ]),
        { status: 200 },
      );
    }

    return new Response(JSON.stringify([{ results: [] }]), { status: 200 });
  };

  return { fetchImpl, loginHeaders, mutateCalls };
}

describe("Conectar MCC e admissão em lote (Abrange / multi-org)", () => {
  beforeEach(() => {
    auditSpy.mockClear();
    process.env.GOOGLE_ADS_OAUTH_CLIENT_ID = "cid-test";
    process.env.GOOGLE_ADS_OAUTH_CLIENT_SECRET = "csec-test";
    process.env.GOOGLE_ADS_DEVELOPER_TOKEN = "dev-test";
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("1. assina e valida state OAuth de MCC, recusa adulteração/expiração e mantém compatibilidade com relatório", () => {
    const agora = new Date("2026-12-18T21:00:00Z");
    const stateMcc = emitirEstado(
      {
        organizationId: ORG_ABRANGE,
        userId: USER_ADMIN,
        api: "google_ads",
        authSessionId: AUTH_SESSION,
        mcc: { mccCustomerId: "101-771-2100", label: "MCC Abrange" },
      },
      { segredo: SEGREDO, agora, nonce: "nonce-mcc-1" },
    );

    const lidoMcc = verificarEstado(stateMcc, { segredo: SEGREDO, agora });
    expect(lidoMcc?.organizationId).toBe(ORG_ABRANGE);
    expect(lidoMcc?.mcc?.mccCustomerId).toBe(MCC_ABRANGE);
    expect(lidoMcc?.relatorio).toBeUndefined();

    // Expirado
    const expirado = verificarEstado(stateMcc, {
      segredo: SEGREDO,
      agora: new Date(agora.getTime() + 15 * 60 * 1000),
    });
    expect(expirado).toBeNull();

    // Adulterado (altera o último dígito hexadecimal da assinatura HMAC)
    const ultimo = stateMcc.at(-1);
    const stateAdulterado = `${stateMcc.slice(0, -1)}${ultimo === "0" ? "1" : "0"}`;
    expect(verificarEstado(stateAdulterado, { segredo: SEGREDO, agora })).toBeNull();

    // Não permite misturar relatório e MCC no mesmo state
    expect(() =>
      emitirEstado(
        {
          organizationId: ORG_ABRANGE,
          userId: USER_ADMIN,
          api: "google_ads",
          authSessionId: AUTH_SESSION,
          relatorio: { customerId: CID_A, loginCustomerId: MCC_ABRANGE, label: "A" },
          mcc: { mccCustomerId: MCC_ABRANGE, label: "MCC" },
        },
        { segredo: SEGREDO, agora },
      ),
    ).toThrow();
  });

  it("2. conferirMccGoogleAds aceita MCC (manager=true) e recusa anunciante comum (manager=false)", async () => {
    const fetchMgr = vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(
      new Response(
        JSON.stringify({ results: [{ customer: { id: MCC_ABRANGE, descriptiveName: "MCC Abrange", manager: true } }] }),
        { status: 200 },
      ),
    );
    const okMgr = await conferirMccGoogleAds("at-test", MCC_ABRANGE);
    expect(okMgr.ok).toBe(true);
    if (okMgr.ok) expect(okMgr.dados.descriptiveName).toBe("MCC Abrange");

    fetchMgr.mockResolvedValueOnce(
      new Response(
        JSON.stringify({ results: [{ customer: { id: CID_A, descriptiveName: "Anunciante", manager: false } }] }),
        { status: 200 },
      ),
    );
    const recusaAdv = await conferirMccGoogleAds("at-test", CID_A);
    expect(recusaAdv.ok).toBe(false);
    if (!recusaAdv.ok) expect(recusaAdv.falha).toBe("sem_permissao");
  });

  it("3. lista clientes vinculados da MCC da Abrange ignorando sub-MCC e isola completamente da BGS", async () => {
    const db = criarSupabaseMccDub();
    const { fetchImpl } = criarFetchMccAbrangeMock();

    const lista = await consultarClientesDaMccDaOrganizacao(db.admin, ORG_ABRANGE, "101-771-2100", {
      fetchImpl,
      appConfig: TRANSPORTE_CONFIG,
      accessToken: "at-test",
    });
    expect(lista.ok).toBe(true);
    if (!lista.ok) return;

    // Ignora sub-MCC (manager: true) e sinaliza CID_A como já conectada (ainda não admitida)
    expect(lista.clientes.map((c) => c.customerId).sort()).toEqual([CID_A, CID_B, CID_C_NAO_SELECIONADA].sort());
    const alpha = lista.clientes.find((c) => c.customerId === CID_A);
    expect(alpha?.jaConectada).toBe(true);
    expect(alpha?.jaAdmitida).toBe(false);

    // BGS não consegue consultar a MCC da Abrange
    const crossOrg = await consultarClientesDaMccDaOrganizacao(db.admin, ORG_BGS, MCC_ABRANGE, {
      fetchImpl,
      appConfig: TRANSPORTE_CONFIG,
      accessToken: "at-test",
    });
    expect(crossOrg.ok).toBe(false);
    if (!crossOrg.ok) expect(crossOrg.erro).toBe("sem_conexao");
  });

  it("4. admite em lote apenas as contas selecionadas, exclui não selecionadas e recusa conta fora da MCC", async () => {
    const db = criarSupabaseMccDub();
    const { fetchImpl } = criarFetchMccAbrangeMock();
    const transporte = { fetchImpl, appConfig: TRANSPORTE_CONFIG, accessToken: "at-test" };
    const semTeto = {
      allowedOrgIds: lerAllowlistOrgsPiloto(""),
      allowedCustomerIds: lerAllowlistClientesPiloto(""),
      liveExecutionEnabled: "true",
      liveExecutionCustomerIds: lerAllowlistExecucaoRealPiloto(""),
    };

    // Tentativa com ID que NÃO pertence à MCC => recusa tudo (fail-closed) sem admitir nenhuma
    const tentativaInvalida = await admitirContasSelecionadasDaMcc(
      { admin: db.admin, organizationId: ORG_ABRANGE, actorUserId: USER_ADMIN, transporte },
      {
        mccCustomerId: MCC_ABRANGE,
        contas: [
          { customerId: CID_A, label: "Abrange Alpha" },
          { customerId: CID_FORA_DA_MCC, label: "Conta Externa" },
        ],
      },
    );
    expect(tentativaInvalida.ok).toBe(false);
    if (!tentativaInvalida.ok) {
      expect(tentativaInvalida.erro).toBe("conta_fora_da_mcc");
      expect(tentativaInvalida.contas_recusadas).toEqual([CID_FORA_DA_MCC]);
    }
    expect(
      db.reporting
        .filter((r) => r.organization_id === ORG_ABRANGE)
        .some((r) => r.agent_access_enabled),
    ).toBe(false);

    // Seleção válida: apenas CID_A e CID_B; CID_C_NAO_SELECIONADA fica de fora
    const okLote = await admitirContasSelecionadasDaMcc(
      { admin: db.admin, organizationId: ORG_ABRANGE, actorUserId: USER_ADMIN, transporte },
      {
        mccCustomerId: MCC_ABRANGE,
        contas: [
          { customerId: CID_A, label: "Abrange Alpha" },
          { customerId: CID_B, label: "Abrange Beta" },
        ],
      },
    );
    expect(okLote.ok).toBe(true);
    if (!okLote.ok) return;
    expect(okLote.admitidas.map((a) => a.customerId).sort()).toEqual([CID_A, CID_B].sort());

    const listadasNoJalin = await listarContasAutorizadasPiloto(db.admin, ORG_ABRANGE, semTeto);
    expect(listadasNoJalin.ok).toBe(true);
    if (listadasNoJalin.ok) {
      expect(listadasNoJalin.contas.map((c) => c.customerId).sort()).toEqual([CID_A, CID_B].sort());
      expect(listadasNoJalin.contas.every((c) => c.loginCustomerId === MCC_ABRANGE)).toBe(true);
    }

    // Conta não selecionada segue bloqueada no servidor
    const negadaC = await resolverConexaoAutorizadaPiloto(db.admin, ORG_ABRANGE, CID_C_NAO_SELECIONADA, semTeto);
    expect(negadaC.ok).toBe(false);
    if (!negadaC.ok) expect(negadaC.falha).toBe("sem_permissao");

    // Auditoria registrada
    expect(auditSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        action: "google_ads.mcc_accounts_admitted",
        organizationId: ORG_ABRANGE,
      }),
    );
  });

  it("5. valida leitura, proposta validateOnly, aprovação humana e dry_run=true em conta admitida pela MCC sem alterar campanhas", async () => {
    const db = criarSupabaseMccDub();
    const { fetchImpl, loginHeaders, mutateCalls } = criarFetchMccAbrangeMock();
    const transporte = { fetchImpl, appConfig: TRANSPORTE_CONFIG, accessToken: "at-test" };
    const semTeto = {
      allowedOrgIds: lerAllowlistOrgsPiloto(""),
      allowedCustomerIds: lerAllowlistClientesPiloto(""),
      liveExecutionEnabled: "true",
      liveExecutionCustomerIds: lerAllowlistExecucaoRealPiloto(""),
    };

    const lote = await admitirContasSelecionadasDaMcc(
      { admin: db.admin, organizationId: ORG_ABRANGE, actorUserId: USER_ADMIN, transporte },
      { mccCustomerId: MCC_ABRANGE, contas: [{ customerId: CID_A, label: "Abrange Alpha" }] },
    );
    expect(lote.ok).toBe(true);

    const conexao = await resolverConexaoAutorizadaPiloto(db.admin, ORG_ABRANGE, CID_A, semTeto);
    expect(conexao.ok).toBe(true);
    if (!conexao.ok) return;
    expect(conexao.dados.loginCustomerId).toBe(MCC_ABRANGE);

    // Leitura ao vivo
    const rel = await gerarRelatorioCompletoGoogleAds(
      conexao.dados,
      { agora: new Date("2026-12-18T18:00:00Z") },
      transporte,
    );
    expect(rel.ok).toBe(true);
    if (!rel.ok) return;
    expect(rel.dados.atual.campanhas).toHaveLength(1);
    expect(loginHeaders.every((h) => h === MCC_ABRANGE)).toBe(true);

    // Proposta validateOnly=true
    const prop = await proporPlanoGoogleAds(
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
        customer_id: CID_A,
        kind: "negatives",
        reason: "Teste simulação MCC Abrange sem alterar campanhas",
        operations: [
          {
            type: "add_negative_keywords",
            level: "campaign",
            campaign_id: "700111222",
            negatives: [{ text: "gratis", match_type: "EXACT" }],
          },
        ],
      },
    );
    expect(prop.ok).toBe(true);
    if (!prop.ok) return;

    // Autoaprovação por token continua bloqueada
    const autoAprov = await aprovarPlanoGoogleAdsPorHumano(
      { admin: db.admin, organizationId: ORG_ABRANGE, via: "token", actorUserId: USER_ADMIN, escopoOverride: semTeto },
      { plan_id: prop.dados.plan_id, plan_hash: prop.dados.plan_hash },
    );
    expect(autoAprov.ok).toBe(false);
    if (!autoAprov.ok) expect(autoAprov.erro).toBe("human_session_required");

    // Aprovação humana por sessão + simulação dry_run=true
    const aprov = await aprovarPlanoGoogleAdsPorHumano(
      { admin: db.admin, organizationId: ORG_ABRANGE, via: "session", actorUserId: USER_ADMIN, escopoOverride: semTeto },
      { plan_id: prop.dados.plan_id, plan_hash: prop.dados.plan_hash },
    );
    expect(aprov.ok).toBe(true);

    const dry = await executarPlanoGoogleAds(
      {
        admin: db.admin,
        organizationId: ORG_ABRANGE,
        actor: { type: "api_token", id: "tok-abrange" },
        escopoOverride: semTeto,
        liveExecutionEnabledOverride: "true",
        liveExecutionCustomersOverride: "",
        transporte,
      },
      { plan_id: prop.dados.plan_id, plan_hash: prop.dados.plan_hash, dry_run: true },
    );
    expect(dry.ok).toBe(true);
    if (dry.ok) {
      expect(dry.dados.status).toBe("dry_run_ok");
      expect(dry.dados.applied_operations_count).toBe(0);
    }

    // Todas as chamadas de mutate foram exclusivamente validateOnly=true
    expect(mutateCalls.length).toBeGreaterThanOrEqual(2);
    expect(mutateCalls.every((c) => c.validateOnly === true)).toBe(true);
  });

  it("6. ao desconectar a MCC da Abrange, revoga imediatamente contas admitidas por ela, bloqueia plano já aprovado e preserva conexões individuais (Abrange e BGS)", async () => {
    const db = criarSupabaseMccDub();
    const { fetchImpl } = criarFetchMccAbrangeMock();
    const transporte = { fetchImpl, appConfig: TRANSPORTE_CONFIG, accessToken: "at-test" };
    const semTeto = {
      allowedOrgIds: lerAllowlistOrgsPiloto(""),
      allowedCustomerIds: lerAllowlistClientesPiloto(""),
      liveExecutionEnabled: "true",
      liveExecutionCustomerIds: lerAllowlistExecucaoRealPiloto(""),
    };

    // Adiciona uma conta conectada individualmente na Abrange (independente da MCC)
    db.reporting.push({
      organization_id: ORG_ABRANGE,
      customer_id: CID_INDIVIDUAL_ABRANGE,
      login_customer_id: null,
      label: "Abrange Individual",
      refresh_token_encrypted: "enc:rt_abrange_ind",
      source_mcc_customer_id: null,
      agent_access_enabled: true,
      agent_admitted_by_user_id: USER_ADMIN,
      agent_admitted_at: "2026-12-18T12:00:00.000Z",
    });

    // Admite CID_A e CID_B pela MCC da Abrange
    const lote = await admitirContasSelecionadasDaMcc(
      { admin: db.admin, organizationId: ORG_ABRANGE, actorUserId: USER_ADMIN, transporte },
      {
        mccCustomerId: MCC_ABRANGE,
        contas: [
          { customerId: CID_A, label: "Abrange Alpha" },
          { customerId: CID_B, label: "Abrange Beta" },
        ],
      },
    );
    expect(lote.ok).toBe(true);
    expect(db.reporting.find((r) => r.customer_id === CID_A)?.source_mcc_customer_id).toBe(MCC_ABRANGE);

    // Plano criado e aprovado por humano em CID_A enquanto a MCC estava conectada
    const prop = await proporPlanoGoogleAds(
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
        customer_id: CID_A,
        kind: "negatives",
        reason: "Plano para testar corte imediato ao desconectar MCC",
        operations: [
          {
            type: "add_negative_keywords",
            level: "campaign",
            campaign_id: "700111222",
            negatives: [{ text: "gratis", match_type: "EXACT" }],
          },
        ],
      },
    );
    expect(prop.ok).toBe(true);
    if (!prop.ok) return;

    const aprov = await aprovarPlanoGoogleAdsPorHumano(
      { admin: db.admin, organizationId: ORG_ABRANGE, via: "session", actorUserId: USER_ADMIN, escopoOverride: semTeto },
      { plan_id: prop.dados.plan_id, plan_hash: prop.dados.plan_hash },
    );
    expect(aprov.ok).toBe(true);

    // Desconecta a MCC da Abrange => revoga CID_A e CID_B imediatamente
    const desconn = await desconectarMccDaOrganizacao(
      { admin: db.admin, organizationId: ORG_ABRANGE, actorUserId: USER_ADMIN },
      MCC_ABRANGE,
    );
    expect(desconn.ok).toBe(true);
    if (desconn.ok) {
      expect(desconn.revokedCustomerIds.sort()).toEqual([CID_A, CID_B].sort());
    }

    // Listagem da Abrange mantém apenas a conexão individual
    const listaAbrange = await listarContasAutorizadasPiloto(db.admin, ORG_ABRANGE, semTeto);
    expect(listaAbrange.ok).toBe(true);
    if (listaAbrange.ok) {
      expect(listaAbrange.contas.map((c) => c.customerId)).toEqual([CID_INDIVIDUAL_ABRANGE]);
    }

    // Resolução e execução (dry_run e real) de plano já aprovado em CID_A falham imediatamente
    const resA = await resolverConexaoAutorizadaPiloto(db.admin, ORG_ABRANGE, CID_A, semTeto);
    expect(resA.ok).toBe(false);
    if (!resA.ok) expect(resA.falha).toBe("sem_permissao");

    const execDry = await executarPlanoGoogleAds(
      {
        admin: db.admin,
        organizationId: ORG_ABRANGE,
        actor: { type: "api_token", id: "tok-abrange" },
        escopoOverride: semTeto,
        liveExecutionEnabledOverride: "true",
        liveExecutionCustomersOverride: "",
        transporte,
      },
      { plan_id: prop.dados.plan_id, plan_hash: prop.dados.plan_hash, dry_run: true },
    );
    expect(execDry.ok).toBe(false);
    if (!execDry.ok) expect(execDry.erro).toBe("sem_permissao");

    const execLive = await executarPlanoGoogleAds(
      {
        admin: db.admin,
        organizationId: ORG_ABRANGE,
        actor: { type: "api_token", id: "tok-abrange" },
        escopoOverride: semTeto,
        liveExecutionEnabledOverride: "true",
        liveExecutionCustomersOverride: "",
        transporte,
      },
      { plan_id: prop.dados.plan_id, plan_hash: prop.dados.plan_hash, dry_run: false },
    );
    expect(execLive.ok).toBe(false);
    if (!execLive.ok) expect(execLive.erro).toBe("sem_permissao");

    // Conexão individual da BGS segue intacta e acessível
    const bgsOk = await resolverConexaoAutorizadaPiloto(db.admin, ORG_BGS, CID_BGS_INDIVIDUAL, semTeto);
    expect(bgsOk.ok).toBe(true);

    // Defesa em profundidade: mesmo que restasse linha órfã com source_mcc_customer_id sem MCC ativa, é bloqueada
    db.reporting.push({
      organization_id: ORG_ABRANGE,
      customer_id: CID_A,
      login_customer_id: MCC_ABRANGE,
      label: "Orfã da MCC",
      refresh_token_encrypted: "enc:rt_orfa",
      source_mcc_customer_id: MCC_ABRANGE,
      agent_access_enabled: true,
      agent_admitted_by_user_id: USER_ADMIN,
      agent_admitted_at: "2026-12-18T12:00:00.000Z",
    });
    const listaSemOrfa = await listarContasAutorizadasPiloto(db.admin, ORG_ABRANGE, semTeto);
    expect(listaSemOrfa.ok).toBe(true);
    if (listaSemOrfa.ok) {
      expect(listaSemOrfa.contas.map((c) => c.customerId)).toEqual([CID_INDIVIDUAL_ABRANGE]);
    }
    const resOrfa = await resolverConexaoAutorizadaPiloto(db.admin, ORG_ABRANGE, CID_A, semTeto);
    expect(resOrfa.ok).toBe(false);
    if (!resOrfa.ok) {
      expect(resOrfa.falha).toBe("sem_permissao");
      expect(resOrfa.detalhe).toContain("desconectada");
    }

    expect(auditSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        action: "google_ads.mcc_disconnected",
        organizationId: ORG_ABRANGE,
        metadata: expect.objectContaining({
          mcc_customer_id: MCC_ABRANGE,
          revoked_count: 2,
        }),
      }),
    );
  });
});
