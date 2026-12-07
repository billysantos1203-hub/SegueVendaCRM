import { execFileSync } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import path from "node:path";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

const RAIZ = process.cwd();
const SCRIPT = path.join(RAIZ, "scripts/exigir-ci-no-commit.mjs");
const WORKFLOW = fs.readFileSync(path.join(RAIZ, ".github/workflows/publish-seguevenda.yml"), "utf8");

interface CheckRunMock {
  id: number;
  name: string;
  status: string;
  conclusion: string | null;
  app?: { slug: string } | null;
}

const RESPOSTAS = new Map<string, { status?: number; paginas: CheckRunMock[][] }>();

let servidor: http.Server;
let baseUrl = "";

function rodarGate(sha: string): { codigo: number; saida: string } {
  try {
    const stdout = execFileSync("node", [SCRIPT], {
      cwd: RAIZ,
      encoding: "utf8",
      env: {
        ...process.env,
        GITHUB_REPOSITORY: "billysantos1203-hub/SegueVendaCRM",
        TARGET_SHA: sha,
        GH_TOKEN: "token-teste",
        GITHUB_API_URL: baseUrl,
      },
    });
    return { codigo: 0, saida: stdout };
  } catch (erro) {
    const falha = erro as { status?: number; stdout?: string; stderr?: string };
    return {
      codigo: falha.status ?? 1,
      saida: `${falha.stdout ?? ""}\n${falha.stderr ?? ""}`,
    };
  }
}

beforeAll(async () => {
  servidor = http.createServer((req, res) => {
    const url = new URL(req.url ?? "/", "http://127.0.0.1");
    const m = /^\/repos\/[^/]+\/[^/]+\/commits\/([^/]+)\/check-runs$/.exec(url.pathname);
    if (!m) {
      res.writeHead(404).end("not found");
      return;
    }
    const sha = m[1]!;
    const pagina = Number(url.searchParams.get("page") ?? "1");
    const conf = RESPOSTAS.get(sha);
    if (!conf) {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ total_count: 0, check_runs: [] }));
      return;
    }
    if (conf.status && conf.status >= 400) {
      res.writeHead(conf.status, { "content-type": "application/json" });
      res.end(JSON.stringify({ message: "erro simulado" }));
      return;
    }
    const lote = conf.paginas[pagina - 1] ?? [];
    const total = conf.paginas.reduce((soma, p) => soma + p.length, 0);
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify({ total_count: total, check_runs: lote }));
  });

  await new Promise<void>((resolve) => {
    servidor.listen(0, "127.0.0.1", () => {
      const addr = servidor.address();
      if (!addr || typeof addr === "string") {
        throw new Error("Endereço inválido no servidor HTTP de teste");
      }
      baseUrl = `http://127.0.0.1:${addr.port}`;
      resolve();
    });
  });
});

afterAll(async () => {
  await new Promise<void>((resolve, reject) => {
    servidor.close((err) => (err ? reject(err) : resolve()));
  });
});

function makeRun(
  id: number,
  name: string,
  status = "completed",
  conclusion: string | null = "success",
  slug = "github-actions",
): CheckRunMock {
  return { id, name, status, conclusion, app: { slug } };
}

