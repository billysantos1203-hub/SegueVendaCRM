"use server";

import { z } from "zod";
import { revalidatePath } from "next/cache";
import { audit } from "@/lib/audit";
import { supportWriteError } from "@/lib/impersonate/support";
import { requireRole } from "@/lib/auth/require-role";
import { podeAdministrarEmpresa } from "@/lib/auth/pode-administrar-empresa";
import { lerCampanhas, lerConexaoGoogleParaApi } from "@/lib/plataformas-de-anuncio/google/api-google-ads";
import { googleAdsEstaConfigurado } from "@/lib/plataformas-de-anuncio/google/config";
import { lerContaDeRelatorio, listarContasDeRelatorio } from "@/lib/plataformas-de-anuncio/google/contas-de-relatorio";
import {
  admitirContasSelecionadasDaMcc,
  consultarClientesDaMccDaOrganizacao,
  listarMccsConectadasDaOrganizacao,
} from "@/lib/plataformas-de-anuncio/google/mcc-google-ads";
import { execucaoRealPilotoHabilitadaParaConta } from "@/lib/plataformas-de-anuncio/google/piloto-escopo";
import { createAdminClient } from "@/lib/supabase/admin";
import type { ClienteMccSelecaoResumo, MccConectadaResumo } from "./_components/ConexoesMccGoogleAds";
import type { ContaAdmissaoGoogleResumo } from "./_components/ContasAdmitidasGoogleAds";
import type { ResumoMidiaGoogle } from "./_components/MidiaGoogleAds";
import type { ItemPreviaPlanoResumo, PlanoPilotoGoogleResumo } from "./_components/PlanosPilotoGoogleAds";

const customerIdValido = z.string().regex(/^\d{10}$/);

export async function listarContasMidiaGoogle() {
  const acesso = await requireRole("manager", { allowPlatformAdmin: true });
  if (!acesso.ok) return { ok: false as const, detalhe: "Entre com uma conta com permissão para ver os anúncios da organização." };
  return listarContasDeRelatorio(createAdminClient(), acesso.org.orgId);
}

export async function removerContaMidiaGoogle(customerId: string) {
  const acesso = await requireRole("admin", { allowPlatformAdmin: true });
  if (!acesso.ok || !podeAdministrarEmpresa(acesso.user, acesso.org)) {
    return { ok: false as const, detalhe: "Apenas administradores podem remover uma conta de relatório." };
  }
  const restricao = supportWriteError(acesso.user.support);
  if (restricao) return { ok: false as const, detalhe: restricao };
  if (!customerIdValido.safeParse(customerId).success) return { ok: false as const, detalhe: "Conta de anúncios inválida." };
  // O mesmo anunciante pode estar nas conversões. Só a autorização dedicada ao painel é retirada.
  const { data, error } = await createAdminClient().from("google_ads_reporting_accounts").delete()
    .eq("organization_id", acesso.org.orgId).eq("customer_id", customerId).select("customer_id").maybeSingle();
  if (error || !data) return { ok: false as const, detalhe: "Não foi possível remover a conta de relatório." };
  await audit({
    action: "ad_platform_connection.updated", actorUserId: acesso.user.id, organizationId: acesso.org.orgId,
    resourceType: "google_ads_reporting_accounts", resourceId: null,
    metadata: { platform: "google_ads", operacao: "remover_conta_de_relatorio", customer_id: customerId },
  });
  revalidatePath("/app/ads/google");
  return { ok: true as const };
}

