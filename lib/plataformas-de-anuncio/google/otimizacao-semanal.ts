/**
 * Rotina semanal do piloto Google Ads (BGS):
 * gera relatório comparativo (7d completos vs 7d anteriores),
 * separa claramente:
 *   1) negativas_recomendadas (buscas claramente fora do serviço)
 *   2) termos_para_revisao (gasto sem conversão por si só, termos ambíguos ou sensíveis a política/geografia)
 *   3) propostas_de_otimizacao sustentadas pelos dados
 * e prepara um plano pré-validado aguardando aprovação no chat — nunca aplica sozinho.
 */
import type { SupabaseClient } from "@supabase/supabase-js";

import {
  resolverConexaoAutorizadaPiloto,
  type ConfigEscopoPiloto,
  type DepsTransporteGoogleAds,
} from "./piloto-escopo";
import {
  gerarRelatorioCompletoGoogleAds,
  lerNegativasExistentes,
  type NegativaExistenteGoogle,
  type PalavraChaveGoogle,
  type PeriodoDatas,
  type RelatorioComparativoGoogleAds,
  type TermoPesquisaGoogle,
} from "./piloto-leitura";
import {
  normalizarTextoTermo,
  proporPlanoGoogleAds,
  verificarDuplicatasEConflitosNegativas,
  type MatchTypeGoogle,
  type PlanoPropostoResultado,
} from "./piloto-planos";

export interface SugestaoNegativaSemanal {
  termo: string;
  campanha: string;
  campaign_id: string;
  grupo: string;
  ad_group_id: string;
  cliques: number;
  gasto_brl: number;
  conversoes: number;
  motivo: string;
  correspondencia_proposta: MatchTypeGoogle;
  possiveis_buscas_relevantes_bloqueadas: string;
  duplicata: boolean;
  conflitos_com_positivas: string[];
}

export interface TermoParaRevisaoSemanal {
  termo: string;
  campanha: string;
  campaign_id: string;
  grupo: string;
  ad_group_id: string;
  cliques: number;
  gasto_brl: number;
  conversoes: number;
  motivo_revisao: string;
  correspondencia_condicional: MatchTypeGoogle | null;
  possiveis_buscas_relevantes_bloqueadas: string;
}

export interface PropostaOtimizacaoSemanal {
  titulo: string;
  categoria: "orcamento_lances" | "rastreamento_conversao" | "palavras_chave" | "criativos";
  entidade_afetada: string;
  situacao_atual: string;
  proposta: string;
  dados_de_suporte: Record<string, unknown>;
}

export interface ResultadoRotinaSemanal {
  conta: RelatorioComparativoGoogleAds["conta"];
  periodo_atual: PeriodoDatas;
  periodo_anterior: PeriodoDatas | null;
  acoes_que_compoem_cpa: string[];
  acoes_primarias_sem_conversao: string[];
  resumo_metricas: {
    atual: RelatorioComparativoGoogleAds["atual"]["totais"];
    anterior: RelatorioComparativoGoogleAds["atual"]["totais"] | null;
    comparativo: RelatorioComparativoGoogleAds["comparativo"];
  };
  negativas_recomendadas: SugestaoNegativaSemanal[];
  termos_para_revisao: TermoParaRevisaoSemanal[];
  propostas_de_otimizacao: PropostaOtimizacaoSemanal[];
  plano_sugerido_para_aprovacao: PlanoPropostoResultado | null;
  aguardando_aprovacao_no_chat: true;
  lido_em: string;
}

interface RegraForaDeEscopo {
  padrao: RegExp;
  motivo: string;
  matchType: MatchTypeGoogle;
  risco: string;
}

