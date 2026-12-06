import { describe, expect, it } from "vitest";

import { chatIdDoContato } from "./route";

describe("chatIdDoContato", () => {
  const base = {
    id: "contact-1",
    organization_id: "org-1",
    wa_identity: null,
    wa_lid: null,
    phone_number: null,
    avatar_storage_path: null,
    social_identity: null,
    kind: null,
    source_metadata: null,
  };

  it("usa o chat id salvo no metadata para um grupo WhatsApp", () => {
    expect(
      chatIdDoContato({
        ...base,
        kind: "whatsapp_group",
        source_metadata: { group_chat_id: "120363000000000000@g.us" },
      }),
    ).toBe("120363000000000000@g.us");
  });

  it("nao tenta converter grupo sem chat id em conversa individual", () => {
    expect(
      chatIdDoContato({
        ...base,
        kind: "whatsapp_group",
        phone_number: "5511999999999",
        source_metadata: {},
      }),
    ).toBeNull();
  });

  it("mantem a resolucao existente de contatos individuais", () => {
    expect(chatIdDoContato({ ...base, wa_lid: "12345" })).toBe("12345@lid");
    expect(chatIdDoContato({ ...base, wa_identity: "phone:5511999999999" })).toBe("5511999999999@c.us");
  });
});
