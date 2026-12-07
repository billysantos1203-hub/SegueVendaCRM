import { pathToFileURL } from "node:url";

export const CHECKS_OBRIGATORIOS = [
  "verify",
  "invariants",
  "invariants-majors (15)",
  "invariants-majors (17)",
];

const APP_ESPERADO = "github-actions";
const MAX_PAGINAS = 20;

export function avaliarChecksObrigatorios(checkRuns) {
  const doActions = Array.isArray(checkRuns)
    ? checkRuns.filter((run) => run && run.app && run.app.slug === APP_ESPERADO)
    : [];

  const aprovados = [];
  const bloqueios = [];

  for (const nome of CHECKS_OBRIGATORIOS) {
    const correspondentes = doActions
      .filter((run) => run.name === nome)
      .sort((a, b) => Number(b.id ?? 0) - Number(a.id ?? 0));

    const maisRecente = correspondentes[0];
    if (!maisRecente) {
      bloqueios.push({
        nome,
        motivo: "ausente",
        status: null,
        conclusion: null,
        id: null,
      });
      continue;
    }

    if (maisRecente.status !== "completed") {
      bloqueios.push({
        nome,
        motivo: `pendente (${maisRecente.status ?? "desconhecido"})`,
        status: maisRecente.status ?? null,
        conclusion: maisRecente.conclusion ?? null,
        id: maisRecente.id ?? null,
      });
      continue;
    }

    if (maisRecente.conclusion !== "success") {
      bloqueios.push({
        nome,
        motivo: `nao aprovado (${maisRecente.conclusion ?? "sem conclusao"})`,
        status: maisRecente.status,
        conclusion: maisRecente.conclusion ?? null,
        id: maisRecente.id ?? null,
      });
      continue;
    }

    aprovados.push({
      nome,
      status: maisRecente.status,
      conclusion: maisRecente.conclusion,
      id: maisRecente.id ?? null,
    });
  }

  return {
    ok: bloqueios.length === 0,
    aprovados,
    bloqueios,
  };
}

export async function buscarCheckRuns({ apiUrl, repo, sha, token }) {
  const baseUrl = String(apiUrl || "https://api.github.com").replace(/\/+$/, "");
  const headers = {
    Accept: "application/vnd.github+json",
    "X-GitHub-Api-Version": "2022-11-28",
    "User-Agent": "seguevenda-ci-gate",
  };
  if (token) {
    headers.Authorization = `Bearer ${token}`;
  }

  const todos = [];
  for (let pagina = 1; pagina <= MAX_PAGINAS; pagina += 1) {
    const url = `${baseUrl}/repos/${repo}/commits/${sha}/check-runs?per_page=100&page=${pagina}`;
    const resposta = await fetch(url, { headers });
    if (!resposta.ok) {
      const corpo = await resposta.text().catch(() => "");
      throw new Error(
        `Falha ao consultar check-runs em ${url}: HTTP ${resposta.status}${corpo ? ` - ${corpo.slice(0, 200)}` : ""}`,
      );
    }

    const dados = await resposta.json();
    const lote = Array.isArray(dados?.check_runs) ? dados.check_runs : [];
    todos.push(...lote);

    const total = typeof dados?.total_count === "number" ? dados.total_count : null;
    if (lote.length < 100 || (total !== null && todos.length >= total)) {
      break;
    }
  }

  return todos;
}

export async function executarCli(env = process.env) {
  const repo = (env.GITHUB_REPOSITORY || "").trim();
  const sha = (env.TARGET_SHA || env.GITHUB_SHA || "").trim();
  const token = (env.GH_TOKEN || env.GITHUB_TOKEN || "").trim();
  const apiUrl = (env.GITHUB_API_URL || "https://api.github.com").trim();

  if (!/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(repo)) {
    console.error(`::error::GITHUB_REPOSITORY ausente ou inválido: "${repo}"`);
    return 1;
  }

  if (!/^[0-9a-fA-F]{7,40}$/.test(sha)) {
    console.error(`::error::SHA do commit ausente ou inválido: "${sha}"`);
    return 1;
  }

  let checkRuns;
  try {
    checkRuns = await buscarCheckRuns({ apiUrl, repo, sha, token });
  } catch (erro) {
    console.error(`::error::${erro instanceof Error ? erro.message : String(erro)}`);
    return 1;
  }

  const resultado = avaliarChecksObrigatorios(checkRuns);
  console.log(`Conferindo checks obrigatórios do CI no commit ${sha} (${repo}):`);
  for (const item of resultado.aprovados) {
    console.log(`  ✓ ${item.nome}: ${item.status} / ${item.conclusion} (check-run ${item.id ?? "?"})`);
  }
  for (const item of resultado.bloqueios) {
    console.log(`  ✗ ${item.nome}: ${item.motivo} (check-run ${item.id ?? "nenhum"})`);
  }

  if (!resultado.ok) {
    const resumo = resultado.bloqueios.map((b) => `${b.nome}: ${b.motivo}`).join("; ");
    console.error(`::error::Promoção para stable bloqueada — CI obrigatório não aprovado (${resumo}).`);
    return 1;
  }

  console.log(`OK: todos os checks obrigatórios do CI passaram no commit ${sha}.`);
  return 0;
}

const ehEntradaPrincipal =
  typeof process.argv[1] === "string" && import.meta.url === pathToFileURL(process.argv[1]).href;

if (ehEntradaPrincipal) {
  const codigo = await executarCli(process.env);
  process.exit(codigo);
}
