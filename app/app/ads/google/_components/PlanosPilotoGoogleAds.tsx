"use client";

import { useState } from "react";
import { useT } from "@/hooks/i18n/useT";

export interface ItemPreviaPlanoResumo {
  operation_index: number;
  operation_type: string;
  affected_item: string;
  current_values: Record<string, unknown>;
  proposed_values: Record<string, unknown>;
  requires_campaign_activation?: boolean;
  requires_spend_confirmation?: boolean;
  spend_confirmation_reason?: string;
}

export interface PlanoPilotoGoogleResumo {
  id: string;
  customer_id: string;
  login_customer_id: string | null;
  plan_hash: string;
  review_reference: string;
  status: "proposed" | "approved" | "executed" | "partial_failure" | "failed" | "expired";
  requires_campaign_activation: boolean;
  requires_spend_confirmation: boolean;
  spend_confirmation_reasons: string[];
  live_execution_enabled: boolean;
  summary: string;
  reason: string;
  validate_only_ok: boolean | null;
  items_preview: ItemPreviaPlanoResumo[];
  human_approved_by_user_id: string | null;
  human_approved_at: string | null;
  expires_at: string;
  created_at: string;
}

type EstadoLocal = {
  ocupado?: boolean;
  erro?: string;
  aprovado?: { status: "approved"; human_approved_at: string };
};

const statusRotulo: Record<PlanoPilotoGoogleResumo["status"], string> = {
  proposed: "Aguardando aprovação",
  approved: "Aprovado por humano",
  executed: "Executado",
  partial_failure: "Falha parcial",
  failed: "Falhou",
  expired: "Expirado",
};

function formatarDataHora(iso: string) {
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) return iso;
  return new Intl.DateTimeFormat("pt-BR", {
    dateStyle: "short",
    timeStyle: "short",
    timeZone: "America/Sao_Paulo",
  }).format(new Date(ms));
}