describe("scripts/exigir-ci-no-commit.mjs", () => {
  it("libera quando verify, invariants e invariants-majors (15 e 17) passaram (inclusive em 2 páginas)", () => {
    const pagina1 = [
      ...Array.from({ length: 98 }, (_, i) => makeRun(i + 1, `outro-${i}`)),
      makeRun(201, "verify"),
      makeRun(202, "invariants"),
    ];
    const pagina2 = [
      makeRun(203, "invariants-majors (15)"),
      makeRun(204, "invariants-majors (17)"),
    ];
    RESPOSTAS.set("1111111111111111111111111111111111111111", { paginas: [pagina1, pagina2] });

    const r = rodarGate("1111111111111111111111111111111111111111");
    expect(r.codigo).toBe(0);
    expect(r.saida).toContain("todos os checks obrigatórios do CI passaram");
  });

  it("bloqueia quando o CI está ausente no commit", () => {
    const r = rodarGate("2222222222222222222222222222222222222222");
    expect(r.codigo).toBe(1);
    expect(r.saida).toContain("verify: ausente");
    expect(r.saida).toContain("invariants-majors (15): ausente");
    expect(r.saida).toContain("invariants-majors (17): ausente");
  });

  it.each(["in_progress", "queued"])("bloqueia quando algum check obrigatório está pendente (%s)", (estado) => {
    const sha = estado === "in_progress"
      ? "3333333333333333333333333333333333333333"
      : "4444444444444444444444444444444444444444";
    RESPOSTAS.set(sha, {
      paginas: [[
        makeRun(1, "verify"),
        makeRun(2, "invariants"),
        makeRun(3, "invariants-majors (15)", estado, null),
        makeRun(4, "invariants-majors (17)"),
      ]],
    });

    const r = rodarGate(sha);
    expect(r.codigo).toBe(1);
    expect(r.saida).toContain(`invariants-majors (15): pendente (${estado})`);
  });

  it.each(["failure", "cancelled", "skipped"])(
    "bloqueia quando algum check obrigatório não terminou em success (%s)",
    (conclusao) => {
      const sha =
        conclusao === "failure"
          ? "5555555555555555555555555555555555555555"
          : conclusao === "cancelled"
            ? "6666666666666666666666666666666666666666"
            : "7777777777777777777777777777777777777777";
      RESPOSTAS.set(sha, {
        paginas: [[
          makeRun(1, "verify"),
          makeRun(2, "invariants"),
          makeRun(3, "invariants-majors (15)"),
          makeRun(4, "invariants-majors (17)", "completed", conclusao),
        ]],
      });

      const r = rodarGate(sha);
      expect(r.codigo).toBe(1);
      expect(r.saida).toContain(`invariants-majors (17): nao aprovado (${conclusao})`);
    },
  );

  it("bloqueia quando invariants está verde mas falta alguma major explícita (PG15/PG17)", () => {
    RESPOSTAS.set("8888888888888888888888888888888888888888", {
      paginas: [[makeRun(1, "verify"), makeRun(2, "invariants"), makeRun(3, "invariants-majors (17)")]],
    });

    const r = rodarGate("8888888888888888888888888888888888888888");
    expect(r.codigo).toBe(1);
    expect(r.saida).toContain("invariants-majors (15): ausente");
  });

  it("usa o check-run mais recente por ID: rerun falho depois de verde bloqueia", () => {
    RESPOSTAS.set("9999999999999999999999999999999999999999", {
      paginas: [[
        makeRun(10, "verify"),
        makeRun(11, "invariants"),
        makeRun(12, "invariants-majors (15)"),
        makeRun(13, "invariants-majors (17)"),
        makeRun(20, "invariants-majors (15)", "completed", "failure"),
      ]],
    });

    const r = rodarGate("9999999999999999999999999999999999999999");
    expect(r.codigo).toBe(1);
    expect(r.saida).toContain("invariants-majors (15): nao aprovado (failure)");
  });

  it("usa o check-run mais recente por ID: rerun verde depois de falho libera", () => {
    RESPOSTAS.set("aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa", {
      paginas: [[
        makeRun(10, "verify", "completed", "failure"),
        makeRun(20, "verify", "completed", "success"),
        makeRun(21, "invariants"),
        makeRun(22, "invariants-majors (15)"),
        makeRun(23, "invariants-majors (17)"),
      ]],
    });

    const r = rodarGate("aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa");
    expect(r.codigo).toBe(0);
  });

  it("ignora check-run de app externo com o mesmo nome", () => {
    RESPOSTAS.set("bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb", {
      paginas: [[
        makeRun(1, "verify", "completed", "success", "terceiro-qualquer"),
        makeRun(2, "invariants"),
        makeRun(3, "invariants-majors (15)"),
        makeRun(4, "invariants-majors (17)"),
      ]],
    });

    const r = rodarGate("bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb");
    expect(r.codigo).toBe(1);
    expect(r.saida).toContain("verify: ausente");
  });

  it("falha fechado quando a API do GitHub devolve erro HTTP 500", () => {
    RESPOSTAS.set("cccccccccccccccccccccccccccccccccccccccc", { status: 500, paginas: [] });
    const r = rodarGate("cccccccccccccccccccccccccccccccccccccccc");
    expect(r.codigo).toBe(1);
    expect(r.saida).toContain("HTTP 500");
  });
});

describe("publish-seguevenda.yml exige CI e promove os digests aprovados", () => {
  it("declara checks: read e roda exigir-ci-no-commit antes de mover stable", () => {
    expect(WORKFLOW).toContain("checks: read");
    const iGate = WORKFLOW.indexOf("node scripts/exigir-ci-no-commit.mjs");
    const iDownload = WORKFLOW.indexOf("uses: actions/download-artifact@v8");
    const iPromote = WORKFLOW.indexOf("docker buildx imagetools create");
    expect(iGate).toBeGreaterThan(-1);
    expect(iDownload).toBeGreaterThan(iGate);
    expect(iPromote).toBeGreaterThan(iDownload);
  });

  it("promove stable exatamente pelo digest baixado dos smoke tests", () => {
    const inicioPromote = WORKFLOW.indexOf("  promover-stable:");
    const fimPromote = WORKFLOW.indexOf("  imagens-amd64-ok:");
    const blocoPromote = WORKFLOW.slice(inicioPromote, fimPromote);
    expect(blocoPromote).toContain("pattern: digest-*");
    expect(blocoPromote).toContain('manifesto_tem_plataforma "${REGISTRY}/${dono}/${img}@${digest}" linux/amd64');
    expect(blocoPromote).toContain('"${REGISTRY}/${dono}/${img}@${digest}"');
    expect(blocoPromote).not.toContain('"${REGISTRY}/${dono}/${img}:${numero}"');
  });

  it("mantem linux/amd64, os 4 serviços, upload do digest após os smoke tests e preview sem promoção", () => {
    expect(WORKFLOW).toContain("platforms: linux/amd64");
    for (const img of ["deskcommcrm", "deskcomm-worker", "deskcomm-scheduler", "deskcomm-voice-agent"]) {
      expect(WORKFLOW).toContain(`- name: ${img}`);
    }
    const iVoiceSonda = WORKFLOW.indexOf("scripts/sonda-voice-agent-na-imagem.sh");
    const iUpload = WORKFLOW.indexOf("uses: actions/upload-artifact@v7");
    expect(iVoiceSonda).toBeGreaterThan(-1);
    expect(iUpload).toBeGreaterThan(iVoiceSonda);
    expect(WORKFLOW).toContain("grep -Eq '^v[0-9]+\\.[0-9]+\\.[0-9]+$'");
  });
});
