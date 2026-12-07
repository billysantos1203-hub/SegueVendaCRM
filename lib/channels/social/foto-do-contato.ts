import { z } from "zod";

import { socialRequest } from "./client";

const paginaSchema = z.object({
  data: z.array(z.object({
    id: z.string(),
    accountId: z.string(),
    participantId: z.string().nullish(),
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
  fotosPorParticipante: Map<string, string | null>;
};

// Uma rodada do cron pode consultar dezenas de conversas da mesma conta. A
// listagem do provedor traz as fotos em páginas; reusá-las evita N leituras.
const cache = new Map<string, CacheDeFotos>();
const CACHE_MS = 60_000;
const MAX_PAGINAS_POR_BUSCA = 20;

function encontrarFoto(
  entrada: CacheDeFotos,
  conversationId: string | null | undefined,
  participantId: string | null | undefined,
): { achou: boolean; url: string | null } {
  if (conversationId && entrada.fotos.has(conversationId)) {
    return { achou: true, url: entrada.fotos.get(conversationId) ?? null };
  }
  if (participantId && entrada.fotosPorParticipante.has(participantId)) {
    return { achou: true, url: entrada.fotosPorParticipante.get(participantId) ?? null };
  }
  if (participantId && entrada.fotos.has(participantId)) {
    return { achou: true, url: entrada.fotos.get(participantId) ?? null };
  }
  return { achou: false, url: null };
}

export async function fotoDaConversaSocial(input: {
  organizationId: string;
  accountId: string;
  conversationId?: string | null;
  participantId?: string | null;
  apiKey: string;
}): Promise<string | null> {
  if (!input.conversationId && !input.participantId) return null;

  const chave = `${input.organizationId}:${input.accountId}`;
  let entrada = cache.get(chave);
  if (!entrada || entrada.expiresAt <= Date.now()) {
    for (const [id, antiga] of cache) {
      if (antiga.expiresAt <= Date.now()) cache.delete(id);
    }
    entrada = {
      expiresAt: Date.now() + CACHE_MS,
      nextCursor: null,
      completo: false,
      fotos: new Map(),
      fotosPorParticipante: new Map(),
    };
    cache.set(chave, entrada);
  }
  const emCache = encontrarFoto(entrada, input.conversationId, input.participantId);
  if (emCache.achou || entrada.completo) {
    return emCache.url;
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
      if (conversa.participantId) {
        entrada.fotosPorParticipante.set(conversa.participantId, conversa.participantPicture ?? null);
      }
    }
    entrada.nextCursor = resposta.pagination.nextCursor ?? null;
    entrada.completo = !resposta.pagination.hasMore || !entrada.nextCursor;
    const encontrada = encontrarFoto(entrada, input.conversationId, input.participantId);
    if (encontrada.achou || entrada.completo) return encontrada.url;
  }

  return encontrarFoto(entrada, input.conversationId, input.participantId).url;
}