export async function carregarMidiaGoogle(periodo: { de: string; ate: string }, customerId?: string): Promise<ResumoMidiaGoogle> {
  const acesso = await requireRole("manager", { allowPlatformAdmin: true });
  if (!acesso.ok) return { ok: false, detalhe: "Entre com uma conta com permissão para ver os anúncios da organização." };
  const janela = z.object({ de: z.iso.date(), ate: z.iso.date() }).safeParse(periodo);
  if (!janela.success || janela.data.de > janela.data.ate ||
    Date.parse(janela.data.ate) - Date.parse(janela.data.de) >= 90 * 86_400_000) {
    return { ok: false, detalhe: "Selecione um período de até 90 dias." };
  }
  const podeConfigurar = podeAdministrarEmpresa(acesso.user, acesso.org);
  if (customerId !== undefined && !customerIdValido.safeParse(customerId).success) {
    return { ok: false, detalhe: "Conta de anúncios inválida." };
  }
  const admin = createAdminClient();
  const conexao = customerId === undefined
    ? await lerConexaoGoogleParaApi(admin, acesso.org.orgId)
    : await lerContaDeRelatorio(admin, acesso.org.orgId, customerId);
  if (!conexao.ok) return { ok: false, detalhe: conexao.detalhe, abrirConfiguracoes: conexao.falha === "sem_conexao" ? podeConfigurar : undefined };
  // A conexão para enviar conversões pelo Data Manager pode funcionar sem as credenciais de relatórios.
  if (!googleAdsEstaConfigurado("relatorio")) return {
    ok: false,
    detalhe: "Peça ao administrador que configure as credenciais OAuth do Google Ads para consultar campanhas.",
  };
  const resposta = await lerCampanhas(conexao.dados, janela.data);
  if (!resposta.ok) return { ok: false, detalhe: resposta.detalhe, abrirConfiguracoes: resposta.falha === "reconectar" || resposta.falha === "sem_permissao" ? podeConfigurar : undefined };
  return { ok: true, contaId: conexao.dados.customerId, campanhas: resposta.dados };
}

export async function listarMccsGoogleAds(): Promise<
  { ok: true; mccs: MccConectadaResumo[] } | { ok: false; detalhe: string }
> {
  const acesso = await requireRole("manager", { allowPlatformAdmin: true });
  if (!acesso.ok) {
    return {
      ok: false,
      detalhe: "Entre com uma conta com permissão para ver as MCCs Google Ads da organização.",
    };
  }
  return listarMccsConectadasDaOrganizacao(createAdminClient(), acesso.org.orgId);
}

export async function listarClientesMccGoogleAds(
  mccCustomerId: string,
): Promise<
  | { ok: true; mccCustomerId: string; label: string; clientes: ClienteMccSelecaoResumo[] }
  | { ok: false; detalhe: string }
> {
  const acesso = await requireRole("admin", { allowPlatformAdmin: true });
  if (!acesso.ok || !podeAdministrarEmpresa(acesso.user, acesso.org)) {
    return { ok: false, detalhe: "Apenas administradores podem consultar clientes vinculados à MCC." };
  }
  if (!customerIdValido.safeParse(mccCustomerId.replace(/\D/g, "")).success) {
    return { ok: false, detalhe: "ID da MCC inválido." };
  }
  const res = await consultarClientesDaMccDaOrganizacao(
    createAdminClient(),
    acesso.org.orgId,
    mccCustomerId,
  );
  if (!res.ok) return { ok: false, detalhe: res.detalhe };
  return {
    ok: true,
    mccCustomerId: res.mccCustomerId,
    label: res.label,
    clientes: res.clientes,
  };
}

export async function admitirContasMccEmLote(
  mccCustomerId: string,
  contas: Array<{ customerId: string; label?: string }>,
): Promise<
  | {
      ok: true;
      mccCustomerId: string;
      admitidas: Array<{ customerId: string; label: string; loginCustomerId: string; agentAdmittedAt: string }>;
    }
  | { ok: false; detalhe: string }
> {
  const acesso = await requireRole("admin", { allowPlatformAdmin: true });
  if (!acesso.ok || !podeAdministrarEmpresa(acesso.user, acesso.org)) {
    return { ok: false, detalhe: "Apenas administradores podem admitir contas da MCC no Jalin." };
  }
  const restricao = supportWriteError(acesso.user.support);
  if (restricao) return { ok: false, detalhe: restricao };

  const res = await admitirContasSelecionadasDaMcc(
    {
      admin: createAdminClient(),
      organizationId: acesso.org.orgId,
      actorUserId: acesso.user.id,
    },
    { mccCustomerId, contas },
  );
  if (!res.ok) return { ok: false, detalhe: res.detalhe };
  revalidatePath("/app/ads/google");
  return res;
}