const REGRAS_FORA_DE_SERVICO: RegraForaDeEscopo[] = [
  {
    padrao: /\b(jurisbrasil|jusbrasil)\b/i,
    motivo: "Portal/plataforma jurídica de terceiros sem intenção de contratar escritório.",
    matchType: "PHRASE",
    risco: "Nenhum relevante; usuário procura o portal.",
  },
  {
    padrao: /\b(ubirajara|fabio toledo|solon tepedino|anna carolina vieira)\b/i,
    motivo: "Busca navegacional por nome próprio de advogado/escritório concorrente.",
    matchType: "PHRASE",
    risco: "Mínimo; apenas se o nome coincidir com logradouro.",
  },
  {
    padrao: /\b(mpt|ministerio do trabalho|defensoria)\b/i,
    motivo: "Busca por órgão público ou assistência estatal gratuita, não advocacia privada.",
    matchType: "PHRASE",
    risco: "Baixo; pode bloquear consultas mistas como 'advogado para ir ao ministério do trabalho'.",
  },
  {
    padrao: /\b(denuncia anonima|consultar cat|antecipacao de processo)\b/i,
    motivo: "Demanda administrativa/financeira fora da captação trabalhista privada.",
    matchType: "PHRASE",
    risco: "Mínimo; preserva buscas de ação trabalhista e acidente de trabalho.",
  },
  {
    padrao: /\b(agressao fisica|criminal|penal|divorcio|imobiliario|inventario|pensao alimenticia)\b/i,
    motivo: "Área jurídica distinta da atuação trabalhista do anunciante.",
    matchType: "PHRASE",
    risco: "Baixo; apenas casos raros mistos (ex.: agressão física dentro do trabalho).",
  },
  {
    padrao: /\b(vaga|estagio|concurso|pdf|modelo de peticao)\b/i,
    motivo: "Busca por emprego ou material acadêmico/profissional, fora da contratação de advogado.",
    matchType: "PHRASE",
    risco: "Mínimo para intenção comercial trabalhista.",
  },
];

const PALAVRAS_SOLTAS_GENERICAS = new Set(["regulamento", "adicionais", "direitos", "trabalhadores"]);

const TERMOS_SENSIVEIS_REVISAO = /\b(gratis|grátis|de graca|de graça|gratuito|processo)\b/i;

export function classificarTermosParaLimpeza(
  termos: TermoPesquisaGoogle[],
  negativasExistentes: NegativaExistenteGoogle[],
  palavrasAtivas: PalavraChaveGoogle[],
): {
  negativas_recomendadas: SugestaoNegativaSemanal[];
  termos_para_revisao: TermoParaRevisaoSemanal[];
} {
  const negativas_recomendadas: SugestaoNegativaSemanal[] = [];
  const termos_para_revisao: TermoParaRevisaoSemanal[] = [];

  for (const t of termos) {
    if (t.status_termo === "EXCLUDED") continue;
    if (t.cliques <= 0 && t.gasto_brl <= 0) continue;

    const norm = normalizarTextoTermo(t.termo);
    const regraClara = REGRAS_FORA_DE_SERVICO.find((r) => r.padrao.test(norm));
    const soltaGenerica = PALAVRAS_SOLTAS_GENERICAS.has(norm);

    if (regraClara || soltaGenerica) {
      const matchType: MatchTypeGoogle = soltaGenerica ? "EXACT" : regraClara!.matchType;
      const motivo = soltaGenerica
        ? "Termo isolado genérico vazado por correspondência ampla sem intenção clara de contratação."
        : regraClara!.motivo;
      const risco = soltaGenerica
        ? "Nenhum em correspondência exata; preserva termos compostos específicos."
        : regraClara!.risco;

      const checagem = verificarDuplicatasEConflitosNegativas(
        {
          type: "add_negative_keywords",
          level: "campaign",
          campaign_id: t.campaign_id,
          negatives: [{ text: t.termo, match_type: matchType }],
        },
        negativasExistentes,
        palavrasAtivas,
      );
      const info = checagem.checks[0];

      negativas_recomendadas.push({
        termo: t.termo,
        campanha: t.campaign_name,
        campaign_id: t.campaign_id,
        grupo: t.ad_group_name,
        ad_group_id: t.ad_group_id,
        cliques: t.cliques,
        gasto_brl: t.gasto_brl,
        conversoes: t.conversoes,
        motivo,
        correspondencia_proposta: matchType,
        possiveis_buscas_relevantes_bloqueadas: risco,
        duplicata: Boolean(info?.duplicate),
        conflitos_com_positivas: (info?.conflicting_positive_keywords ?? []).map((k) => `${k.text} [${k.match_type}]`),
      });
      continue;
    }

    // Regra rígida: gasto sem conversão, por si só, vai para revisão — NUNCA negativa automática.
    if (t.conversoes === 0 && t.gasto_brl > 0) {
      const sensivel = TERMOS_SENSIVEIS_REVISAO.test(norm);
      termos_para_revisao.push({
        termo: t.termo,
        campanha: t.campaign_name,
        campaign_id: t.campaign_id,
        grupo: t.ad_group_name,
        ad_group_id: t.ad_group_id,
        cliques: t.cliques,
        gasto_brl: t.gasto_brl,
        conversoes: t.conversoes,
        motivo_revisao: sensivel
          ? "Termo sensível/ambíguo com gasto sem conversão; requer validação comercial antes de negativar."
          : "Único sinal observado é gasto sem conversão; manter em revisão sem negativar automaticamente.",
        correspondencia_condicional: sensivel ? "EXACT" : null,
        possiveis_buscas_relevantes_bloqueadas: sensivel
          ? "Pode bloquear buscas com intenção comercial válida dependendo do modelo de atendimento."
          : "Termo potencialmente relevante com amostra pequena de cliques.",
      });
    }
  }

  return { negativas_recomendadas, termos_para_revisao };
}

