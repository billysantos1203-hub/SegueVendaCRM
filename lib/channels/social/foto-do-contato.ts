import { z } from "zod";

import { socialRequest } from "./client";

const paginaSchema = z.object({
  data: z.array(z.object({
    id: z.string(),
    accountId: z.string(),
    participantPicture: z.string().nullish(),
  })),
  pagination: z.object({
    hasMore: z.boolean(),
    nextCursor: z.string().nullish(),
  }),
});

type CacheDeFotos = {
  expiresAt: number;
  nextCursor: string | null;
  completo: boolean;
  fotos: Map<string, string | null>;
};

// Uma rodada do cron pode consultar dezenas de conversas da mesma conta. A
// listagem do provedor traz as fotos em páginas; reusá-las evita N leituras.
const cache = new Map<string, CacheDeFotos>();
const CACHE_MS = 60_000;
const MAX_PAGINAS_POR_BUSCA = 20;

export async function fotoDaConversaSocial(input: {
  organizationId: string;
  accountId: string;
  conversationId: string;
  apiKey: string;
}): Promise<string | null> {
  const chave = `${input.organizationId}:${input.accountId}`;
  let entrada = cache.get(chave);
  if (!entrada || entrada.expiresAt <= Date.now()) {
    for (const [id, antiga] of cache) {
      if (antiga.expiresAt <= Date.now()) cache.delete(id);
    }
    entrada = { expiresAt: Date.now() + CACHE_MS, nextCursor: null, completo: false, fotos: new Map() };
    cache.set(chave, entrada);
  }
  if (entrada.fotos.has(input.conversationId) || entrada.completo) {
    return entrada.fotos.get(input.conversationId) ?? null;
  }

  for (let pagina = 0; pagina < MAX_PAGINAS_POR_BUSCA; pagina++) {
    const parametros = new URLSearchParams({ accountId: input.accountId, limit: "100" });
    if (entrada.nextCursor) parametros.set("cursor", entrada.nextCursor);
    const resposta = paginaSchema.parse(
      await socialRequest(input.apiKey, `inbox/conversations?${parametros.toString()}`),
    );
    for (const conversa of resposta.data) {
      // Um item de outra conta jamais vira foto de um contato deste tenant.
      if (conversa.accountId !== input.accountId) continue;
      entrada.fotos.set(conversa.id, conversa.participantPicture ?? null);
    }
    entrada.nextCursor = resposta.pagination.nextCursor ?? null;
    entrada.completo = !resposta.pagination.hasMore || !entrada.nextCursor;
    if (entrada.fotos.has(input.conversationId) || entrada.completo) break;
  }

  return entrada.fotos.get(input.conversationId) ?? null;
}
