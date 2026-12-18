/**
 * Escopo por organização e transporte autenticado do Google Ads (BGS Marketing, Abrange e novas orgs).
 *
 * Isolamento estrito (FAIL-CLOSED):
 * - A fonte de verdade de admissão é o banco: a conta precisa existir em
 *   `public.google_ads_reporting_accounts` para a organização autenticada, com
 *   `agent_access_enabled = true` e `refresh_token_encrypted` válido (nunca cai
 *   no legado `ad_platform_connections` e contas visíveis só na MCC não entram sozinhas).
 * - As variáveis `GOOGLE_ADS_PILOT_ALLOWED_ORG_IDS`, `GOOGLE_ADS_PILOT_ALLOWED_CUSTOMERS` e
 *   `GOOGLE_ADS_PILOT_LIVE_EXECUTION_CUSTOMERS` são tetos opcionais de emergência: quando
 *   vazias, não bloqueiam contas admitidas no banco.
 * - Execução real na Google Ads API fica bloqueada enquanto
 *   `GOOGLE_ADS_PILOT_LIVE_EXECUTION_ENABLED` não for `"true"` (além de exigir
 *   aprovação humana verificável).
 * - Credenciais OAuth e refresh tokens nunca saem do servidor.
 */
import type { SupabaseClient } from "@supabase/supabase-js";

import { logger } from "@/lib/logger";
import { decryptWebhookSecret } from "@/lib/webhooks/secrets";

import {
  classificarRecusa,
  type ConexaoGoogleParaApi,
  type FalhaDaApiGoogle,
  type RespostaDaApiGoogle,
} from "./api-google-ads";
import { configuracaoDoGoogleAds, type AppDoGoogleAdsConfigurado } from "./config";
import type { ContaDeRelatorio } from "./contas-de-relatorio";
import { renovarToken } from "./token";
import { VERSAO_DA_API_DO_GOOGLE_ADS } from "./versao-da-api";

export const GOOGLE_ADS_HOST = "https://googleads.googleapis.com";
const PRAZO_MS = 20_000;

/** Referências do piloto BGS para documentação/configuração (nunca usadas como fallback automático). */
export const PILOT_DEFAULT_ORG_ID_BGS = "7d136748-b13c-480e-86f3-6036e9855521";
export const PILOT_DEFAULT_CUSTOMER_ID_CLEBER = "3842554719";

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export const normalizarCustomerId = (v: string): string => v.replace(/\D/g, "");

/** Lê `GOOGLE_ADS_PILOT_ALLOWED_CUSTOMERS` de forma fail-closed: ausente/vazia => Set vazio. */
export function lerAllowlistClientesPiloto(
  valorBruto = process.env.GOOGLE_ADS_PILOT_ALLOWED_CUSTOMERS,
): Set<string> {
  const texto = (valorBruto ?? "").trim();
  if (!texto) return new Set();
  const ids = texto
    .split(/[\s,;]+/)
    .map(normalizarCustomerId)
    .filter((id) => /^\d{10}$/.test(id));
  return new Set(ids);
}

/** Lê `GOOGLE_ADS_PILOT_ALLOWED_ORG_IDS` de forma fail-closed: ausente/vazia => Set vazio. */
export function lerAllowlistOrgsPiloto(
  valorBruto = process.env.GOOGLE_ADS_PILOT_ALLOWED_ORG_IDS,
): Set<string> {
  const texto = (valorBruto ?? "").trim();
  if (!texto) return new Set();
  const ids = texto
    .split(/[\s,;]+/)
    .map((s) => s.trim().toLowerCase())
    .filter((id) => UUID_REGEX.test(id));
  return new Set(ids);
}

/** Execução real só fica ligada com `GOOGLE_ADS_PILOT_LIVE_EXECUTION_ENABLED=true` explícito. */
export function execucaoRealPilotoHabilitada(
  valorBruto = process.env.GOOGLE_ADS_PILOT_LIVE_EXECUTION_ENABLED,
): boolean {
  return (valorBruto ?? "").trim().toLowerCase() === "true";
}

/**
 * Allowlist opcional de emergência de contas liberadas para escrita real na Google Ads API.
 * Quando vazia, vale a admissão por conta no banco (`agent_access_enabled = true`).
 */
export function lerAllowlistExecucaoRealPiloto(
  valorBruto = process.env.GOOGLE_ADS_PILOT_LIVE_EXECUTION_CUSTOMERS,
): Set<string> {
  return lerAllowlistClientesPiloto(valorBruto);
}

/**
 * Verifica se a conta específica pode executar mutações reais (não-dry-run).
 * Exige `GOOGLE_ADS_PILOT_LIVE_EXECUTION_ENABLED=true`. Se
 * `GOOGLE_ADS_PILOT_LIVE_EXECUTION_CUSTOMERS` estiver preenchida, atua como teto
 * opcional de emergência; quando vazia, toda conta admitida no banco fica elegível.
 */
