# HomeoSim

HomeoSim is an educational, deterministic Multi-Agent Systems simulation of simplified human physiological homeostasis during exercise in the heat. Five organ-system agents (respiratory, cardiovascular, metabolic, renal, nervous) observe the body through noisy, partial sensors and compete for one coupled resource, the blood flow the heart can share. The project compares six coordination modes of increasing capability and checks safety with signal temporal logic (STL).

All model values and equations are illustrative educational-model assumptions. This is not a medical device and makes no clinical claims.

## Research question

When organ-system agents share a limited blood-flow budget during exercise in the heat, how much do communication (shared estimates), negotiation of the budget, planning ahead with safety constraints and reasoning about uncertainty improve safety, compared with organs that act on their own?

## Coordination modes

| Mode | What the agents do |
|---|---|
| Passive | No control (baseline) |
| Independent | Each organ reacts on its own |
| Communicating | Consensus estimation: organs share readings but do not negotiate blood flow |
| Cooperating | Consensus plus hub-based ADMM allocation of the blood budget (server-worker, not peer-to-peer) |
| Predictive | Local model predictive control with STL constraints |
| Knowledge-aware | Predictive control plus an epistemic guard and an information query |

## Run

Requirements: Node.js (version 22 was used). No npm packages are needed.

```
node web/server.js        # or: npm --prefix web start
```

Open <http://127.0.0.1:8080/> over HTTP (file URLs are not supported). The fast modes run live in the browser; the predictive modes play saved runs from `web/v3/demo/`.

```
npm --prefix web test     # full test suite (266 tests)
```

## Repository layout

| Path | Contents |
|---|---|
| `web/` | The application: server, UI, and the engines |
| `web/v3/` | Current engine: environment dynamics, consensus estimation, ADMM allocation, MPC and QP solver, epistemic guard, studies, UI |
| `web/` (other folders) | v2.1 engine reused by v3 (message bus, STL monitor, charts, contracts) and its experiment generators |
| `web/tests/` | Browser-engine test suite (`node --test`) |
| `docs/V3_MODEL_CONTRACT.md` | Source of truth for equations, units, observations, actions and constraints |
| `docs/V3_PROGRESS.md` | Decisions and per-milestone progress log |
| `docs/WEB_MODEL_CONTRACT.md` | v2.1 model contract; also served by the app at `/methods.md` |
| `docs/report/` | LaTeX final report (`main.tex`, `sections/`, `figures/`) |
| `results/v3/` | Saved v3 studies (`study_01`, `study_01_h1b`, `study_01_h1b_diag`) and validation/milestone checks |
| `results/final_experiments/`, `results/agent_failure/`, `results/browser_v2.1_*` | Saved v2.1 engine studies |

## Reproduce the study

All commands run from the repository root. Generators refuse to overwrite saved results.

```
node web/v3/experiments/study.js all --out study_01 --workers 6
node web/v3/experiments/study.js all --preset h1b --out study_01_h1b --workers 6
node web/v3/experiments/study.js all --spec web/v3/experiments/h1b_diag_spec.json --out study_01_h1b_diag
node web/v3/experiments/study.js report --out study_01 --regenerate --h1b study_01_h1b --h1b-diag study_01_h1b_diag
```

Per-run JSON, the aggregate, the generated `summary.md` and the figures are written to `results/v3/<out>/`. Validation runs: `node web/v3/tools/p_check.js` and `p2_check.js`. For a console comparison of the v2.1 engine: `node web/experiments/cli.js conflict 900`.

## Report

`docs/report/main.tex` (sections in `docs/report/sections/`). Build with `tectonic main.tex`, `latexmk -pdf main.tex`, or on Overleaf (pdfLaTeX). Every number in the report is traced to a saved result in the appendix on number provenance.

## Scope and honesty notes

- Randomness uses a seeded PRNG; the same seed reproduces identical output.
- "Distributed" algorithms are described as implemented: ADMM allocation is hub-based, not peer-to-peer.
- Thresholds, gains and parameters are assumptions unless the contract cites a source.