export async function removerMccGoogleAds(
  mccCustomerId: string,
): Promise<{ ok: true } | { ok: false; detalhe: string }> {
  const acesso = await requireRole("admin", { allowPlatformAdmin: true });
  if (!acesso.ok || !podeAdministrarEmpresa(acesso.user, acesso.org)) {
    return { ok: false, detalhe: "Apenas administradores podem remover uma conexão MCC." };
  }
  const restricao = supportWriteError(acesso.user.support);
  if (restricao) return { ok: false, detalhe: restricao };
  const mccLimpo = mccCustomerId.replace(/\D/g, "");
  if (!customerIdValido.safeParse(mccLimpo).success) {
    return { ok: false, detalhe: "ID da MCC inválido." };
  }
  const { data, error } = await createAdminClient()
    .from("google_ads_mcc_connections")
    .delete()
    .eq("organization_id", acesso.org.orgId)
    .eq("mcc_customer_id", mccLimpo)
    .select("mcc_customer_id")
    .maybeSingle();
  if (error || !data) {
    return { ok: false, detalhe: "Não foi possível remover a conexão MCC." };
  }
  await audit({
    action: "google_ads.mcc_disconnected",
    actorUserId: acesso.user.id,
    organizationId: acesso.org.orgId,
    resourceType: "google_ads_mcc_connections",
    resourceId: null,
    metadata: { platform: "google_ads", mcc_customer_id: mccLimpo },
  });
  revalidatePath("/app/ads/google");
  return { ok: true };
}

export async function listarContasAdmissaoGoogle(): Promise<
  { ok: true; contas: ContaAdmissaoGoogleResumo[] } | { ok: false; detalhe: string }
> {
  const acesso = await requireRole("manager", { allowPlatformAdmin: true });
  if (!acesso.ok) {
    return {
      ok: false,
      detalhe: "Entre com uma conta com permissão para ver as contas Google Ads da organização.",
    };
  }

  const { data, error } = await createAdminClient()
    .from("google_ads_reporting_accounts")
    .select("customer_id, label, login_customer_id, agent_access_enabled, agent_admitted_at")
    .eq("organization_id", acesso.org.orgId)
    .order("label")
    .order("customer_id");

  if (error) {
    return {
      ok: false,
      detalhe: "Não foi possível carregar as contas Google Ads da organização.",
    };
  }

  const contas: ContaAdmissaoGoogleResumo[] = (data ?? []).map((row) => {
    const cid = String(row.customer_id);
    const admitted = Boolean(row.agent_access_enabled);
    return {
      customerId: cid,
      label: String(row.label),
      loginCustomerId: row.login_customer_id ? String(row.login_customer_id) : null,
      agentAccessEnabled: admitted,
      agentAdmittedAt: row.agent_admitted_at ? String(row.agent_admitted_at) : null,
      liveExecutionEnabled: admitted && execucaoRealPilotoHabilitadaParaConta(cid),
    };
  });

  return { ok: true, contas };
}

export async function atualizarAdmissaoContaGoogleAds(
  customerId: string,
  admitted: boolean,
): Promise<
  | {
      ok: true;
      agentAccessEnabled: boolean;
      agentAdmittedAt: string | null;
      liveExecutionEnabled: boolean;
    }
  | { ok: false; detalhe: string }
