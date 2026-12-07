import { describe, expect, it, vi } from "vitest";

const pedidos: string[] = [];
vi.mock("./client", () => ({
  socialRequest: vi.fn(async (_key: string, path: string) => {
    pedidos.push(path);
    const cursor = new URL(`https://provider.invalid/v1/${path}`).searchParams.get("cursor");
    return cursor
      ? {
          data: [{ id: "thread-alvo", accountId: "conta-1", participantPicture: "https://cdn.example/foto.jpg" }],
          pagination: { hasMore: false, nextCursor: null },
        }
      : {
          data: [{ id: "thread-outra", accountId: "conta-1", participantPicture: null }],
          pagination: { hasMore: true, nextCursor: "pagina-2" },
        };
  }),
}));

import { fotoDaConversaSocial } from "./foto-do-contato";

describe("foto da conversa social", () => {
  it("busca páginas por conta e reaproveita as fotos da mesma rodada", async () => {
    pedidos.length = 0;
    const input = { organizationId: "org-direct", accountId: "conta-1", apiKey: "segredo", conversationId: "thread-alvo" };
    expect(await fotoDaConversaSocial(input)).toBe("https://cdn.example/foto.jpg");
    expect(pedidos).toHaveLength(2);
    expect(pedidos[0]).toContain("accountId=conta-1");
    expect(pedidos[1]).toContain("cursor=pagina-2");
    expect(await fotoDaConversaSocial(input)).toBe("https://cdn.example/foto.jpg");
    expect(pedidos).toHaveLength(2);
  });

  it("não usa a foto em cache de outra organização", async () => {
    pedidos.length = 0;
    await fotoDaConversaSocial({ organizationId: "org-outra", accountId: "conta-1", apiKey: "segredo", conversationId: "thread-alvo" });
    expect(pedidos).toHaveLength(2);
  });

  it("encontra a foto pelo participantId quando provider_conversation_id difere do id listado", async () => {
    pedidos.length = 0;
    const { socialRequest } = await import("./client");
    vi.mocked(socialRequest).mockImplementationOnce(async (_key: string, path: string) => {
      pedidos.push(path);
      return {
        data: [
          {
            id: "29446745394989134",
            accountId: "conta-ig",
            participantId: "29446745394989134",
            participantPicture: "https://cdn.example/ig-br9.jpg",
          },
        ],
        pagination: { hasMore: false, nextCursor: null },
      };
    });
    const url = await fotoDaConversaSocial({
      organizationId: "org-ig",
      accountId: "conta-ig",
      conversationId: "6b15663ac18711973f15bec8",
      participantId: "29446745394989134",
      apiKey: "segredo",
    });
    expect(url).toBe("https://cdn.example/ig-br9.jpg");
    expect(pedidos).toHaveLength(1);
  });
});
