/**
 * Capacidades do domínio GOOGLE ADS (piloto carteira BGS) — expostas ao aplicativo
 * externo (ChatGPT via MCP) com exigência de papel `manager` e `apenasHumano`.
 */
import { declararTools } from "./tipos";

export const TOOLS_GOOGLE_ADS = declararTools([
  {
    name: "crm_google_ads_list_accounts",
    category: "read",
    rotulo: "Listar contas autorizadas do Google Ads",
    explicacao:
      "Mostra quais contas de anúncio da empresa estão autorizadas neste servidor para consulta e gerenciamento.",
    oQueToca: "Contas de anúncios Google",
    risco: "seguro",
    pacotes: ["organizar"],
    apenasHumano: true,
  },
  {
    name: "crm_google_ads_get_report",
    category: "read",
    rotulo: "Consultar relatório completo do Google Ads",
    explicacao:
      "Consulta campanhas, grupos, anúncios, palavras-chave, termos pesquisados e ações de conversão em modo somente leitura.",
    oQueToca: "Relatórios de anúncios Google",
    risco: "seguro",
    pacotes: ["organizar"],
    apenasHumano: true,
  },
  {
    name: "crm_google_ads_weekly_proposal",
    category: "read",
    rotulo: "Gerar prévia semanal do Google Ads",
    explicacao:
      "Compara os sete dias completos recentes com a semana anterior e separa termos fora do serviço de termos para revisão.",
    oQueToca: "Otimização semanal do Google Ads",
    risco: "seguro",
    pacotes: ["organizar"],
    apenasHumano: true,
  },
  {
    name: "crm_google_ads_propose_changes",
    category: "write",
    rotulo: "Preparar plano de ajustes no Google Ads",
    explicacao:
      "Monta uma prévia validada com valores atuais, propostos e código de aprovação sem gravar alterações na conta.",
    oQueToca: "Planos de ajuste no Google Ads",
    risco: "atencao",
    pacotes: ["organizar"],
    apenasHumano: true,
  },
  {
    name: "crm_google_ads_execute_plan",
    category: "write",
    rotulo: "Aplicar plano aprovado no Google Ads",
    explicacao:
      "Executa na conta de anúncios um plano previamente aprovado com código exato e confirma depois o que mudou.",
    oQueToca: "Campanhas e termos no Google Ads",
    risco: "critico",
    pacotes: ["organizar"],
    apenasHumano: true,
  },
]);