export function PlanosPilotoGoogleAds({
  planosIniciais,
  erroInicial,
}: {
  planosIniciais: PlanoPilotoGoogleResumo[];
  erroInicial?: string;
}) {
  const t = useT();
  const [planos, setPlanos] = useState<PlanoPilotoGoogleResumo[]>(planosIniciais);
  const [confirmacaoGasto, setConfirmacaoGasto] = useState<Record<string, boolean>>({});
  const [estados, setEstados] = useState<Record<string, EstadoLocal>>({});

  async function aprovar(plano: PlanoPilotoGoogleResumo) {
    const confirmSpend = Boolean(confirmacaoGasto[plano.id]);
    setEstados((prev) => ({ ...prev, [plano.id]: { ocupado: true } }));
    try {
      const resp = await fetch(`/api/v1/ads/google/plans/${encodeURIComponent(plano.id)}/approve`, {
        method: "POST",
        credentials: "same-origin",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          plan_hash: plano.plan_hash,
          confirm_spend_reactivation: confirmSpend,
        }),
      });
      const json = (await resp.json().catch(() => null)) as
        | { data?: { human_approved_at?: string }; error?: { message?: string }; message?: string }
        | null;
      if (!resp.ok) {
        const msg = json?.error?.message ?? json?.message ?? "Não foi possível aprovar o plano.";
        setEstados((prev) => ({ ...prev, [plano.id]: { ocupado: false, erro: msg } }));
        return;
      }
      const approvedAt = json?.data?.human_approved_at ?? new Date().toISOString();
      setPlanos((prev) =>
        prev.map((item) =>
          item.id === plano.id
            ? { ...item, status: "approved", human_approved_at: approvedAt }
            : item,
        ),
      );
      setEstados((prev) => ({
        ...prev,
        [plano.id]: { ocupado: false, aprovado: { status: "approved", human_approved_at: approvedAt } },
      }));
    } catch {
      setEstados((prev) => ({
        ...prev,
        [plano.id]: { ocupado: false, erro: "Falha de rede ao registrar a aprovação." },
      }));
    }
  }

  return (
    <section
      className="grid min-w-0 gap-4 text-text"
      aria-label={t("Planos do piloto Google Ads")}
    >
      <div>
        <h2 className="text-xl font-semibold tracking-tight">{t("Planos do piloto Google Ads")}</h2>
        <p className="mt-1 text-[13px] leading-relaxed text-muted-foreground">
          {t("Revise os planos propostos pelo agente antes de autorizar qualquer aplicação real na conta. A aprovação humana fica vinculada exatamente ao hash do plano.")}
        </p>
      </div>

      {erroInicial && (
        <p role="alert" className="rounded-lg border border-border bg-surface p-3 text-sm text-text">
          {t(erroInicial)}
        </p>
      )}

      {!erroInicial && planos.length === 0 && (
        <p className="rounded-lg border border-border bg-surface p-4 text-sm text-muted-foreground">
          {t("Nenhum plano registrado para esta organização até o momento.")}
        </p>
      )}

      <div className="grid gap-4">
        {planos.map((plano) => {
          const estado = estados[plano.id];
          const expirado = Date.parse(plano.expires_at) < Date.now();
          const podeAprovar = plano.status === "proposed" && !expirado;
          const precisaConfirmarGasto = plano.requires_spend_confirmation;
          const gastoConfirmado = Boolean(confirmacaoGasto[plano.id]);

          return (
            <article
              key={plano.id}
              className="grid gap-3 rounded-lg border border-border bg-surface p-4"
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="font-mono text-sm font-semibold">{plano.review_reference}</span>
                  <span className="rounded border border-border px-2 py-0.5 text-xs font-medium">
                    {t("Conta")} {plano.customer_id}
                  </span>
                  <span className="rounded border border-border px-2 py-0.5 text-xs">
                    {t(statusRotulo[plano.status])}
                  </span>
                  <span className="rounded border border-border px-2 py-0.5 text-xs text-muted-foreground">
                    {plano.live_execution_enabled
                      ? t("Execução real liberada nesta conta")
                      : t("Somente leitura / dry-run nesta conta")}
                  </span>
                </div>
                <span className="text-xs text-muted-foreground">
                  {t("Expira em")} {formatarDataHora(plano.expires_at)}
                </span>
              </div>

              <div>
                <p className="text-sm font-medium">{plano.summary}</p>
                {plano.reason && (
                  <p className="mt-1 text-xs text-muted-foreground">
                    {t("Motivo")}: {plano.reason}
                  </p>
                )}
                <p className="mt-1 font-mono text-[11px] break-all text-muted-foreground">
                  plan_id: {plano.id} · plan_hash: {plano.plan_hash}
                </p>
              </div>

              {plano.items_preview.length > 0 && (
                <div className="grid gap-2 border-t border-border pt-2">
                  {plano.items_preview.map((item) => (
                    <div
                      key={`${plano.id}-${item.operation_index}`}
                      className="rounded border border-border bg-bg p-2.5 text-xs"
                    >
                      <p className="font-semibold">
                        [{item.operation_type}] {item.affected_item}
                      </p>
                      <p className="mt-1 text-muted-foreground">
                        {t("Atual")}: <code>{JSON.stringify(item.current_values)}</code>
                      </p>
                      <p className="mt-0.5 text-muted-foreground">
                        {t("Proposto")}: <code>{JSON.stringify(item.proposed_values)}</code>
                      </p>
                    </div>
                  ))}
                </div>
              )}

              {plano.status === "approved" && plano.human_approved_at && (
                <p role="status" className="text-xs font-medium text-accent">
                  {t("Aprovado por sessão humana em")} {formatarDataHora(plano.human_approved_at)}.
                </p>
              )}

              {podeAprovar && (
                <div className="grid gap-2 border-t border-border pt-3">
                  {precisaConfirmarGasto && (
                    <label className="flex items-start gap-2 text-xs text-text">
                      <input
                        type="checkbox"
                        checked={gastoConfirmado}
                        onChange={(e) =>
                          setConfirmacaoGasto((prev) => ({
                            ...prev,
                            [plano.id]: e.target.checked,
                          }))
                        }
                      />
                      <span>
                        {t("Confirmo a ativação ou reativação capaz de gerar gasto")}
                        {plano.spend_confirmation_reasons.length > 0
                          ? `: ${plano.spend_confirmation_reasons.join(" | ")}`
                          : "."}
                      </span>
                    </label>
                  )}

                  <div className="flex flex-wrap items-center gap-3">
                    <button
                      type="button"
                      disabled={Boolean(estado?.ocupado) || (precisaConfirmarGasto && !gastoConfirmado)}
                      onClick={() => void aprovar(plano)}
                      className="min-h-9 cursor-pointer rounded-md border border-border-strong bg-surface px-3 text-sm font-semibold text-accent hover:bg-accent-soft disabled:cursor-not-allowed disabled:opacity-60"
                    >
                      {estado?.ocupado ? t("Aprovando...") : t("Aprovar plano")}
                    </button>
                    {!plano.live_execution_enabled && (
                      <span className="text-xs text-muted-foreground">
                        {t("Obs.: a aprovação fica gravada, mas a execução real segue bloqueada para esta conta no servidor.")}
                      </span>
                    )}
                  </div>
                </div>
              )}

              {estado?.erro && (
                <p role="alert" className="text-xs font-medium text-text">
                  {estado.erro}
                </p>
              )}
            </article>
          );
        })}
      </div>
    </section>
  );
}
