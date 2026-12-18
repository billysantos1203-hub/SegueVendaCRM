/**
 * Conexão OAuth de contas gerente (MCC) do Google Ads, listagem de clientes
 * vinculados e admissão em lote por organização.
 *
 * Isolamento e segurança:
 * - A tabela `google_ads_mcc_connections` guarda apenas a credencial OAuth da MCC
 *   por organização. Contas vinculadas à MCC NÃO entram automaticamente no Jalin/MCP.
 * - Na admissão em lote, o servidor consulta a MCC ao vivo com a autorização da
 *   própria organização, confirma que TODAS as contas selecionadas pertencem à MCC
 *   (fail-closed: se qualquer ID não pertencer, recusa tudo sem gravar) e insere/atualiza
 *   somente as contas selecionadas em `google_ads_reporting_accounts` com
 *   `agent_access_enabled = true`.
 * - Refresh tokens nunca saem do servidor.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import { z } from "zod";

import { audit } from "@/lib/audit";
import { decryptWebhookSecret } from "@/lib/webhooks/secrets";

import {
  executarGaqlStream,
  normalizarCustomerId,
  type DepsTransporteGoogleAds,
} from "./piloto-escopo";

export interface MccConectadaMeta {
  mccCustomerId: string;
  label: string;
  createdAt: string;
  updatedAt: string;
}

export interface ClienteVinculadoMcc {
  customerId: string;
  descriptiveName: string;
  status: string;
  currencyCode: string | null;
  timeZone: string | null;
  level: number;
  testAccount: boolean;
}

export interface ClienteVinculadoMccComStatus extends ClienteVinculadoMcc {
  jaConectada: boolean;
  jaAdmitida: boolean;
}

const linhaClienteMcc = z.object({
  customerClient: z.object({
    id: z.union([z.string(), z.number()]).transform((v) => normalizarCustomerId(String(v))),
    descriptiveName: z.string().optional(),
    manager: z.boolean().optional(),
    status: z.string().optional(),
    currencyCode: z.string().optional(),
    timeZone: z.string().optional(),
    level: z.union([z.string(), z.number()]).optional(),
    testAccount: z.boolean().optional(),
  }),
});

export async function listarClientesDaMcc(
  conexaoMcc: { mccCustomerId: string; refreshToken: string },
  deps?: DepsTransporteGoogleAds,
): Promise<
  | { ok: true; clientes: ClienteVinculadoMcc[] }
  | { ok: false; erro: string; detalhe: string; status_http: number }
> {
  const mccId = normalizarCustomerId(conexaoMcc.mccCustomerId);
  if (!/^\d{10}$/.test(mccId)) {
    return {
      ok: false,
      erro: "validation_failed",
      detalhe: "ID da MCC inválido. Informe 10 dígitos.",
      status_http: 422,
    };
  }

  const query = `
    SELECT
      customer_client.id,
      customer_client.descriptive_name,
      customer_client.manager,
      customer_client.status,
      customer_client.currency_code,
      customer_client.time_zone,
      customer_client.level,
      customer_client.test_account
    FROM customer_client
    WHERE customer_client.manager = FALSE
      AND customer_client.hidden = FALSE
      AND customer_client.status != 'CANCELED'
      AND customer_client.level >= 1
    ORDER BY customer_client.descriptive_name
  `.trim();

  const resp = await executarGaqlStream<Record<string, unknown>>(
    {
      customerId: mccId,
      loginCustomerId: mccId,
      refreshToken: conexaoMcc.refreshToken,
    },
    query,
    deps,
  );
  if (!resp.ok) {
    return {
      ok: false,
      erro: resp.falha,
      detalhe: resp.detalhe,
      status_http: resp.falha === "sem_permissao" || resp.falha === "reconectar" ? 403 : 422,
    };
  }

  const porId = new Map<string, ClienteVinculadoMcc>();
  for (const row of resp.dados) {
    const parsed = linhaClienteMcc.safeParse(row);
    if (!parsed.success) continue;
    const c = parsed.data.customerClient;
    if (c.manager === true) continue;
    if (!/^\d{10}$/.test(c.id) || c.id === mccId) continue;
    if (porId.has(c.id)) continue;
    const nivel = Number(c.level ?? 1);
    porId.set(c.id, {
      customerId: c.id,
      descriptiveName: (c.descriptiveName ?? "").trim() || c.id,
      status: (c.status ?? "UNKNOWN").trim() || "UNKNOWN",
      currencyCode: c.currencyCode?.trim() || null,
      timeZone: c.timeZone?.trim() || null,
      level: Number.isFinite(nivel) ? nivel : 1,
      testAccount: Boolean(c.testAccount),
    });
  }

  const clientes = Array.from(porId.values()).sort((a, b) =>
    a.descriptiveName.localeCompare(b.descriptiveName, "pt-BR"),
  );
  return { ok: true, clientes };
}

export async function listarMccsConectadasDaOrganizacao(
  admin: SupabaseClient,
  orgId: string,
): Promise<{ ok: true; mccs: MccConectadaMeta[] } | { ok: false; detalhe: string }> {
  const { data, error } = await admin
    .from("google_ads_mcc_connections")
    .select("mcc_customer_id, label, created_at, updated_at")
    .eq("organization_id", orgId)
    .order("label")
    .order("mcc_customer_id");

  if (error) {
    return { ok: false, detalhe: "Não foi possível carregar as MCCs conectadas desta organização." };
  }

  const mccs: MccConectadaMeta[] = ((data ?? []) as Array<Record<string, unknown>>).map((row) => ({
    mccCustomerId: String(row.mcc_customer_id),
    label: String(row.label),
    createdAt: String(row.created_at),
    updatedAt: String(row.updated_at),
  }));

  return { ok: true, mccs };
}

export async function consultarClientesDaMccDaOrganizacao(
  admin: SupabaseClient,
  orgId: string,
  mccCustomerIdInput: string,
  deps?: DepsTransporteGoogleAds,
): Promise<
  | {
      ok: true;
      mccCustomerId: string;
      label: string;
      clientes: ClienteVinculadoMccComStatus[];
    }
  | { ok: false; erro: string; detalhe: string; status_http: number }
> {
  const mccId = normalizarCustomerId(mccCustomerIdInput);
  if (!/^\d{10}$/.test(mccId)) {
    return {
      ok: false,
      erro: "validation_failed",
      detalhe: "ID da MCC inválido. Informe 10 dígitos (ex.: 101-771-2100).",
      status_http: 422,
    };
  }

  const { data: mccRow, error: mccErr } = await admin
    .from("google_ads_mcc_connections")
    .select("mcc_customer_id, label, refresh_token_encrypted")
    .eq("organization_id", orgId)
    .eq("mcc_customer_id", mccId)
    .maybeSingle();

  if (mccErr) {
    return { ok: false, erro: "transitorio", detalhe: "Falha ao ler a conexão da MCC.", status_http: 500 };
  }
  if (!mccRow) {
    return {
      ok: false,
      erro: "sem_conexao",
      detalhe: `A MCC ${mccId} não está conectada nesta organização.`,
      status_http: 404,
    };
  }

  const refreshToken = await decryptWebhookSecret(admin, mccRow.refresh_token_encrypted);
  if (!refreshToken) {
    return {
      ok: false,
      erro: "cifra_indisponivel",
      detalhe: "Não foi possível abrir a credencial desta MCC.",
      status_http: 500,
    };
  }

  const listaRes = await listarClientesDaMcc({ mccCustomerId: mccId, refreshToken }, deps);
  if (!listaRes.ok) return listaRes;

  const { data: existentesData, error: existErr } = await admin
    .from("google_ads_reporting_accounts")
    .select("customer_id, agent_access_enabled")
    .eq("organization_id", orgId);

  if (existErr) {
    return {
      ok: false,
      erro: "transitorio",
      detalhe: "Não foi possível cruzar com as contas já conectadas nesta organização.",
      status_http: 500,
    };
  }

  const existentes = new Map<string, boolean>();
  for (const row of (existentesData ?? []) as Array<{ customer_id: string; agent_access_enabled?: boolean }>) {
    existentes.set(normalizarCustomerId(row.customer_id), Boolean(row.agent_access_enabled));
  }

  const clientes: ClienteVinculadoMccComStatus[] = listaRes.clientes.map((c) => {
    const jaConectada = existentes.has(c.customerId);
    const jaAdmitida = existentes.get(c.customerId) === true;
    return { ...c, jaConectada, jaAdmitida };
  });

  return {
    ok: true,
    mccCustomerId: mccId,
    label: String(mccRow.label),
    clientes,
  };
}

export interface DepsAdmitirMccLote {
  admin: SupabaseClient;
  organizationId: string;
  actorUserId: string;
  transporte?: DepsTransporteGoogleAds;
  agora?: Date;
}

export interface EntradaAdmitirMccLote {
  mccCustomerId: string;
  contas: Array<{ customerId: string; label?: string }>;
}

function sanitizarLabel(valor: string | undefined, fallback: string): string {
  const texto = (valor ?? "").trim() || fallback.trim();
  return texto.slice(0, 80) || fallback.slice(0, 80);
}

export async function admitirContasSelecionadasDaMcc(
  deps: DepsAdmitirMccLote,
  input: EntradaAdmitirMccLote,
): Promise<
  | {
      ok: true;
      mccCustomerId: string;
      admitidas: Array<{ customerId: string; label: string; loginCustomerId: string; agentAdmittedAt: string }>;
    }
  | { ok: false; erro: string; detalhe: string; status_http: number; contas_recusadas?: string[] }
> {
  const mccId = normalizarCustomerId(input.mccCustomerId);
  if (!/^\d{10}$/.test(mccId)) {
    return {
      ok: false,
      erro: "validation_failed",
      detalhe: "ID da MCC inválido. Informe 10 dígitos.",
      status_http: 422,
    };
  }

  if (!Array.isArray(input.contas) || input.contas.length === 0) {
    return {
      ok: false,
      erro: "validation_failed",
      detalhe: "Selecione pelo menos uma conta vinculada à MCC para admitir.",
      status_http: 422,
    };
  }

  if (input.contas.length > 100) {
    return {
      ok: false,
      erro: "validation_failed",
      detalhe: "Limite máximo de 100 contas por importação em lote.",
      status_http: 422,
    };
  }

  const selecionadas = new Map<string, string | undefined>();
  for (const item of input.contas) {
    const cid = normalizarCustomerId(item.customerId);
    if (!/^\d{10}$/.test(cid)) {
      return {
        ok: false,
        erro: "validation_failed",
        detalhe: `Customer ID inválido na seleção: ${item.customerId}.`,
        status_http: 422,
      };
    }
    if (!selecionadas.has(cid)) {
      selecionadas.set(cid, item.label);
    }
  }

  const { data: mccRow, error: mccErr } = await deps.admin
    .from("google_ads_mcc_connections")
    .select("mcc_customer_id, label, refresh_token_encrypted")
    .eq("organization_id", deps.organizationId)
    .eq("mcc_customer_id", mccId)
    .maybeSingle();

  if (mccErr) {
    return { ok: false, erro: "transitorio", detalhe: "Falha ao ler a conexão da MCC.", status_http: 500 };
  }
  if (!mccRow) {
    return {
      ok: false,
      erro: "sem_conexao",
      detalhe: `A MCC ${mccId} não está conectada nesta organização.`,
      status_http: 404,
    };
  }

  const refreshToken = await decryptWebhookSecret(deps.admin, mccRow.refresh_token_encrypted);
  if (!refreshToken) {
    return {
      ok: false,
      erro: "cifra_indisponivel",
      detalhe: "Não foi possível abrir a credencial desta MCC.",
      status_http: 500,
    };
  }

  // Confere ao vivo contra a MCC da organização antes de admitir qualquer conta (fail-closed).
  const listaRes = await listarClientesDaMcc(
    { mccCustomerId: mccId, refreshToken },
    deps.transporte,
  );
  if (!listaRes.ok) return listaRes;

  const clientesDaMcc = new Map(listaRes.clientes.map((c) => [c.customerId, c]));
  const recusadas: string[] = [];
  for (const cid of selecionadas.keys()) {
    if (!clientesDaMcc.has(cid)) recusadas.push(cid);
  }
  if (recusadas.length > 0) {
    return {
      ok: false,
      erro: "conta_fora_da_mcc",
      detalhe: `As seguintes contas não pertencem à MCC ${mccId} (ou são contas gerente/canceladas): ${recusadas.join(", ")}. Nenhuma conta foi admitida.`,
      status_http: 403,
      contas_recusadas: recusadas,
    };
  }

  const agoraIso = (deps.agora ?? new Date()).toISOString();
  const rowsToUpsert = Array.from(selecionadas.entries()).map(([cid, customLabel]) => {
    const cli = clientesDaMcc.get(cid)!;
    return {
      organization_id: deps.organizationId,
      customer_id: cid,
      login_customer_id: mccId,
      label: sanitizarLabel(customLabel, cli.descriptiveName || cid),
      refresh_token_encrypted: mccRow.refresh_token_encrypted,
      source_mcc_customer_id: mccId,
      agent_access_enabled: true,
      agent_admitted_by_user_id: deps.actorUserId,
      agent_admitted_at: agoraIso,
    };
  });

  const { error: upsertErr } = await deps.admin
    .from("google_ads_reporting_accounts")
    .upsert(rowsToUpsert, { onConflict: "organization_id,customer_id" });

  if (upsertErr) {
    return {
      ok: false,
      erro: "erro_ao_gravar",
      detalhe: "Não foi possível gravar as contas selecionadas nesta organização.",
      status_http: 500,
    };
  }

  await audit({
    action: "google_ads.mcc_accounts_admitted",
    actorUserId: deps.actorUserId,
    organizationId: deps.organizationId,
    resourceType: "google_ads_mcc_connections",
    resourceId: null,
    metadata: {
      mcc_customer_id: mccId,
      admitted_count: rowsToUpsert.length,
      admitted_customer_ids: rowsToUpsert.map((r) => r.customer_id),
    },
  });

  return {
    ok: true,
    mccCustomerId: mccId,
    admitidas: rowsToUpsert.map((r) => ({
      customerId: r.customer_id,
      label: r.label,
      loginCustomerId: mccId,
      agentAdmittedAt: agoraIso,
    })),
  };
}

/**
 * Desconecta uma MCC da organização e revoga imediatamente o acesso e a credencial
 * copiada de TODAS as contas admitidas por aquela MCC (`source_mcc_customer_id = mccId`).
 * Conexões individuais (`source_mcc_customer_id IS NULL`) permanecem intactas.
 */
