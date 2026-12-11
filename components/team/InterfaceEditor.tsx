"use client";
import { useT } from "@/hooks/i18n/useT";
import { useId, useState } from "react";
import type { Role } from "@/lib/auth/types";
import { NAV_GROUPS, type NavDestinationId } from "@/lib/navigation/catalogo";
import { GRUPO_NO_RODAPE, sidebarGroups } from "@/lib/navigation/registry";
import { ArrowRight, BookOpen, Eye, Gear, PencilSimple } from "@/lib/ui/icons";
import {
  destinosDaInterface,
  essencial,
  interfaceTemDestino,
  lerInterface,
  permitidos,
  type InterfaceSettings,
} from "@/lib/navigation/interface";

export function InterfaceEditor({
  value,
  onChange,
  role,
  disabled = false,
}: {
  value: InterfaceSettings;
  onChange: (value: InterfaceSettings) => void;
  role: Role;
  disabled?: boolean;
}) {
  const t = useT();
  const id = useId();
  const [visualizando, setVisualizando] = useState(false);
  const selected = new Set<string>(
    value.destinos ?? destinosDaInterface(value, false, role).map((d) => d.href),
  );
  const options = permitidos(false, role).filter((d) => !essencial(d, role));
  const gruposDaPrevia = sidebarGroups(false, role, value);
  const gruposPrincipais = gruposDaPrevia.filter(({ group }) => group.id !== GRUPO_NO_RODAPE);
  const grupoDoRodape = gruposDaPrevia.find(({ group }) => group.id === GRUPO_NO_RODAPE);
  const ajuda = grupoDoRodape?.items.find((item) => item.href === "/app/ajuda");
  return (
    <fieldset disabled={disabled} className="space-y-3 rounded-md border p-4">
      <legend className="px-1 text-sm font-medium">{t("Interface")}</legend>
      <p className="text-xs text-muted-foreground">{t("Define quais áreas aparecem na navegação. As permissões continuam sendo determinadas pelo papel. Links de conversas e avisos podem abrir áreas autorizadas que estejam ocultas.")}</p>
      <label htmlFor={id} className="block text-sm">{t("Perfil de interface")}</label>
      <select
        id={id}
        value={value.preset}
        onChange={(e) => onChange({ preset: e.target.value as InterfaceSettings["preset"] })}
        className="h-10 w-full rounded-md border bg-background px-3 text-sm max-md:min-h-11"
      >
        <option value="completa">{t("Completa")}</option>
        <option value="simplificada">{t("Simplificada")}</option>
      </select>
      <p className="text-xs text-muted-foreground">{t("Trocar o perfil restaura sua seleção padrão. Perfil, segurança e acesso à equipe de quem administra continuam disponíveis.")}</p>
      {lerInterface(value).needsAdjustment && (
        <p role="status" className="text-sm">{t("A seleção contém áreas antigas. Confira e salve novamente.")}</p>
      )}
      <details>
        <summary className="cursor-pointer text-sm font-medium max-md:py-3">
          {t("Personalizar áreas visíveis")}{value.destinos ? t(" (personalizada)") : ""}
        </summary>
        <div className="mt-3 space-y-4">
          <div role="group" aria-label={t("Modo do editor de interface")} className="inline-flex rounded-md border bg-muted/40 p-1">
            <button
              type="button"
              aria-pressed={!visualizando}
              onClick={() => setVisualizando(false)}
              className={`inline-flex min-h-9 items-center gap-2 rounded-sm px-3 text-sm transition-colors ${
                visualizando ? "text-muted-foreground hover:text-foreground" : "bg-background text-foreground shadow-xs"
              }`}
            >
              <PencilSimple size={16} aria-hidden />
              {t("Editar áreas")}
            </button>
            <button
              type="button"
              aria-pressed={visualizando}
              onClick={() => setVisualizando(true)}
              className={`inline-flex min-h-9 items-center gap-2 rounded-sm px-3 text-sm transition-colors ${
                visualizando ? "bg-background text-foreground shadow-xs" : "text-muted-foreground hover:text-foreground"
              }`}
            >
              <Eye size={16} aria-hidden />
              {t("Visualizar menu")}
            </button>
          </div>

          {visualizando ? (
            <div className="grid gap-3 sm:grid-cols-[minmax(12rem,0.8fr)_minmax(0,1.2fr)]">
              <div className="overflow-hidden rounded-md border bg-[#111210] text-white">
                <div className="flex items-center gap-2 border-b border-white/10 px-3 py-3 text-sm font-semibold">
                  <span aria-hidden className="grid size-7 place-items-center rounded bg-white/10 text-xs font-bold">SV</span>
                  <span>{t("Navegação principal")}</span>
                </div>
                <nav aria-label={t("Prévia do menu principal")} className="max-h-80 overflow-y-auto px-2 py-2">
                  {gruposPrincipais.map(({ group, items }) => (
                    <section key={group.id} className="mb-2 last:mb-0">
                      <h3 className="px-2 py-1 text-[10px] font-medium tracking-wider text-white/55 uppercase">
                        {t(group.label)}
                      </h3>
                      <ul className="space-y-0.5">
                        {items.map((item) => {
                          const Icon = item.icon;
                          return (
                            <li key={item.href}>
                              <div className="flex min-h-8 items-center gap-2 rounded px-2 text-xs text-white/80">
                                <Icon size={15} weight="regular" aria-hidden />
                                <span className="truncate">{t(item.label)}</span>
                              </div>
                            </li>
                          );
                        })}
                        {group.hub && (
                          <li>
                            <div className="flex min-h-8 items-center gap-2 rounded px-2 text-xs text-white/80">
                              <ArrowRight size={15} aria-hidden />
                              <span className="truncate">{t(group.hub.label)}</span>
                            </div>
                          </li>
                        )}
                      </ul>
                    </section>
                  ))}
                  {gruposPrincipais.length === 0 && (
                    <p className="px-2 py-4 text-xs text-white/60">{t("Nenhuma área aparece no menu principal.")}</p>
                  )}
                </nav>
                {(grupoDoRodape?.group.hub || ajuda) && (
                  <div className="space-y-0.5 border-t border-white/10 px-2 py-2">
                    {grupoDoRodape?.group.hub && (
                      <div className="flex min-h-8 items-center gap-2 rounded px-2 text-xs text-white/80">
                        <Gear size={15} aria-hidden />
                        <span className="truncate">{t(grupoDoRodape.group.hub.label)}</span>
                      </div>
                    )}
                    {ajuda && (
                      <div className="flex min-h-8 items-center gap-2 rounded px-2 text-xs text-white/80">
                        <BookOpen size={15} aria-hidden />
                        <span className="truncate">{t(ajuda.label)}</span>
                      </div>
                    )}
                  </div>
                )}
              </div>
              <div className="rounded-md border bg-background p-4">
                <h3 className="text-sm font-semibold">{t("Prévia do menu principal")}</h3>
                <p className="mt-2 text-sm text-muted-foreground">
                  {t("Esta prévia acompanha as áreas marcadas. Módulos e atalhos externos podem variar conforme a organização.")}
                </p>
              </div>
            </div>
          ) : (
            <div className="max-h-64 space-y-4 overflow-y-auto">
              {NAV_GROUPS.map((group) => {
                const items = options.filter((d) => d.group === group.id);
                if (!items.length) return null;
                return (
                  <fieldset key={group.id} className="space-y-2">
                    <legend className="mb-2 text-xs font-medium text-muted-foreground uppercase">
                      {t(group.label)}
                    </legend>
                    {items.map((d) => (
                      <label key={d.href} className="flex items-start gap-2 text-sm max-md:min-h-11 max-md:items-center">
                        <input
                          type="checkbox"
                          checked={selected.has(d.href)}
                          onChange={(e) => {
                            const next = new Set(
                              options
                                .filter((option) => selected.has(option.href))
                                .map((option) => option.href),
                            );
                            if (e.target.checked) next.add(d.href);
                            else next.delete(d.href);
                            onChange({
                              preset: value.preset,
                              destinos: [...next] as NavDestinationId[],
                            });
                          }}
                          className="md:mt-1"
                        />
                        {t(d.label)}
                      </label>
                    ))}
                  </fieldset>
                );
              })}
            </div>
          )}
        </div>
      </details>
      {!interfaceTemDestino(value, role) || value.destinos?.length === 0 ? (
        <p role="alert" className="text-sm text-destructive">{t("Selecione ao menos uma área de trabalho permitida ao papel.")}</p>
      ) : null}
    </fieldset>
  );
}
