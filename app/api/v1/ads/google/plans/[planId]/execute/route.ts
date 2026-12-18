/**
 * POST /api/v1/ads/google/plans/[planId]/execute — executa um plano em dry_run (padrão) ou,
 * quando habilitado no servidor e com aprovação humana verificável por sessão, grava na API e reconsulta.
 */
import { randomUUID } from "node:crypto";
import type { NextRequest } from "next/server";

import { resolveAuthDual, tetoDeEscritaDoToken } from "@/lib/api/auth-dual";
import { fail, ok } from "@/lib/api/wrappers";
import { executarPlanoGoogleAds } from "@/lib/plataformas-de-anuncio/google/piloto-execucao";
import { createAdminClient } from "@/lib/supabase/admin";

export const dynamic = "force-dynamic";

export async function POST(
  req: NextRequest,
  context: { params: Promise<{ planId: string }> },
) {
  const requestId = randomUUID();
  const authz = await resolveAuthDual(req, {
    requestId,
    resource: "ads_insights",
    role: "manager",
    scope: "mcp:write",
  });
  if (!authz.ok) return authz.response;

  const teto = await tetoDeEscritaDoToken(authz, "ads_insights", requestId);
  if (teto) return teto;

  const { planId } = await context.params;
  const body = await req.json().catch(() => null);
  if (!body || typeof body !== "object") {
    return fail("validation_failed", "Corpo JSON inválido.", 422, { requestId });
  }

  const res = await executarPlanoGoogleAds(
    {
      admin: createAdminClient(),
      organizationId: authz.organizationId,
      actor: {
        type: authz.actor.type,
        id: authz.actor.id,
        via: authz.via,
        api_token_id: authz.apiTokenId ?? null,
      },
      actorUserId: authz.actor.type === "user" ? authz.actor.id : null,
      actorApiTokenId: authz.apiTokenId ?? null,
      requestId,
    },
    { ...(body as Record<string, unknown>), plan_id: planId },
  );

  if (!res.ok) {
    return fail(res.erro, res.detalhe, res.status_http, { requestId });
  }

  return ok(res.dados, { requestId });
}