export async function desconectarMccDaOrganizacao(
  deps: { admin: SupabaseClient; organizationId: string; actorUserId: string },
  mccCustomerIdInput: string,
): Promise<
  | { ok: true; mccCustomerId: string; revokedCustomerIds: string[] }
  | { ok: false; erro: string; detalhe: string; status_http: number }
> {
  const mccId = normalizarCustomerId(mccCustomerIdInput);
  if (!/^\d{10}$/.test(mccId)) {
    return {
      ok: false,
      erro: "validation_failed",
      detalhe: "ID da MCC inválido.",
      status_http: 422,
    };
  }

  const { data: removedMcc, error: delMccErr } = await deps.admin
    .from("google_ads_mcc_connections")
    .delete()
    .eq("organization_id", deps.organizationId)
    .eq("mcc_customer_id", mccId)
    .select("mcc_customer_id")
    .maybeSingle();

  if (delMccErr) {
    return {
      ok: false,
      erro: "transitorio",
      detalhe: "Falha ao desconectar a MCC desta organização.",
      status_http: 500,
    };
  }
  if (!removedMcc) {
    return {
      ok: false,
      erro: "sem_conexao",
      detalhe: "Conexão MCC não encontrada nesta organização.",
      status_http: 404,
    };
  }

  const { data: removedAccounts, error: delAccErr } = await deps.admin
    .from("google_ads_reporting_accounts")
    .delete()
    .eq("organization_id", deps.organizationId)
    .eq("source_mcc_customer_id", mccId)
    .select("customer_id");

  if (delAccErr) {
    return {
      ok: false,
      erro: "transitorio",
      detalhe: "MCC desconectada, mas houve erro ao revogar as contas vinculadas. Verifique as contas admitidas.",
      status_http: 500,
    };
  }

  const revokedCustomerIds = ((removedAccounts ?? []) as Array<{ customer_id: string }>).map((r) =>
    normalizarCustomerId(r.customer_id),
  );

  await audit({
    action: "google_ads.mcc_disconnected",
    actorUserId: deps.actorUserId,
    organizationId: deps.organizationId,
    resourceType: "google_ads_mcc_connections",
    resourceId: null,
    metadata: {
      platform: "google_ads",
      mcc_customer_id: mccId,
      revoked_count: revokedCustomerIds.length,
      revoked_customer_ids: revokedCustomerIds,
    },
  });

  return {
    ok: true,
    mccCustomerId: mccId,
    revokedCustomerIds,
  };
}
