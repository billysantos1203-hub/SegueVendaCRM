/**
 * POST /api/v1/cron/google-ads-semanal — prepara a prévia semanal das contas autorizadas
 * do piloto BGS e deixa um plano pendente aguardando aprovação humana no chat. Nunca aplica mudanças.
 */
import { NextResponse, type NextRequest } from "next/server";

import { comIdDaRequisicao, ok } from "@/lib/api/wrappers";
import { audit } from "@/lib/audit";
import { autorizaCron } from "@/lib/auth/cron-auth";
import { gerarPropostaSemanalGoogleAds } from "@/lib/plataformas-de-anuncio/google/otimizacao-semanal";
import { listarContasAutorizadasPiloto } from "@/lib/plataformas-de-anuncio/google/piloto-escopo";
import { createAdminClient } from "@/lib/supabase/admin";

export const dynamic = "force-dynamic";

export async function POST(req: NextRequest) {
  if (!autorizaCron(req)) {
    return comIdDaRequisicao(
      NextResponse.json(
        { error: { code: "unauthenticated", message: "cron secret inválido" } },
        { status: 401 },
      ),
      req,
    );
  }

  const db = createAdminClient();
  const { data: orgRows, error: orgError } = await db
    .from("google_ads_reporting_accounts")
    .select("organization_id");

  if (orgError) {
    return comIdDaRequisicao(
      NextResponse.json(
        { error: { code: "internal_error", message: "Falha ao ler contas de relatório Google Ads." } },
        { status: 500 },
      ),
      req,
    );
  }

  const orgIds = Array.from(
    new Set((orgRows ?? []).map((r) => String((r as { organization_id: string }).organization_id))),
  );

  let propostasGeradas = 0;
  const resultados: Array<Record<string, unknown>> = [];

  for (const orgId of orgIds) {
    const contas = await listarContasAutorizadasPiloto(db, orgId);
    if (!contas.ok) continue;

    for (const conta of contas.contas) {
      const prop = await gerarPropostaSemanalGoogleAds({
        admin: db,
        organizationId: orgId,
        customerId: conta.customerId,
        actor: { type: "cron", id: "google-ads-semanal" },
        stagePlan: true,
      });
      if (prop.ok) {
        propostasGeradas += 1;
        await audit({
          action: "google_ads.weekly_proposal_generated",
          organizationId: orgId,
          resourceType: "google_ads_customer",
          resourceId: conta.customerId,
          metadata: {
            customer_id: conta.customerId,
            negativas_recomendadas: prop.dados.negativas_recomendadas.length,
            termos_para_revisao: prop.dados.termos_para_revisao.length,
            plan_id: prop.dados.plano_sugerido_para_aprovacao?.plan_id ?? null,
          },
        });
        resultados.push({
          organization_id: orgId,
          customer_id: conta.customerId,
          plan_id: prop.dados.plano_sugerido_para_aprovacao?.plan_id ?? null,
          plan_hash: prop.dados.plano_sugerido_para_aprovacao?.plan_hash ?? null,
          review_reference: prop.dados.plano_sugerido_para_aprovacao?.review_reference ?? null,
          negativas_recomendadas: prop.dados.negativas_recomendadas.length,
          termos_para_revisao: prop.dados.termos_para_revisao.length,
        });
      }
    }
  }

  return ok({ propostas_geradas: propostasGeradas, resultados, aguardando_aprovacao: true });
}
