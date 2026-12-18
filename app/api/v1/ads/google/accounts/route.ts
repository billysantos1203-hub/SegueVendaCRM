/**
 * GET /api/v1/ads/google/accounts — contas Google Ads autorizadas no servidor para a organização.
 */
import { randomUUID } from "node:crypto";
import type { NextRequest } from "next/server";

import { resolveAuthDual, tetoDeEscritaDoToken } from "@/lib/api/auth-dual";
import { fail, ok } from "@/lib/api/wrappers";
import { listarContasAutorizadasPiloto } from "@/lib/plataformas-de-anuncio/google/piloto-escopo";
import { createAdminClient } from "@/lib/supabase/admin";

export const dynamic = "force-dynamic";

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

  const admin = createAdminClient();
  const res = await listarContasAutorizadasPiloto(admin, authz.organizationId);
  if (!res.ok) {
    const status = res.falha === "piloto_nao_configurado" || res.falha === "sem_permissao" ? 403 : 422;
    return fail(res.falha, res.detalhe, status, { requestId });
  }

  return ok(
    {
      contas: res.contas,
      allowlist_ativa: res.allowlist_ativa,
      lido_em: new Date().toISOString(),
    },
    { requestId },
  );
}
