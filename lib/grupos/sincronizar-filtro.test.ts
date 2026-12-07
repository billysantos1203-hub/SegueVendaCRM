// lib/grupos/sincronizar-filtro.test.ts — mantém listagem de grupos destravada na (re)conexão.
import type { SupabaseClient } from "@supabase/supabase-js";
import { describe, expect, it, vi } from "vitest";

import { sincronizarRecebimentoDeGrupos } from "./sincronizar-filtro";

const ORG = "11111111-1111-4111-8111-111111111111";
const SESS = "22222222-2222-4222-8222-222222222222";

function adminComLigados(ligados: number | Error) {
  const builder = {
    select: () => builder,
    eq: () => builder,
    then(res: (v: unknown) => unknown, rej: (e: unknown) => unknown) {
      return ligados instanceof Error
        ? Promise.resolve({ count: null, error: ligados }).then(res, rej)
        : Promise.resolve({ count: ligados, error: null }).then(res, rej);
    },
  };
  return {
    from: () => builder,
  } as unknown as SupabaseClient;
}

const e = { organizationId: ORG, channelSessionId: SESS, sessionRef: "sess_x" };

describe("sincronizarRecebimentoDeGrupos", () => {
  it("sessão com grupo ligado pede ao transporte para manter grupos destravados", async () => {
    const admin = adminComLigados(2);
    const definir = vi.fn(async () => true);
    await expect(sincronizarRecebimentoDeGrupos(admin, definir, e)).resolves.toBe(
      "sincronizado",
    );
    expect(definir).toHaveBeenCalledWith("sess_x", true);
  });

  it("sessão sem nenhum grupo ligado também mantém grupos destravados para listagem", async () => {
    const admin = adminComLigados(0);
    const definir = vi.fn(async () => true);
    await expect(sincronizarRecebimentoDeGrupos(admin, definir, e)).resolves.toBe(
      "sincronizado",
    );
    expect(definir).toHaveBeenCalledWith("sess_x", true);
  });

  it("sem função de transporte retorna sem_transporte", async () => {
    const admin = adminComLigados(0);
    await expect(sincronizarRecebimentoDeGrupos(admin, undefined, e)).resolves.toBe(
      "sem_transporte",
    );
  });

  it("quando o transporte retorna false, não lança e retorna nao_confirmado", async () => {
    const admin = adminComLigados(1);
    const definir = vi.fn(async () => false);
    await expect(sincronizarRecebimentoDeGrupos(admin, definir, e)).resolves.toBe(
      "nao_confirmado",
    );
  });

  it("nunca lança, nem quando o transporte lança erro — a conexão do número vale mais que o filtro", async () => {
    const admin = adminComLigados(1);
    const definir = vi.fn(async () => {
      throw new Error("timeout");
    });
    await expect(sincronizarRecebimentoDeGrupos(admin, definir, e)).resolves.toBe(
      "nao_confirmado",
    );
  });
});
