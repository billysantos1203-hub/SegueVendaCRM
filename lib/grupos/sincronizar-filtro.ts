import type { SupabaseClient } from "@supabase/supabase-js";

import { logger } from "@/lib/logger";

/**
 * Mantém a listagem de grupos destravada na (re)conexão de uma sessão do canal
 * (sempre pede `receber = true` ao transporte). Assim, números novos ou
 * reconectados nunca ficam presos ignorando grupos na fonte quando ainda há
 * zero grupos ligados em `channel_session_groups`.
 *
 * O descarte de mensagens de grupos não ativados segue garantido no ingest;
 * `aplicarFiltro` lê antes e só escreve quando o valor difere (idempotente,
 * sem reinício desnecessário de sessão quando já está certo).
 *
 * NUNCA lança: a conexão do número vale mais que o filtro.
 */
export async function sincronizarRecebimentoDeGrupos(
  _admin: SupabaseClient,
  aplicarFiltro: ((sessionRef: string, receber: boolean) => Promise<boolean>) | undefined,
  e: { organizationId: string; channelSessionId: string; sessionRef: string },
): Promise<"sincronizado" | "nao_confirmado" | "sem_transporte" | "sem_leitura"> {
  if (typeof aplicarFiltro !== "function") return "sem_transporte";
  const receber = true;
  try {
    if (await aplicarFiltro(e.sessionRef, receber)) return "sincronizado";
  } catch (err) {
    logger.warn("grupos: falha ao ressincronizar o filtro de grupos na (re)conexão", {
      organizationId: e.organizationId,
      channelSessionId: e.channelSessionId,
      causa: err instanceof Error ? err.message : String(err),
    });
    return "nao_confirmado";
  }
  logger.warn("grupos: o canal não confirmou o filtro de grupos na (re)conexão", {
    organizationId: e.organizationId,
    channelSessionId: e.channelSessionId,
    receber,
  });
  return "nao_confirmado";
}
