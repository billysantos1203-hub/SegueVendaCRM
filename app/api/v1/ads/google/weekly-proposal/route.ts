/**
 * GET /api/v1/ads/google/weekly-proposal — rotina semanal de relatório e propostas
 * de otimização, separando negativas recomendadas de termos em revisão. Nunca aplica.
 */
import { randomUUID } from "node:crypto";
import type { NextRequest } from "next/server";
import { z } from "zod";

import { resolveAuthDual, tetoDeEscritaDoToken } from "@/lib/api/auth-dual";
import { fail, ok } from "@/lib/api/wrappers";
import { gerarPropostaSemanalGoogleAds } from "@/lib/plataformas-de-anuncio/google/otimizacao-semanal";
import { createAdminClient } from "@/lib/supabase/admin";

export const dynamic = "force-dynamic";

const querySchema = z.object({
  customer_id: z.string().trim().min(10).max(16),
  stage_plan: z
    .enum(["true", "false"])
    .optional()
    .transform((v) => v === "true"),
});

export async function GET(req: NextRequest) {
  const requestId = randomUUID();
  const authz = await resolveAuthDual(req, {
    requestId,
    resource: "ads_insights",
    role: "manager",
    scope: "mcp:read",
  });
  if (!authz.ok) return authz.response;

  const teto = await tetoDeEscritaDoToken(authz, "ads_insights", requestId);
  if (teto) return teto;

  const parsed = querySchema.safeParse(Object.fromEntries(req.nextUrl.searchParams));
  if (!parsed.success) {
    return fail("validation_failed", "Parâmetros inválidos.", 422, {
      requestId,
      details: parsed.error.flatten(),
    });
  }

  const res = await gerarPropostaSemanalGoogleAds({
    admin: createAdminClient(),
    organizationId: authz.organizationId,
    customerId: parsed.data.customer_id,
    actor: {
      type: authz.actor.type,
      id: authz.actor.id,
      via: authz.via,
      api_token_id: authz.apiTokenId ?? null,
    },
    actorUserId: authz.actor.type === "user" ? authz.actor.id : null,
    actorApiTokenId: authz.apiTokenId ?? null,
    requestId,
    stagePlan: parsed.data.stage_plan,
  });

  if (!res.ok) {
    return fail(res.erro, res.detalhe, res.status_http, { requestId });
  }

  return ok(res.dados, { requestId });
}