export function execucaoRealPilotoHabilitadaParaConta(
  customerId: string,
  flagBruta = process.env.GOOGLE_ADS_PILOT_LIVE_EXECUTION_ENABLED,
  allowlistBruta = process.env.GOOGLE_ADS_PILOT_LIVE_EXECUTION_CUSTOMERS,
): boolean {
  if (!execucaoRealPilotoHabilitada(flagBruta)) return false;
  const cid = normalizarCustomerId(customerId);
  if (!/^\d{10}$/.test(cid)) return false;
  const teto = lerAllowlistExecucaoRealPiloto(allowlistBruta);
  if (teto.size > 0) return teto.has(cid);
  return true;
}

export interface ConfigEscopoPiloto {
  allowedCustomerIds?: Set<string>;
  allowedOrgIds?: Set<string>;
  liveExecutionEnabled?: string;
  liveExecutionCustomerIds?: Set<string>;
}

export interface DepsTransporteGoogleAds {
  fetchImpl?: typeof fetch;
  appConfig?: AppDoGoogleAdsConfigurado | null;
  accessToken?: string;
}

export interface ContaAutorizadaPiloto extends ContaDeRelatorio {
  permitida_no_piloto: boolean;
  agent_access_enabled: boolean;
  agent_admitted_at: string | null;
  live_execution_enabled: boolean;
}

export async function listarContasAutorizadasPiloto(
  admin: SupabaseClient,
  orgId: string,
  escopoOverride?: ConfigEscopoPiloto,
): Promise<
  | { ok: true; contas: ContaAutorizadaPiloto[]; allowlist_ativa: true }
  | { ok: false; falha: "piloto_nao_configurado" | "sem_permissao" | "erro_consulta"; detalhe: string }
> {
  const allowedOrgs = escopoOverride?.allowedOrgIds ?? lerAllowlistOrgsPiloto();
  const allowedCustomers = escopoOverride?.allowedCustomerIds ?? lerAllowlistClientesPiloto();

  if (allowedOrgs.size > 0 && !allowedOrgs.has(orgId.trim().toLowerCase())) {
    return {
      ok: false,
      falha: "sem_permissao",
      detalhe: "Esta organização está bloqueada pelo teto GOOGLE_ADS_PILOT_ALLOWED_ORG_IDS no servidor.",
    };
  }

  const { data, error } = await admin
    .from("google_ads_reporting_accounts")
    .select("customer_id, label, login_customer_id, source_mcc_customer_id, agent_access_enabled, agent_admitted_at")
    .eq("organization_id", orgId)
    .eq("agent_access_enabled", true)
    .not("refresh_token_encrypted", "is", null)
    .order("label")
    .order("customer_id");

  if (error) {
    return {
      ok: false,
      falha: "erro_consulta",
      detalhe: "Não foi possível carregar as contas Google Ads admitidas nesta organização.",
    };
  }

  const liveGlobal = execucaoRealPilotoHabilitada(escopoOverride?.liveExecutionEnabled);
  const liveCustomers = escopoOverride?.liveExecutionCustomerIds ?? lerAllowlistExecucaoRealPiloto();

  const linhas = (data ?? []) as Array<{
    customer_id: string;
    label: string;
    login_customer_id: string | null;
    source_mcc_customer_id?: string | null;
    agent_access_enabled: boolean;
    agent_admitted_at: string | null;
  }>;

  // Defesa em profundidade: contas originadas de uma MCC só continuam visíveis enquanto
  // aquela MCC seguir conectada nesta organização (conexões individuais têm source_mcc_customer_id nulo).
  const precisaChecarMcc = linhas.some((row) => Boolean(row.source_mcc_customer_id));
  const mccsAtivas = new Set<string>();
  if (precisaChecarMcc) {
    const { data: mccRows, error: mccErr } = await admin
      .from("google_ads_mcc_connections")
      .select("mcc_customer_id")
      .eq("organization_id", orgId);
    if (mccErr) {
      return {
        ok: false,
        falha: "erro_consulta",
        detalhe: "Não foi possível validar o status das MCCs conectadas nesta organização.",
      };
    }
    for (const m of (mccRows ?? []) as Array<{ mcc_customer_id: string }>) {
      mccsAtivas.add(normalizarCustomerId(m.mcc_customer_id));
    }
  }

  const contas: ContaAutorizadaPiloto[] = linhas
    .filter((row) => {
      const cid = normalizarCustomerId(row.customer_id);
      if (!/^\d{10}$/.test(cid)) return false;
      if (allowedCustomers.size > 0 && !allowedCustomers.has(cid)) return false;
      if (row.source_mcc_customer_id && !mccsAtivas.has(normalizarCustomerId(row.source_mcc_customer_id))) {
        return false;
      }
      return true;
    })
    .map((row) => {
      const cid = normalizarCustomerId(row.customer_id);
      return {
        customerId: cid,
        label: row.label,
        loginCustomerId: row.login_customer_id,
        propria: true,
        permitida_no_piloto: true,
        agent_access_enabled: Boolean(row.agent_access_enabled),
        agent_admitted_at: row.agent_admitted_at ? String(row.agent_admitted_at) : null,
        live_execution_enabled: liveGlobal && (liveCustomers.size === 0 || liveCustomers.has(cid)),
      };
    });

  return {
    ok: true,
    contas,
    allowlist_ativa: true,
  };
}

