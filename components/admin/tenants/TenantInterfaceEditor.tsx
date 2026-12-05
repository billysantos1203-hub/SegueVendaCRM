"use client";
import { useState, useTransition } from "react";
import { toast } from "sonner";
import { InterfaceEditor } from "@/components/team/InterfaceEditor";
import { Button } from "@/components/ui/button";
import { useUpdateTenantInterface } from "@/hooks/useUpdateTenantInterface";
import { useT } from "@/hooks/i18n/useT";
import { lerInterface, type InterfaceSettings } from "@/lib/navigation/interface";
import { irAoDesafioDeMfa } from "@/lib/auth/ir-ao-desafio-de-mfa";

export function TenantInterfaceEditor({ id, initial }: { id: string; initial: unknown }) {
  const t = useT();
  const [value, setValue] = useState<InterfaceSettings>(() => lerInterface(initial).settings);
  const [pending, startTransition] = useTransition();
  const update = useUpdateTenantInterface(id);
  function salvar() {
    startTransition(async () => {
      const result = await update(value);
      if (result.ok) toast.success(t("Menu lateral da empresa salvo."));
      else if ("code" in result && result.code === "mfa_required") {
        toast.error(t("Confirme a verificação em duas etapas para salvar o menu."));
        irAoDesafioDeMfa();
      } else if ("code" in result && result.code === "forbidden_scope") {
        toast.error(t("Este perfil do Modo Plataforma não tem permissão de escrita."));
      } else if (
        "code" in result && result.code !== "internal_error" && result.error
      ) {
        toast.error(result.error);
      } else {
        toast.error(t("Não foi possível salvar o menu da empresa."));
      }
    });
  }
  return (
    <section className="space-y-3 rounded-lg border p-4">
      <div>
        <h3 className="text-sm font-medium">{t("Menu lateral")}</h3>
        <p className="mt-1 text-xs text-muted-foreground">
          {t("Escolha as áreas deste tenant e visualize o menu antes de salvar. As permissões de acesso não mudam.")}
        </p>
      </div>
      <InterfaceEditor
        value={value}
        onChange={(next) => setValue((current) => ({
          ...next,
          ...(current.compras_campos ? { compras_campos: current.compras_campos } : {}),
          ...(current.inicio ? { inicio: current.inicio } : {}),
          ...(current.bloquearAteAssumir ? { bloquearAteAssumir: true } : {}),
        }))}
        role="admin"
        disabled={pending}
      />
      <Button type="button" size="sm" disabled={pending} onClick={salvar}>
        {t("Salvar menu do tenant")}
      </Button>
    </section>
  );
}
