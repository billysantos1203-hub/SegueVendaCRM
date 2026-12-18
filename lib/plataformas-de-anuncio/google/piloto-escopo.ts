/**
 * Escopo autorizado (fail-closed) e transporte autenticado do piloto Google Ads (carteira BGS).
 *
 * Isolamento estrito (FAIL-CLOSED):
 * - Requer `GOOGLE_ADS_PILOT_ALLOWED_ORG_IDS` e `GOOGLE_ADS_PILOT_ALLOWED_CUSTOMERS`
 *   explicitamente configurados no servidor. Se ausentes ou vazios, TODA leitura e
 *   escrita do piloto é recusada (nunca libera por omissão).
 * - Exige também o vínculo da conta na tabela `google_ads_reporting_accounts` da
 *   organização resolvida pelo servidor (cookie ou Bearer token).
 * - Execução real na Google Ads API fica bloqueada enquanto
 *   `GOOGLE_ADS_PILOT_LIVE_EXECUTION_ENABLED` não for `"true"` (além de exigir
 *   aprovação humana verificável).
 * - Credenciais OAuth e refresh tokens nunca saem do servidor.
 */
import type { SupabaseClient } from "@supabase/supabase-js";

import { logger } from "@/lib/logger";

import {
  classificarRecusa,
  type ConexaoGoogleParaApi,
  type FalhaDaApiGoogle,
  type RespostaDaApiGoogle,
} from "./api-google-ads";
import { configuracaoDoGoogleAds, type AppDoGoogleAdsConfigurado } from "./config";
import { lerContaDeRelatorio, listarContasDeRelatorio, type ContaDeRelatorio } from "./contas-de-relatorio";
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
 * Allowlist fail-closed de contas liberadas para escrita real na Google Ads API.
 * Ausente/vazia => Set vazio (todas as contas ficam somente leitura + dry-run).
 */
export function lerAllowlistExecucaoRealPiloto(
  valorBruto = process.env.GOOGLE_ADS_PILOT_LIVE_EXECUTION_CUSTOMERS,
): Set<string> {
  return lerAllowlistClientesPiloto(valorBruto);
}

/**
 * Verifica se a conta específica pode executar mutações reais (não-dry-run).
 * Exige simultaneamente flag global `"true"` E o Customer ID presente em
 * `GOOGLE_ADS_PILOT_LIVE_EXECUTION_CUSTOMERS` (fail-closed por conta).
 */
export function execucaoRealPilotoHabilitadaParaConta(
  customerId: string,
  flagBruta = process.env.GOOGLE_ADS_PILOT_LIVE_EXECUTION_ENABLED,
  allowlistBruta = process.env.GOOGLE_ADS_PILOT_LIVE_EXECUTION_CUSTOMERS,
): boolean {
  if (!execucaoRealPilotoHabilitada(flagBruta)) return false;
  const cid = normalizarCustomerId(customerId);
  if (!/^\d{10}$/.test(cid)) return false;
  return lerAllowlistExecucaoRealPiloto(allowlistBruta).has(cid);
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

  if (allowedOrgs.size === 0 || allowedCustomers.size === 0) {
    return {
      ok: false,
      falha: "piloto_nao_configurado",
      detalhe:
        "Piloto Google Ads bloqueado (fail-closed): configure GOOGLE_ADS_PILOT_ALLOWED_ORG_IDS e GOOGLE_ADS_PILOT_ALLOWED_CUSTOMERS no servidor.",
    };
  }

  if (!allowedOrgs.has(orgId.trim().toLowerCase())) {
    return {
      ok: false,
      falha: "sem_permissao",
      detalhe: "Esta organização não está autorizada no piloto Google Ads.",
    };
  }

  const res = await listarContasDeRelatorio(admin, orgId);
  if (!res.ok) {
    return { ok: false, falha: "erro_consulta", detalhe: res.detalhe };
  }

  const liveGlobal = execucaoRealPilotoHabilitada(escopoOverride?.liveExecutionEnabled);
  const liveCustomers = escopoOverride?.liveExecutionCustomerIds ?? lerAllowlistExecucaoRealPiloto();

  const contas = res.contas
    .filter((c) => allowedCustomers.has(normalizarCustomerId(c.customerId)))
    .map((c) => ({
      ...c,
      permitida_no_piloto: true,
      live_execution_enabled: liveGlobal && liveCustomers.has(normalizarCustomerId(c.customerId)),
    }));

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

  if (allowedOrgs.size === 0 || allowedCustomers.size === 0) {
    return {
      ok: false,
      falha: "sem_permissao",
      detalhe:
        "Piloto Google Ads bloqueado (fail-closed): configure GOOGLE_ADS_PILOT_ALLOWED_ORG_IDS e GOOGLE_ADS_PILOT_ALLOWED_CUSTOMERS no servidor.",
    };
  }

  if (!allowedOrgs.has(orgId.trim().toLowerCase())) {
    return {
      ok: false,
      falha: "sem_permissao",
      detalhe: "Esta organização não está autorizada no piloto Google Ads.",
    };
  }

  const customerId = normalizarCustomerId(customerIdInput);
  if (!/^\d{10}$/.test(customerId)) {
    return {
      ok: false,
      falha: "recusado",
      detalhe: "Customer ID inválido. Informe 10 dígitos (ex.: 3842554719 ou 384-255-4719).",
    };
  }

  if (!allowedCustomers.has(customerId)) {
    return {
      ok: false,
      falha: "sem_permissao",
      detalhe: `A conta ${customerId} está fora do escopo autorizado para o piloto Google Ads neste servidor.`,
    };
  }

  const conexao = await lerContaDeRelatorio(admin, orgId, customerId);
  if (!conexao.ok) {
    return {
      ...conexao,
      detalhe:
        conexao.falha === "sem_conexao"
          ? `A conta ${customerId} não está cadastrada em google_ads_reporting_accounts nesta organização.`
          : conexao.detalhe,
    };
  }

  return conexao;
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
