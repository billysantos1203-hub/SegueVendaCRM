/**
 * GET /api/v1/ads/google/report — relatório completo somente leitura (campanhas,
 * grupos, anúncios, palavras-chave, termos de pesquisa e ações de conversão).
 */
import { randomUUID } from "node:crypto";
import type { NextRequest } from "next/server";
import { z } from "zod";

import { resolveAuthDual, tetoDeEscritaDoToken } from "@/lib/api/auth-dual";
import { fail, ok } from "@/lib/api/wrappers";
import { resolverConexaoAutorizadaPiloto } from "@/lib/plataformas-de-anuncio/google/piloto-escopo";
import { gerarRelatorioCompletoGoogleAds } from "@/lib/plataformas-de-anuncio/google/piloto-leitura";
import { createAdminClient } from "@/lib/supabase/admin";

export const dynamic = "force-dynamic";

const querySchema = z.object({
  customer_id: z.string().trim().min(10).max(16),
  from: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  to: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  compare_previous: z
    .enum(["true", "false"])
    .optional()
    .transform((v) => v !== "false"),
  limite_termos: z.coerce.number().int().min(10).max(1000).optional(),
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

  const admin = createAdminClient();
  const conexao = await resolverConexaoAutorizadaPiloto(
    admin,
    authz.organizationId,
    parsed.data.customer_id,
  );
  if (!conexao.ok) {
    return fail(
      conexao.falha,
      conexao.detalhe,
      conexao.falha === "sem_permissao" ? 403 : 422,
      { requestId },
    );
  }

  const rel = await gerarRelatorioCompletoGoogleAds(conexao.dados, {
    from: parsed.data.from,
    to: parsed.data.to,
    compare_previous: parsed.data.compare_previous,
    limite_termos: parsed.data.limite_termos,
  });
  if (!rel.ok) {
    return fail(rel.falha, rel.detalhe, 422, { requestId });
  }

  return ok(rel.dados, { requestId });
}