> {
  const acesso = await requireRole("admin", { allowPlatformAdmin: true });
  if (!acesso.ok || !podeAdministrarEmpresa(acesso.user, acesso.org)) {
    return { ok: false, detalhe: "Apenas administradores podem admitir ou revogar contas no agente." };
  }
  const restricao = supportWriteError(acesso.user.support);
  if (restricao) return { ok: false, detalhe: restricao };
  if (!customerIdValido.safeParse(customerId).success || typeof admitted !== "boolean") {
    return { ok: false, detalhe: "Conta de anúncios ou estado inválido." };
  }

  const agoraIso = new Date().toISOString();
  const { data, error } = await createAdminClient()
    .from("google_ads_reporting_accounts")
    .update({
      agent_access_enabled: admitted,
      agent_admitted_by_user_id: admitted ? acesso.user.id : null,
      agent_admitted_at: admitted ? agoraIso : null,
    })
    .eq("organization_id", acesso.org.orgId)
    .eq("customer_id", customerId)
    .select("customer_id, agent_access_enabled, agent_admitted_at")
    .maybeSingle();

  if (error || !data) {
    return { ok: false, detalhe: "Conta não encontrada nesta organização ou falha ao atualizar admissão." };
  }

  await audit({
    action: "google_ads.account_admission_updated",
    actorUserId: acesso.user.id,
    organizationId: acesso.org.orgId,
    resourceType: "google_ads_reporting_accounts",
    resourceId: null,
    metadata: { customer_id: customerId, agent_access_enabled: admitted },
  });

  revalidatePath("/app/ads/google");
  const enabled = Boolean(data.agent_access_enabled);
  return {
    ok: true,
    agentAccessEnabled: enabled,
    agentAdmittedAt: data.agent_admitted_at ? String(data.agent_admitted_at) : null,
    liveExecutionEnabled: enabled && execucaoRealPilotoHabilitadaParaConta(customerId),
  };
}

export async function listarPlanosPilotoGoogle(): Promise<
  { ok: true; planos: PlanoPilotoGoogleResumo[] } | { ok: false; detalhe: string }
> {
  const acesso = await requireRole("manager", { allowPlatformAdmin: true });
  if (!acesso.ok) {
    return { ok: false, detalhe: "Entre com uma conta com permissão para ver os planos do piloto Google Ads." };
  }

  const admin = createAdminClient();
  const [planosResp, admitidasResp] = await Promise.all([
    admin
      .from("google_ads_change_plans")
      .select(
        "id, customer_id, login_customer_id, plan_hash, review_reference, status, requires_campaign_activation, requires_spend_confirmation, summary, plan_payload, human_approved_by_user_id, human_approved_at, expires_at, created_at",
      )
      .eq("organization_id", acesso.org.orgId)
      .order("created_at", { ascending: false })
      .limit(25),
    admin
      .from("google_ads_reporting_accounts")
      .select("customer_id")
      .eq("organization_id", acesso.org.orgId)
      .eq("agent_access_enabled", true),
  ]);

  if (planosResp.error) {
    return { ok: false, detalhe: "Não foi possível carregar os planos do piloto Google Ads." };
  }

  const admitidas = new Set(
    ((admitidasResp.data ?? []) as Array<{ customer_id: string }>).map((r) => String(r.customer_id)),
  );

  const planos: PlanoPilotoGoogleResumo[] = (planosResp.data ?? []).map((row) => {
    const payload = (row.plan_payload ?? {}) as {
      reason?: string;
      items_preview?: ItemPreviaPlanoResumo[];
      spend_confirmation_reasons?: string[];
      google_validation?: { ok?: boolean };
    };
    const cid = String(row.customer_id);
    return {
      id: String(row.id),
      customer_id: cid,
      login_customer_id: row.login_customer_id ? String(row.login_customer_id) : null,
      plan_hash: String(row.plan_hash),
      review_reference: String(row.review_reference),
      status: row.status as PlanoPilotoGoogleResumo["status"],
      requires_campaign_activation: Boolean(row.requires_campaign_activation),
      requires_spend_confirmation: Boolean(row.requires_spend_confirmation),
      spend_confirmation_reasons: Array.isArray(payload.spend_confirmation_reasons)
        ? payload.spend_confirmation_reasons
        : [],
      live_execution_enabled: admitidas.has(cid) && execucaoRealPilotoHabilitadaParaConta(cid),
      summary: String(row.summary ?? ""),
      reason: typeof payload.reason === "string" ? payload.reason : "",
      validate_only_ok:
        typeof payload.google_validation?.ok === "boolean" ? payload.google_validation.ok : null,
      items_preview: Array.isArray(payload.items_preview) ? payload.items_preview : [],
      human_approved_by_user_id: row.human_approved_by_user_id
        ? String(row.human_approved_by_user_id)
        : null,
      human_approved_at: row.human_approved_at ? String(row.human_approved_at) : null,
      expires_at: String(row.expires_at),
      created_at: String(row.created_at),
    };
  });

  return { ok: true, planos };
}