export async function resolverConexaoAutorizadaPiloto(
  admin: SupabaseClient,
  orgId: string,
  customerIdInput: string,
  escopoOverride?: ConfigEscopoPiloto,
): Promise<RespostaDaApiGoogle<ConexaoGoogleParaApi>> {
  const allowedOrgs = escopoOverride?.allowedOrgIds ?? lerAllowlistOrgsPiloto();
  const allowedCustomers = escopoOverride?.allowedCustomerIds ?? lerAllowlistClientesPiloto();

  const customerId = normalizarCustomerId(customerIdInput);
  if (!/^\d{10}$/.test(customerId)) {
    return {
      ok: false,
      falha: "recusado",
      detalhe: "Customer ID inválido. Informe 10 dígitos (ex.: 3842554719 ou 384-255-4719).",
    };
  }

  if (allowedOrgs.size > 0 && !allowedOrgs.has(orgId.trim().toLowerCase())) {
    return {
      ok: false,
      falha: "sem_permissao",
      detalhe: "Esta organização está bloqueada pelo teto GOOGLE_ADS_PILOT_ALLOWED_ORG_IDS no servidor.",
    };
  }

  if (allowedCustomers.size > 0 && !allowedCustomers.has(customerId)) {
    return {
      ok: false,
      falha: "sem_permissao",
      detalhe: `A conta ${customerId} está bloqueada pelo teto GOOGLE_ADS_PILOT_ALLOWED_CUSTOMERS neste servidor.`,
    };
  }

  const { data, error } = await admin
    .from("google_ads_reporting_accounts")
    .select("customer_id, login_customer_id, source_mcc_customer_id, label, agent_access_enabled, refresh_token_encrypted")
    .eq("organization_id", orgId)
    .eq("customer_id", customerId)
    .maybeSingle();

  if (error) {
    return { ok: false, falha: "transitorio", detalhe: "Falha ao verificar a admissão desta conta Google Ads." };
  }

  if (!data) {
    return {
      ok: false,
      falha: "sem_permissao",
      detalhe: `A conta ${customerId} não está conectada e admitida nesta organização. Contas visíveis apenas na MCC não entram automaticamente; conecte e admita a conta em /app/ads/google.`,
    };
  }

  if (data.agent_access_enabled !== true) {
    return {
      ok: false,
      falha: "sem_permissao",
      detalhe: `A conta ${customerId} está conectada para relatórios, mas ainda não foi admitida para o agente nesta organização. Confirme a admissão em /app/ads/google?aba=planos.`,
    };
  }

  // Defesa em profundidade: se a conta veio de uma MCC, bloqueia imediatamente caso a MCC tenha sido desconectada.
  const sourceMcc = data.source_mcc_customer_id ? normalizarCustomerId(String(data.source_mcc_customer_id)) : "";
  if (sourceMcc) {
    const { data: mccAtiva, error: mccErr } = await admin
      .from("google_ads_mcc_connections")
      .select("mcc_customer_id")
      .eq("organization_id", orgId)
      .eq("mcc_customer_id", sourceMcc)
      .maybeSingle();
    if (mccErr || !mccAtiva) {
      return {
        ok: false,
        falha: "sem_permissao",
        detalhe: `A MCC ${sourceMcc} que autorizou esta conta foi desconectada nesta organização. Reconecte a MCC ou faça uma conexão individual em /app/ads/google.`,
      };
    }
  }

  if (!data.refresh_token_encrypted) {
    return {
      ok: false,
      falha: "reconectar",
      detalhe: `A conta ${customerId} perdeu a credencial OAuth. Reconecte a conta em /app/ads/google?aba=midia.`,
    };
  }

  const refreshToken = await decryptWebhookSecret(admin, data.refresh_token_encrypted);
  if (!refreshToken) {
    return {
      ok: false,
      falha: "cifra_indisponivel",
      detalhe: "Não foi possível abrir a credencial desta conta.",
    };
  }

  return {
    ok: true,
    dados: {
      customerId: data.customer_id,
      loginCustomerId: data.login_customer_id,
      refreshToken,
    },
  };
}

