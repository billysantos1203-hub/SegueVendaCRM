import { NEUTROS_DE_SAIDA, type MarcaDeSaida } from "@/lib/branding/saida";
import { IDIOMA_PADRAO, type Idioma } from "@/lib/i18n/idiomas";

function escaparHtml(valor: string): string {
  return valor
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

/** Casca já distribuída de convite e acesso: extrair não muda sua identidade.
 * O corpo vem escapado pelo chamador; a marca e o logo são dados, não HTML.
 * Dimensão no atributo mantém o logo contido também no Outlook.
 *
 * `idioma` existe para o `lang` do documento dizer a verdade (#4302): um e-mail
 * escrito em espanhol com `<html lang="pt-BR">` faz o cliente de e-mail escolher
 * hifenização e leitor de tela em português. Sem argumento continua `pt-BR` —
 * é o que garante que nenhum molde antigo mude um byte.
 */
export function estruturaDeEmail(
  marca: MarcaDeSaida,
  conteudo: string,
  idioma: Idioma = IDIOMA_PADRAO,
): string {
  const logo = marca.logoUrl
    ? `<p style="margin:0 0 24px"><img src="${escaparHtml(marca.logoUrl)}" alt="${escaparHtml(marca.nome)}" height="40" style="height:40px;width:auto;max-width:200px;border:0;display:block"></p>`
    : "";
  return `<!doctype html>
<html lang="${idioma}">
<body style="margin:0;padding:0;background:${NEUTROS_DE_SAIDA.fundo};font-family:system-ui,-apple-system,Segoe UI,sans-serif;color:${NEUTROS_DE_SAIDA.texto}">
  <div style="max-width:560px;margin:0 auto;padding:32px 24px">
    ${logo}
${conteudo}
  </div>
</body>
</html>`;
}

/** Cartão transacional compartilhado. A casca antiga permanece para os modelos
 * GoTrue; estes estilos usam tabelas e inline CSS para clientes de e-mail. */
export function estruturaDeEmailEmCartao(
  marca: MarcaDeSaida,
  conteudo: string,
  idioma: Idioma = IDIOMA_PADRAO,
): string {
  const logo = marca.logoUrl
    ? `<div style="margin:0 auto 24px;text-align:center"><span class="sv-logo-box" style="display:inline-block"><img src="${escaparHtml(marca.logoUrl)}" alt="${escaparHtml(marca.nome)}" height="40" style="height:40px;width:auto;max-width:200px;border:0;display:block;margin:0 auto"></span></div>`
    : `<div class="sv-brand-fallback" style="margin:0 auto 24px;text-align:center;font-size:20px;font-weight:700;color:${marca.accent}">${escaparHtml(marca.nome)}</div>`;
  return `<!doctype html>
<html lang="${idioma}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="color-scheme" content="light dark">
<meta name="supported-color-schemes" content="light dark">
<style>
:root{color-scheme:light dark;supported-color-schemes:light dark;}
@media only screen and (max-width:480px){
  .sv-outer-cell{padding:16px 10px !important;}
  .sv-card-cell{padding:24px 20px !important;}
  .sv-title{font-size:21px !important;}
}
@media (prefers-color-scheme:dark){
  .sv-bg{background-color:#0f1413 !important;}
  .sv-card{background-color:#161d1b !important;border-color:#2a3733 !important;}
  .sv-panel{background-color:#1e2825 !important;border-color:#2e3d38 !important;}
  .sv-title,.sv-text,.sv-brand-fallback{color:#f2f5f4 !important;}
  .sv-accent-text{color:#4fd1bc !important;}
  .sv-muted,.sv-link-muted{color:#aeb9b5 !important;}
  .sv-logo-box{background-color:#ffffff !important;border-radius:8px !important;padding:8px 14px !important;display:inline-block !important;}
}
</style>
</head>
<body class="sv-bg" style="margin:0;padding:0;background:${NEUTROS_DE_SAIDA.fundo};font-family:Arial,Helvetica,sans-serif;color:${NEUTROS_DE_SAIDA.texto}">
  <table role="presentation" class="sv-bg" width="100%" cellspacing="0" cellpadding="0" style="background:${NEUTROS_DE_SAIDA.fundo};width:100%"><tr><td align="center" class="sv-outer-cell" style="padding:32px 16px">
    <table role="presentation" class="sv-card" width="560" cellspacing="0" cellpadding="0" style="width:100%;max-width:560px;background:#ffffff;border:1px solid ${NEUTROS_DE_SAIDA.linha};border-radius:12px"><tr><td class="sv-card-cell" style="padding:32px 28px">
      ${logo}
${conteudo}
    </td></tr></table>
  </td></tr></table>
</body>
</html>`;
}

/** Migra mensagens legadas preservando o conteúdo do body e os seus links. */
export function htmlExistenteEmCartao(marca: MarcaDeSaida, html: string, idioma: Idioma): string {
  const conteudo = html.match(/<body\b[^>]*>([\s\S]*?)<\/body>/i)?.[1] ?? html;
  return estruturaDeEmailEmCartao(marca, conteudo, idioma);
}
