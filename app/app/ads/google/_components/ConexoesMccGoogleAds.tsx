"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { useT } from "@/hooks/i18n/useT";

export interface MccConectadaResumo {
  mccCustomerId: string;
  label: string;
  createdAt: string;
  updatedAt: string;
}

export interface ClienteMccSelecaoResumo {
  customerId: string;
  descriptiveName: string;
  status: string;
  currencyCode: string | null;
  timeZone: string | null;
  level: number;
  testAccount: boolean;
  jaConectada: boolean;
  jaAdmitida: boolean;
}

export type CarregarClientesMcc = (
  mccCustomerId: string,
) => Promise<
  | { ok: true; mccCustomerId: string; label: string; clientes: ClienteMccSelecaoResumo[] }
  | { ok: false; detalhe: string }
>;

export type AdmitirContasMccLote = (
  mccCustomerId: string,
  contas: Array<{ customerId: string; label?: string }>,
) => Promise<
  | {
      ok: true;
      mccCustomerId: string;
      admitidas: Array<{ customerId: string; label: string; loginCustomerId: string; agentAdmittedAt: string }>;
    }
  | { ok: false; detalhe: string }
>;

export type RemoverMcc = (
  mccCustomerId: string,
) => Promise<{ ok: true; revokedCount: number } | { ok: false; detalhe: string }>;

const campo = "min-h-9 rounded-md border border-border-strong bg-surface px-3 text-sm text-text";
const botao =
  "min-h-9 cursor-pointer rounded-md border border-border-strong bg-surface px-3 text-sm font-semibold text-accent hover:bg-accent-soft disabled:cursor-not-allowed disabled:opacity-60";
const padraoId = "[0-9]{10}|[0-9]{3}-[0-9]{3}-[0-9]{4}";
const ROTA_DE_CONEXAO = "/api/v1/plataformas-de-anuncio/google/connect";

function formatarCustomerId(cid: string) {
  return cid.replace(/^(\d{3})(\d{3})(\d{4})$/, "$1-$2-$3");
}