async function resolverAppEToken(
  conexao: ConexaoGoogleParaApi,
  deps?: DepsTransporteGoogleAds,
): Promise<
  | { ok: true; accessToken: string; developerToken: string }
  | { ok: false; falha: FalhaDaApiGoogle; detalhe: string }
> {
  const app = deps?.appConfig !== undefined ? deps.appConfig : configuracaoDoGoogleAds("google_ads");
  if (!app || !app.developerToken) {
    return {
      ok: false,
      falha: "sem_developer_token",
      detalhe:
        "Configure GOOGLE_ADS_OAUTH_CLIENT_ID, GOOGLE_ADS_OAUTH_CLIENT_SECRET e GOOGLE_ADS_DEVELOPER_TOKEN no servidor.",
    };
  }

  if (deps?.accessToken) {
    return { ok: true, accessToken: deps.accessToken, developerToken: app.developerToken };
  }

  const token = await renovarToken(app, conexao.refreshToken, { agora: new Date() });
  if (!token.ok) {
    return {
      ok: false,
      falha: token.motivo === "resposta_invalida" ? "transitorio" : "reconectar",
      detalhe: "Não foi possível renovar a autorização OAuth do Google Ads. Verifique ou reconecte a conta.",
    };
  }
  return { ok: true, accessToken: token.token.access_token, developerToken: app.developerToken };
}

export async function chamarEndpointGoogleAds<T = unknown>(
  conexao: ConexaoGoogleParaApi,
  caminho: string,
  corpo: unknown,
  deps?: DepsTransporteGoogleAds,
): Promise<RespostaDaApiGoogle<T>> {
  const auth = await resolverAppEToken(conexao, deps);
  if (!auth.ok) return auth;

  const fetchFn = deps?.fetchImpl ?? fetch;
  const headers: Record<string, string> = {
    "content-type": "application/json",
    authorization: `Bearer ${auth.accessToken}`,
    "developer-token": auth.developerToken,
  };
  if (conexao.loginCustomerId) {
    headers["login-customer-id"] = normalizarCustomerId(conexao.loginCustomerId);
  }

  const customerId = normalizarCustomerId(conexao.customerId);
  const url = `${GOOGLE_ADS_HOST}/${VERSAO_DA_API_DO_GOOGLE_ADS}/customers/${customerId}/${caminho}`;

  let resposta: Response;
  try {
    resposta = await fetchFn(url, {
      method: "POST",
      headers,
      body: JSON.stringify(corpo),
      signal: AbortSignal.timeout(PRAZO_MS),
      cache: "no-store",
    });
  } catch {
    return {
      ok: false,
      falha: "transitorio",
      detalhe: "Sem resposta da Google Ads API dentro do tempo limite.",
    };
  }

  const json = await resposta.json().catch(() => null);
  if (!resposta.ok) {
    const recusa = classificarRecusa(resposta.status, json);
    logger.warn("[google-ads.piloto] chamada recusada", {
      caminho: caminho.split(":")[0],
      status: resposta.status,
      falha: recusa.falha,
    });
    return { ok: false, ...recusa };
  }

  return { ok: true, dados: json as T };
}

export async function executarGaqlStream<T = Record<string, unknown>>(
  conexao: ConexaoGoogleParaApi,
  query: string,
  deps?: DepsTransporteGoogleAds,
): Promise<RespostaDaApiGoogle<T[]>> {
  const resp = await chamarEndpointGoogleAds<unknown>(
    conexao,
    "googleAds:searchStream",
    { query },
    deps,
  );
  if (!resp.ok) return resp;

  const dados = resp.dados;
  if (Array.isArray(dados)) {
    const linhas: T[] = [];
    for (const chunk of dados) {
      if (chunk && typeof chunk === "object" && Array.isArray((chunk as { results?: unknown[] }).results)) {
        linhas.push(...((chunk as { results: T[] }).results));
      }
    }
    return { ok: true, dados: linhas };
  }
  if (dados && typeof dados === "object" && Array.isArray((dados as { results?: unknown[] }).results)) {
    return { ok: true, dados: (dados as { results: T[] }).results };
  }
  return { ok: true, dados: [] };
}

export async function executarMutateGoogleAds<T = Record<string, unknown>>(
  conexao: ConexaoGoogleParaApi,
  endpointSuffix:
    | "googleAds:mutate"
    | "campaignBudgets:mutate"
    | "campaigns:mutate"
    | "campaignCriteria:mutate"
    | "adGroups:mutate"
    | "adGroupCriteria:mutate"
    | "adGroupAds:mutate",
  corpo: Record<string, unknown>,
  deps?: DepsTransporteGoogleAds,
): Promise<RespostaDaApiGoogle<T>> {
  return chamarEndpointGoogleAds<T>(conexao, endpointSuffix, corpo, deps);
}