export async function gerarPropostaSemanalGoogleAds(
  deps: {
    admin: SupabaseClient;
    organizationId: string;
    customerId: string;
    actor: Record<string, unknown>;
    actorUserId?: string | null;
    actorApiTokenId?: string | null;
    requestId?: string | null;
    allowlistOverride?: never;
    escopoOverride?: ConfigEscopoPiloto;
    liveExecutionEnabledOverride?: string;
    liveExecutionCustomersOverride?: string;
    transporte?: DepsTransporteGoogleAds;
    stagePlan?: boolean;
    agora?: Date;
  },
): Promise<{ ok: true; dados: ResultadoRotinaSemanal } | { ok: false; erro: string; detalhe: string; status_http: number }> {
  const conexaoRes = await resolverConexaoAutorizadaPiloto(
    deps.admin,
    deps.organizationId,
    deps.customerId,
    deps.escopoOverride,
  );
  if (!conexaoRes.ok) {
    return {
      ok: false,
      erro: conexaoRes.falha,
      detalhe: conexaoRes.detalhe,
      status_http: conexaoRes.falha === "sem_permissao" ? 403 : 422,
    };
  }
  const conexao = conexaoRes.dados;

  const [relRes, negsRes] = await Promise.all([
    gerarRelatorioCompletoGoogleAds(
      conexao,
      { compare_previous: true, limite_termos: 400, agora: deps.agora },
      deps.transporte,
    ),
    lerNegativasExistentes(conexao, deps.transporte),
  ]);
  if (!relRes.ok) return { ok: false, erro: relRes.falha, detalhe: relRes.detalhe, status_http: 422 };
  if (!negsRes.ok) return { ok: false, erro: negsRes.falha, detalhe: negsRes.detalhe, status_http: 422 };

  const rel = relRes.dados;
  const { negativas_recomendadas, termos_para_revisao } = classificarTermosParaLimpeza(
    rel.atual.termos_pesquisa,
    negsRes.dados,
    rel.atual.palavras_chave,
  );

  const propostas_de_otimizacao: PropostaOtimizacaoSemanal[] = [];

  if (rel.atual.acoes_primarias_sem_conversao.length > 0) {
    propostas_de_otimizacao.push({
      titulo: "Verificar ações primárias sem contabilização no período",
      categoria: "rastreamento_conversao",
      entidade_afetada: rel.atual.acoes_primarias_sem_conversao.join(", "),
      situacao_atual: `0 conversões em ${rel.atual.periodo.de}..${rel.atual.periodo.ate}, enquanto 100% do CPA veio de: ${rel.atual.acoes_que_compoem_cpa.join(", ") || "nenhuma"}.`,
      proposta: "Auditar envio/importação de conversões offline ou ajustar ação primária se aplicável.",
      dados_de_suporte: {
        acoes_que_compoem_cpa: rel.atual.acoes_que_compoem_cpa,
        acoes_primarias_sem_conversao: rel.atual.acoes_primarias_sem_conversao,
        conversoes_atual: rel.atual.totais.conversoes,
      },
    });
  }

  for (const camp of rel.atual.campanhas) {
    const ant = rel.anterior?.campanhas.find((c) => c.id === camp.id);
    if (camp.cpa !== null && ant?.cpa !== null && ant?.cpa !== undefined && camp.cpa > ant.cpa * 1.15) {
      propostas_de_otimizacao.push({
        titulo: "Avaliar piora semanal de CPA na campanha",
        categoria: "orcamento_lances",
        entidade_afetada: `${camp.nome} (${camp.id})`,
        situacao_atual: `CPA subiu de ${ant.cpa_formatado} para ${camp.cpa_formatado} com gasto de R$ ${camp.gasto_brl.toFixed(2)}.`,
        proposta: "Revisar termos capturados em correspondência ampla e avaliar ajuste gradual de tCPA ou redistribuição de verba para campanha mais eficiente.",
        dados_de_suporte: {
          campanha_id: camp.id,
          gasto_atual_brl: camp.gasto_brl,
          conversoes_atual: camp.conversoes,
          cpa_atual: camp.cpa,
          cpa_anterior: ant.cpa,
        },
      });
    }
  }

  let plano_sugerido_para_aprovacao: PlanoPropostoResultado | null = null;
  if (deps.stagePlan) {
    const aplicaveisPorCampanha = new Map<string, Array<{ text: string; match_type: MatchTypeGoogle; reason: string; potential_relevant_blocked: string }>>();
    for (const neg of negativas_recomendadas) {
      if (neg.duplicata || neg.conflitos_com_positivas.length > 0) continue;
      const arr = aplicaveisPorCampanha.get(neg.campaign_id) ?? [];
      arr.push({
        text: neg.termo,
        match_type: neg.correspondencia_proposta,
        reason: neg.motivo,
        potential_relevant_blocked: neg.possiveis_buscas_relevantes_bloqueadas,
      });
      aplicaveisPorCampanha.set(neg.campaign_id, arr);
    }

    if (aplicaveisPorCampanha.size > 0) {
      const operations = Array.from(aplicaveisPorCampanha.entries()).map(([campaign_id, negatives]) => ({
        type: "add_negative_keywords" as const,
        level: "campaign" as const,
        campaign_id,
        negatives,
      }));
      const prop = await proporPlanoGoogleAds(
        {
          admin: deps.admin,
          organizationId: deps.organizationId,
          actor: deps.actor,
          actorUserId: deps.actorUserId,
          actorApiTokenId: deps.actorApiTokenId,
          requestId: deps.requestId,
          escopoOverride: deps.escopoOverride,
          liveExecutionEnabledOverride: deps.liveExecutionEnabledOverride,
          liveExecutionCustomersOverride: deps.liveExecutionCustomersOverride,
          transporte: deps.transporte,
          agora: deps.agora,
        },
        {
          customer_id: rel.conta.customer_id,
          kind: "negatives",
          reason: `Limpeza semanal sugerida (${rel.atual.periodo.de}..${rel.atual.periodo.ate}) apenas com buscas claramente fora do serviço.`,
          supporting_data: {
            periodo: rel.atual.periodo,
            negativas_recomendadas_count: negativas_recomendadas.length,
            termos_em_revisao_count: termos_para_revisao.length,
          },
          operations,
        },
      );
      if (prop.ok) {
        plano_sugerido_para_aprovacao = prop.dados;
      }
    }
  }

  return {
    ok: true,
    dados: {
      conta: rel.conta,
      periodo_atual: rel.atual.periodo,
      periodo_anterior: rel.anterior?.periodo ?? null,
      acoes_que_compoem_cpa: rel.atual.acoes_que_compoem_cpa,
      acoes_primarias_sem_conversao: rel.atual.acoes_primarias_sem_conversao,
      resumo_metricas: {
        atual: rel.atual.totais,
        anterior: rel.anterior?.totais ?? null,
        comparativo: rel.comparativo,
      },
      negativas_recomendadas,
      termos_para_revisao,
      propostas_de_otimizacao,
      plano_sugerido_para_aprovacao,
      aguardando_aprovacao_no_chat: true,
      lido_em: rel.lido_em,
    },
  };
}