export function ConexoesMccGoogleAds({
  mccsIniciais,
  mccPadrao,
  podeGerenciar,
  erroInicial,
  mensagemRetorno,
  carregarClientes,
  admitirEmLote,
  removerMcc,
}: {
  mccsIniciais: MccConectadaResumo[];
  mccPadrao?: string | null;
  podeGerenciar: boolean;
  erroInicial?: string;
  mensagemRetorno?: { tipo: "ok" | "erro"; texto: string } | null;
  carregarClientes: CarregarClientesMcc;
  admitirEmLote: AdmitirContasMccLote;
  removerMcc: RemoverMcc;
}) {
  const t = useT();
  const router = useRouter();
  const [mccs, setMccs] = useState<MccConectadaResumo[]>(mccsIniciais);
  const [modoForm, setModoForm] = useState<"nova" | MccConectadaResumo | null>(null);
  const [mccRemovendo, setMccRemovendo] = useState<MccConectadaResumo | null>(null);
  const [mccAberta, setMccAberta] = useState<{ mccCustomerId: string; label: string } | null>(null);
  const [clientes, setClientes] = useState<ClienteMccSelecaoResumo[]>([]);
  const [selecionadas, setSelecionadas] = useState<Record<string, boolean>>({});
  const [busca, setBusca] = useState("");
  const [feedback, setFeedback] = useState<{ tipo: "ok" | "erro"; texto: string } | null>(mensagemRetorno ?? null);
  const [ocupado, iniciar] = useTransition();

  const clientesFiltrados = clientes.filter((c) => {
    const q = busca.trim().toLowerCase();
    if (!q) return true;
    return (
      c.descriptiveName.toLowerCase().includes(q) ||
      c.customerId.includes(q.replace(/\D/g, "") || "__none__")
    );
  });

  const idsSelecionados = Object.entries(selecionadas)
    .filter(([, marcado]) => marcado)
    .map(([cid]) => cid);

  function abrirClientes(mcc: MccConectadaResumo) {
    setFeedback(null);
    iniciar(async () => {
      try {
        const res = await carregarClientes(mcc.mccCustomerId);
        if (!res.ok) {
          setFeedback({ tipo: "erro", texto: t(res.detalhe) });
          return;
        }
        setMccAberta({ mccCustomerId: res.mccCustomerId, label: res.label });
        setClientes(res.clientes);
        setSelecionadas({});
        setBusca("");
      } catch {
        setFeedback({ tipo: "erro", texto: t("Não foi possível consultar os clientes vinculados à MCC.") });
      }
    });
  }

  function confirmarAdmissaoLote() {
    if (!mccAberta || idsSelecionados.length === 0) return;
    const payload = idsSelecionados
      .map((cid) => {
        const cli = clientes.find((c) => c.customerId === cid);
        return cli ? { customerId: cli.customerId, label: cli.descriptiveName } : null;
      })
      .filter((x): x is { customerId: string; label: string } => x !== null);

    setFeedback(null);
    iniciar(async () => {
      try {
        const res = await admitirEmLote(mccAberta.mccCustomerId, payload);
        if (!res.ok) {
          setFeedback({ tipo: "erro", texto: t(res.detalhe) });
          return;
        }
        const admitidasSet = new Set(res.admitidas.map((a) => a.customerId));
        setClientes((prev) =>
          prev.map((cli) =>
            admitidasSet.has(cli.customerId)
              ? { ...cli, jaConectada: true, jaAdmitida: true }
              : cli,
          ),
        );
        setSelecionadas({});
        setFeedback({
          tipo: "ok",
          texto: `${res.admitidas.length} ${res.admitidas.length === 1 ? t("conta admitida no Jalin") : t("contas admitidas no Jalin")}.`,
        });
        router.refresh();
      } catch {
        setFeedback({ tipo: "erro", texto: t("Não foi possível admitir as contas selecionadas.") });
      }
    });
  }

  function confirmarRemocaoMcc() {
    if (!mccRemovendo) return;
    const alvo = mccRemovendo.mccCustomerId;
    setFeedback(null);
    iniciar(async () => {
      try {
        const res = await removerMcc(alvo);
        if (!res.ok) {
          setFeedback({ tipo: "erro", texto: t(res.detalhe) });
          return;
        }
        setMccs((prev) => prev.filter((item) => item.mccCustomerId !== alvo));
        if (mccAberta?.mccCustomerId === alvo) {
          setMccAberta(null);
          setClientes([]);
          setSelecionadas({});
        }
        setMccRemovendo(null);
        setFeedback({
          tipo: "ok",
          texto: `${t("Conexão da MCC removida.")} ${res.revokedCount} ${res.revokedCount === 1 ? t("conta admitida por ela perdeu acesso ao Jalin") : t("contas admitidas por ela perderam acesso ao Jalin")}. ${t("Conexões individuais permanecem preservadas.")}`,
        });
        router.refresh();
      } catch {
        setFeedback({ tipo: "erro", texto: t("Não foi possível remover a conexão da MCC.") });
      }
    });
  }

  const editada = modoForm && modoForm !== "nova" ? modoForm : null;
  const mccPadraoLimpo = (mccPadrao ?? "").replace(/\D/g, "");
  const labelDefault = editada?.label ?? (mccPadraoLimpo === "1017712100" ? "MCC Abrange" : "");
  const mccIdDefault = editada?.mccCustomerId ?? mccPadraoLimpo;

  return (
    <section
      className="mb-6 grid min-w-0 gap-3 text-text"
      aria-label={t("Conectar MCC (importação em lote)")}
    >
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-xl font-semibold tracking-tight">{t("Conectar MCC (importação em lote)")}</h2>
          <p className="mt-1 text-[13px] leading-relaxed text-muted-foreground">
            {t(
              "Autorize o Google uma vez para a MCC da organização, liste os clientes vinculados e escolha exatamente quais contas entram no Jalin. Nenhuma conta vinculada é admitida automaticamente.",
            )}
          </p>
        </div>
        {podeGerenciar && modoForm === null && (
          <button type="button" className={botao} onClick={() => setModoForm("nova")}>
            {t("Conectar MCC")}
          </button>
        )}
      </div>

      {erroInicial && (
        <p role="alert" className="rounded-lg border border-border bg-surface p-3 text-sm text-text">
          {t(erroInicial)}
        </p>
      )}

      {feedback && (
        <p
          role={feedback.tipo === "erro" ? "alert" : "status"}
          className="rounded-lg border border-border bg-surface p-3 text-sm text-text"
        >
          {feedback.texto}
        </p>
      )}

      {modoForm !== null && podeGerenciar && (
        <form
          method="get"
          action={ROTA_DE_CONEXAO}
          className="w-full rounded-lg border border-border bg-surface p-4"
          aria-label={t("Autorização de conta gerente (MCC)")}
          onSubmit={(evento) => {
            evento.preventDefault();
            const dados = new URLSearchParams();
            new FormData(evento.currentTarget).forEach((valor, chave) => {
              if (typeof valor === "string") dados.append(chave, valor);
            });
            window.location.assign(`${ROTA_DE_CONEXAO}?${dados.toString()}`);
          }}
        >
          <input type="hidden" name="purpose" value="mcc" />
          <p className="mb-3 text-sm text-muted-foreground">
            {t(
              "Use um login Google com acesso à conta gerente (MCC) desta organização. Depois da volta, você escolherá em lote quais clientes entram no Jalin.",
            )}
          </p>
          <div className="grid gap-3 sm:grid-cols-2 [&_label]:grid [&_label]:gap-1 [&_label]:text-sm">
            <label>
              {t("Nome para identificar a MCC")}
              <input name="label" className={campo} required maxLength={80} defaultValue={labelDefault} />
            </label>
            <label>
              {t("ID da conta gerente (MCC)")}
              <input
                name="mcc_customer_id"
                className={campo}
                required
                inputMode="numeric"
                pattern={padraoId}
                placeholder="101-771-2100"
                maxLength={12}
                readOnly={!!editada}
                defaultValue={mccIdDefault}
              />
            </label>
          </div>
          <div className="mt-4 flex flex-wrap gap-2">
            <button className={botao} type="submit">
              {t("Continuar no Google")}
            </button>
            <button className={botao} type="button" onClick={() => setModoForm(null)}>
              {t("Cancelar")}
            </button>
          </div>
        </form>
      )}

      {!erroInicial && mccs.length === 0 && modoForm === null && (
        <p className="rounded-lg border border-border bg-surface p-4 text-sm text-muted-foreground">
          {t("Nenhuma MCC conectada nesta organização ainda.")}
        </p>
      )}

      {mccs.length > 0 && (
        <div className="grid gap-3">
          {mccs.map((mcc) => (
            <article
              key={mcc.mccCustomerId}
              className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-border bg-surface p-4"
            >
              <div className="flex flex-wrap items-center gap-2">
                <span className="text-sm font-semibold">{mcc.label}</span>
                <span className="rounded border border-border px-2 py-0.5 font-mono text-xs">
                  MCC {formatarCustomerId(mcc.mccCustomerId)}
                </span>
              </div>
              <div className="flex flex-wrap gap-2">
                {podeGerenciar && (
                  <>
                    <button
                      type="button"
                      className={botao}
                      disabled={ocupado}
                      onClick={() => abrirClientes(mcc)}
                    >
                      {ocupado && mccAberta?.mccCustomerId === mcc.mccCustomerId
                        ? t("Carregando...")
                        : t("Listar clientes vinculados")}
                    </button>
                    <button
                      type="button"
                      className={botao}
                      disabled={ocupado}
                      onClick={() => setModoForm(mcc)}
                    >
                      {t("Reconectar MCC")}
                    </button>
                    <button
                      type="button"
                      className={botao}
                      disabled={ocupado}
                      onClick={() => setMccRemovendo(mcc)}
                    >
                      {t("Remover MCC")}
                    </button>
                  </>
                )}
              </div>
            </article>
          ))}
        </div>
      )}

      {mccRemovendo && (
        <div className="rounded-lg border border-border bg-surface p-4">
          <p className="mb-3 text-sm">
            {t("Remover a autorização da MCC {mcc}? As contas admitidas por esta MCC perderão acesso ao Jalin imediatamente. Conexões individuais serão preservadas.").replace(
              "{mcc}",
              `${mccRemovendo.label} (${formatarCustomerId(mccRemovendo.mccCustomerId)})`,
            )}
          </p>
          <div className="flex flex-wrap gap-2">
            <button type="button" className={botao} disabled={ocupado} onClick={confirmarRemocaoMcc}>
              {t("Confirmar remoção")}
            </button>
            <button type="button" className={botao} disabled={ocupado} onClick={() => setMccRemovendo(null)}>
              {t("Cancelar")}
            </button>
          </div>
        </div>
      )}

      {mccAberta && (
        <div className="grid gap-3 rounded-lg border border-border bg-surface p-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h3 className="text-base font-semibold">
                {t("Clientes vinculados à MCC")} {mccAberta.label} ({formatarCustomerId(mccAberta.mccCustomerId)})
              </h3>
              <p className="text-xs text-muted-foreground">
                {clientes.length} {clientes.length === 1 ? t("cliente encontrado") : t("clientes encontrados")}.{" "}
                {t("Somente as contas marcadas abaixo entrarão no Jalin.")}
              </p>
            </div>
            <div className="flex flex-wrap gap-2">
              <input
                type="search"
                value={busca}
                onChange={(e) => setBusca(e.target.value)}
                placeholder={t("Buscar por nome ou ID...")}
                className={campo}
              />
              <button
                type="button"
                className={botao}
                onClick={() => {
                  const next: Record<string, boolean> = {};
                  for (const cli of clientesFiltrados) {
                    if (!cli.jaAdmitida && cli.status === "ENABLED") next[cli.customerId] = true;
                  }
                  setSelecionadas(next);
                }}
              >
                {t("Selecionar ativos não admitidos")}
              </button>
              <button type="button" className={botao} onClick={() => setSelecionadas({})}>
                {t("Limpar seleção")}
              </button>
            </div>
          </div>

          {clientesFiltrados.length === 0 ? (
            <p className="text-sm text-muted-foreground">
              {t("Nenhum cliente corresponde ao filtro atual.")}
            </p>
          ) : (
            <div className="grid max-h-96 gap-2 overflow-y-auto pr-1">
              {clientesFiltrados.map((cli) => {
                const marcado = Boolean(selecionadas[cli.customerId]);
                return (
                  <label
                    key={cli.customerId}
                    className="flex cursor-pointer flex-wrap items-center justify-between gap-2 rounded border border-border bg-bg px-3 py-2 text-sm"
                  >
                    <span className="flex items-center gap-2">
                      <input
                        type="checkbox"
                        checked={marcado}
                        onChange={(e) =>
                          setSelecionadas((prev) => ({
                            ...prev,
                            [cli.customerId]: e.target.checked,
                          }))
                        }
                      />
                      <span className="font-medium">{cli.descriptiveName}</span>
                      <span className="font-mono text-xs text-muted-foreground">
                        {formatarCustomerId(cli.customerId)}
                      </span>
                    </span>
                    <span className="flex flex-wrap items-center gap-1.5 text-xs">
                      <span className="rounded border border-border px-2 py-0.5 text-muted-foreground">
                        {cli.status}
                      </span>
                      {cli.testAccount && (
                        <span className="rounded border border-border px-2 py-0.5 text-muted-foreground">
                          {t("Teste")}
                        </span>
                      )}
                      {cli.jaAdmitida ? (
                        <span className="rounded border border-border px-2 py-0.5 font-medium text-accent">
                          {t("Já admitida no Jalin")}
                        </span>
                      ) : cli.jaConectada ? (
                        <span className="rounded border border-border px-2 py-0.5 text-muted-foreground">
                          {t("Conectada (aguardando admissão)")}
                        </span>
                      ) : null}
                    </span>
                  </label>
                );
              })}
            </div>
          )}

          <div className="flex flex-wrap items-center justify-between gap-3 border-t border-border pt-3">
            <span className="text-xs text-muted-foreground">
              {idsSelecionados.length}{" "}
              {idsSelecionados.length === 1 ? t("conta selecionada") : t("contas selecionadas")}
            </span>
            <div className="flex flex-wrap gap-2">
              <button
                type="button"
                className={botao}
                disabled={ocupado || idsSelecionados.length === 0}
                onClick={confirmarAdmissaoLote}
              >
                {ocupado
                  ? t("Admitindo...")
                  : `${t("Admitir")} ${idsSelecionados.length} ${idsSelecionados.length === 1 ? t("conta selecionada") : t("contas selecionadas")} ${t("no Jalin")}`}
              </button>
              <button
                type="button"
                className={botao}
                disabled={ocupado}
                onClick={() => {
                  setMccAberta(null);
                  setClientes([]);
                  setSelecionadas({});
                }}
              >
                {t("Fechar lista")}
              </button>
            </div>
          </div>
        </div>
      )}
    </section>
  );
}
