/**
 * POST /api/v1/ads/google/plans/[planId]/approve — aprovação HUMANA verificável.
 *
 * Usa exclusivamente sessão autenticada de navegador (`requireRole("manager")`) e NÃO
 * entra em `lib/auth/portas-de-token`: tokens Bearer/MCP de agentes externos são
 * bloqueados antes e dentro da rota, impedindo autoaprovação pelo agente.
 */
import { randomUUID } from "node:crypto";
import type { NextRequest } from "next/server";

import { fail, ok } from "@/lib/api/wrappers";
import { requireRole } from "@/lib/auth/require-role";
import { supportWriteError } from "@/lib/impersonate/support";
import { aprovarPlanoGoogleAdsPorHumano } from "@/lib/plataformas-de-anuncio/google/piloto-execucao";
import { createAdminClient } from "@/lib/supabase/admin";

export const dynamic = "force-dynamic";

export async function POST(
  req: NextRequest,
  context: { params: Promise<{ planId: string }> },
) {
  const requestId = randomUUID();
  const acesso = await requireRole("manager", {
    requestId,
    resource: "ads_insights",
    allowPlatformAdmin: true,
  });
  if (!acesso.ok) return acesso.response;

  const restricao = supportWriteError(acesso.user.support);
  if (restricao) {
    return fail("forbidden_support_mode", restricao, 403, { requestId });
  }

  const { planId } = await context.params;
  const body = await req.json().catch(() => null);
  if (!body || typeof body !== "object") {
    return fail("validation_failed", "Corpo JSON inválido.", 422, { requestId });
  }

  const res = await aprovarPlanoGoogleAdsPorHumano(
    {
      admin: createAdminClient(),
      organizationId: acesso.org.orgId,
      via: "session",
      actorUserId: acesso.user.id,
      requestId,
    },
    { ...(body as Record<string, unknown>), plan_id: planId },
  );

  if (!res.ok) {
    return fail(res.erro, res.detalhe, res.status_http, { requestId });
  }

  return ok(res.dados, { requestId });
}
