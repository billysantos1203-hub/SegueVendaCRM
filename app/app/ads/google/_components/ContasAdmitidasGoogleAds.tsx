"use client";

import { useState, useTransition } from "react";
import { useT } from "@/hooks/i18n/useT";

export interface ContaAdmissaoGoogleResumo {
  customerId: string;
  label: string;
  loginCustomerId: string | null;
  agentAccessEnabled: boolean;
  agentAdmittedAt: string | null;
  liveExecutionEnabled: boolean;
}

export type AlterarAdmissaoConta = (
  customerId: string,
  admitted: boolean,
) => Promise<
  | {
      ok: true;
      agentAccessEnabled: boolean;
      agentAdmittedAt: string | null;
      liveExecutionEnabled: boolean;
    }
  | { ok: false; detalhe: string }
>;

function formatarCustomerId(cid: string) {
  return cid.replace(/^(\d{3})(\d{3})(\d{4})$/, "$1-$2-$3");
}

function formatarDataHora(iso: string) {
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) return iso;
  return new Intl.DateTimeFormat("pt-BR", {
    dateStyle: "short",
    timeStyle: "short",
    timeZone: "America/Sao_Paulo",
  }).format(new Date(ms));
}

export function ContasAdmitidasGoogleAds({
  contasIniciais,
  podeGerenciar,
  erroInicial,
  alterarAdmissao,
}: {
  contasIniciais: ContaAdmissaoGoogleResumo[];
  podeGerenciar: boolean;
  erroInicial?: string;
  alterarAdmissao: AlterarAdmissaoConta;
}) {
  const t = useT();
  const [contas, setContas] = useState<ContaAdmissaoGoogleResumo[]>(contasIniciais);
  const [erro, setErro] = useState("");
  const [contaEmAcao, setContaEmAcao] = useState<string | null>(null);
  const [ocupado, iniciar] = useTransition();

  function alternar(conta: ContaAdmissaoGoogleResumo) {
    const proximoEstado = !conta.agentAccessEnabled;
    setErro("");
    setContaEmAcao(conta.customerId);
    iniciar(async () => {
      try {
        const res = await alterarAdmissao(conta.customerId, proximoEstado);
        if (!res.ok) {
          setErro(t(res.detalhe));
          return;
        }
        setContas((prev) =>
          prev.map((item) =>
            item.customerId === conta.customerId
              ? {
                  ...item,
                  agentAccessEnabled: res.agentAccessEnabled,
                  agentAdmittedAt: res.agentAdmittedAt,
                  liveExecutionEnabled: res.liveExecutionEnabled,
                }
              : item,
          ),
        );
      } catch {
        setErro(t("Não foi possível atualizar a admissão desta conta. Tente novamente."));
      } finally {
        setContaEmAcao(null);
      }
    });
  }

  return (
    <section
      className="mb-6 grid min-w-0 gap-3 text-text"
      aria-label={t("Contas admitidas no agente Google Ads")}
    >
      <div>
        <h2 className="text-xl font-semibold tracking-tight">{t("Contas admitidas no agente")}</h2>
        <p className="mt-1 text-[13px] leading-relaxed text-muted-foreground">
          {t(
            "Apenas contas conectadas e expressamente admitidas nesta organização ficam visíveis ao agente (Jalin/MCP). Contas que apenas aparecem na MCC não entram automaticamente; revogar ou remover corta o acesso na hora.",
          )}
        </p>
      </div>

      {erroInicial && (
        <p role="alert" className="rounded-lg border border-border bg-surface p-3 text-sm text-text">
          {t(erroInicial)}
        </p>
      )}

      {erro && (
        <p role="alert" className="rounded-lg border border-border bg-surface p-3 text-sm text-text">
          {erro}
        </p>
      )}

      {!erroInicial && contas.length === 0 && (
        <p className="rounded-lg border border-border bg-surface p-4 text-sm text-muted-foreground">
          {t(
            "Nenhuma conta Google Ads conectada nesta organização. Conecte a primeira conta na aba Desempenho no Google e depois confirme a admissão aqui.",
          )}
        </p>
      )}

      {contas.length > 0 && (
        <div className="grid gap-3">
          {contas.map((conta) => {
            const carregandoEsta = ocupado && contaEmAcao === conta.customerId;
            return (
              <article
                key={conta.customerId}
                className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-border bg-surface p-4"
              >
                <div className="grid gap-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="text-sm font-semibold">{conta.label}</span>
                    <span className="rounded border border-border px-2 py-0.5 font-mono text-xs">
                      {formatarCustomerId(conta.customerId)}
                    </span>
                    {conta.loginCustomerId && (
                      <span className="rounded border border-border px-2 py-0.5 font-mono text-xs text-muted-foreground">
                        MCC {formatarCustomerId(conta.loginCustomerId)}
                      </span>
                    )}
                  </div>
                  <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
                    <span className="rounded border border-border px-2 py-0.5 font-medium text-text">
                      {conta.agentAccessEnabled
                        ? t("Admitida no agente")
                        : t("Aguardando admissão")}
                    </span>
                    <span className="rounded border border-border px-2 py-0.5">
                      {conta.agentAccessEnabled && conta.liveExecutionEnabled
                        ? t("Execução real pós-aprovação ativa")
                        : t("Somente leitura / dry-run")}
                    </span>
                    {conta.agentAdmittedAt && conta.agentAccessEnabled && (
                      <span>
                        {t("Admitida em")} {formatarDataHora(conta.agentAdmittedAt)}
                      </span>
                    )}
                  </div>
                </div>

                {podeGerenciar && (
                  <button
                    type="button"
                    disabled={ocupado}
                    onClick={() => alternar(conta)}
                    className="min-h-9 cursor-pointer rounded-md border border-border-strong bg-surface px-3 text-sm font-semibold text-accent hover:bg-accent-soft disabled:cursor-not-allowed disabled:opacity-60"
                  >
                    {carregandoEsta
                      ? t("Salvando...")
                      : conta.agentAccessEnabled
                        ? t("Revogar acesso do agente")
                        : t("Admitir conta no agente")}
                  </button>
                )}
              </article>
            );
          })}
        </div>
      )}
    </section>
  );
}
