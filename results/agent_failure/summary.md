# Controller failure / agent ablation results

Study: agent-controller-ablation-v1 · model homeosim-web-2.1 · 900 simulated seconds. Failure means the selected controller is unavailable from t=0; the environment equations and physiological processes remain active.

## Matched comparisons

| Disturbance | Disabled controller | Focus-variable IAE (normal → disabled; Δ) | Mean IAE Δ | Disabled-run STL violations | Disabled-run STL unknown |
|---|---|---|---:|---:|---:|
| Low oxygen fault | respiratory | paO2 IAE: 112.4018 → 252.0127 (+139.6109) | -20.2461 | 0 | 2 |
| Exercise | cardiovascular | perfusion IAE: 95.9908 → 29.0167 (-66.9741) | -6.8309 | 0 | 0 |
| Glucose drain | metabolic | glucose IAE: 167.1699 → 425.8463 (+258.6764) | +23.5160 | 0 | 3 |
| Fluid loss | renal | hydration IAE: 195.3027 → 299.6645 (+104.3618) | +12.8619 | 0 | 1 |
| Heat exposure | nervous | temperature IAE: 118.8631 → 270.6977 (+151.8346) | +2.6062 | 2 | 1 |

Mean IAE is a fixed-resting-reference comparison metric. Positive values indicate greater deviation from model resting targets, not clinical harm. STL unknown results are incomplete or lack a valid anchor and are not violations. For full trajectories, extrema, communication, request/grant records and STL margins, see [study_v1.json](study_v1.json).

## Reproduction

From the repository root, reproduce into a new directory with `node web/experiments/agent_failure_study.js results/agent_failure/reproduction_v1`. The script accepts an optional destination and refuses to overwrite any existing output. It runs one all-enabled neutral regression and five matched pairs with deterministic 900-second, 1-second-step configurations.
