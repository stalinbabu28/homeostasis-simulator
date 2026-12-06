# HomeoSim v3: model and interface contract

Status: M1 (2026-11-11); allocation (§7) completed in M4; MPC (§8) completed in M5; epistemic guard (§10) completed in M6; **physiology grounding (milestone P, 2026-11-11): the circulation–heat–fluid path uses literature-based parameters (§2.10, References); respiratory grounding (P2): PaO2, PaCO2 and RR follow textbook respiratory physiology (§2.5a)**. This document is the source of truth for v3 equations, units, observations, actions, constraints and metrics. Code that deviates must update this contract in the same commit (see `CLAUDE.md`).

**Every parameter, gain, threshold and bound in this document is an educational-model assumption.** Since milestone P the circulation–heat–fluid parameters are taken from the literature listed in **References**; each has a source or is labelled "assumption" in the parameter table (§2.10). A sourced value is still used in a reduced-order model, so the model is not validated and makes no clinical claim. Body: 70 kg, age 22, untrained. Numbers in §2.9 and §13.1 are analytical design calculations from the equations below, confirmed by tests (`web/tests/v3_dynamics.test.js`, `v3_engine.test.js`).

**Inherited v2.1, not central:** the glucose and insulin equations, the lactate recovery term, and the safety thresholds T_max and Q_k_min (design assumptions; renal flow falls 20–25 % in exercise, see §2.10). They were not grounded. Exercise still enters G through E, whose meaning is now "fraction of VO2 reserve". (PaO2, PaCO2 and RR were inherited v2.1 until P2 replaced them, §2.5a.)

---

## 1. Scope and non-claims

- v3 is an **educational, reduced-order** model of coupled circulation, oxygen supply, thermoregulation and fluid balance, controlled by five software agents. It is not a clinical, diagnostic or validated physiological model, and nothing in it is a medical recommendation.
- v3 adds an explicit blood-flow budget shared by three flow-owning agents, sensor/process noise, consensus estimation, distributed allocation, MPC with STL constraints and an epistemic guard.
- v3 results are **not numerically comparable to v2.1** (or v2.0, v1, or the Python baseline). Equations, observations and metrics change; v2.1 stays unchanged and runnable in `web/`.
- v3 code lives in `web/v3/`. It imports only the v2.1 modules approved in `docs/V3_PROGRESS.md` (Decisions 2): `communication/bus.js`, `verification/stl.js`, `clamp` from `core/contracts.js`.
- Fixed-resting-reference IAE is **not** a primary v3 metric (§12).

## 2. State, derived quantities and equations

### 2.1 Conventions (kept from v2.1)

- Physics step `dt` = 1 s (default; 0.5 and 0.25 s are allowed diagnostic refinements). A run is a horizon `T_end` in seconds; all times are simulated seconds.
- Unless stated otherwise, rates are in **state units per minute**. Explicit Euler with every right-hand side read from the same pre-step state:
  `x(t+dt) = clamp(x(t) + rate(t)·dt/60 + processNoise, lower, upper)`.
- **Exception (M2 decision, 2026-11-11): first-order lag states** (`qMuscle`, `qSkin`, `qKidney`, `vo2Muscle`, since P `heartRate`, and since P2 `co2` and `paO2`) use the exact zero-order-hold discretization `x(t+dt) = x + (1 − e^(−dt/τ))·(target − x)`, with the target (and τ) evaluated from the pre-step state and held over the step. VO2 uses τ_on when it rises and τ_off when it falls (P). The PaCO2 → PaO2 pair is a cascade of two lags and is stepped with its closed-form exact solution (§2.5a). The agents' internal flow and VO2 models use the same formula.
- Clamps are numerical guardrails, not physiology. Clipped fields are reported per step as in v2.1.
- Disturbance inputs follow v2.1 schedule semantics: half-open `[start,end)` intervals, magnitudes in [0,1], additive overlap.
- Symbols: `E` exercise intensity (schedule input `exercise`; **since P: fraction of VO2 reserve**, VO2_total = VO2_rest + E·(VO2max − VO2_rest)), `E_eff` the lagged metabolic intensity (§2.5), `W` drink, `L` fluid_loss, `F` oxygen_fault, `M` meal, `D` glucose_drain, `Bh` hemoglobin_loss; environment `(A, H, V, O)` = ambient °C, relative humidity, wind proxy, inspired-oxygen ratio.

### 2.2 State variables

| Name | Symbol | Unit | Rest / initial | Bounds | Status vs v2.1 |
| --- | --- | --- | --- | --- | --- |
| `paO2` | P | mmHg | 95 | [30, 140] | **P2: exact lag (τ_O2 10 s) toward the alveolar-gas-equation value** (§2.5a) |
| `co2` | C (PaCO2) | mmHg | 40 | [20, 80] | **P2: exact lag (τ_CO2 90 s) toward the alveolar-ventilation-equation value** (§2.5a) |
| `heartRate` | R | bpm | 72 (P: resting HR_target of the initial state, decision D5) | [40, HRmax = 192.6] | **P: exact lag toward HR_target** (§2.5) |
| `glucose` | G | mg/dL | 92 | [35, 250] | kept (inherited v2.1, not central) |
| `insulinEffect` | I | relative | 0 | [0, 1] | kept (inherited v2.1, not central) |
| `temperature` | T | °C | 37 | [33, 42] | **equation replaced** (§2.6) |
| `lactate` | l | mmol/L | 1 | [0.3, 12] | **deficit term replaced** (§2.5); recovery term inherited v2.1, not central |
| `hemoglobin` | Hb_state | g/dL | 14 | [5, 20] | kept (hemoglobin-loss event); P: concentration Hb = Hb_state·BV0/BV is derived |
| `waterDeficit` | W | L | 0 | [−10, 25] (↔ BV ∈ [2.5, 6] L) | **P: replaces the `bloodVolume` state** (§2.7); BV is derived |
| `qMuscle` | Q_m | L/min | 1.0 (approx. textbook resting value) | [0, 20] (P, D4) | **new** (§2.4) |
| `qSkin` | Q_s | L/min | 0.4 (approx. textbook resting value) | [0, 4] | **new** |
| `qKidney` | Q_k | L/min | 1.1 (approx. textbook resting value) | [0, 1.5] | **new** |
| `vo2Muscle` | VO2 | mL O2/min | 50 | [0, 3000] (P) | **new (M2)**: first-order VO2 kinetics, P: τ_on 35 s / τ_off 50 s (§2.5) |

Removed from the v3 state:
- `perfusion` (F_p). Its roles (circulatory capacity, oxygen delivery to the lactate deficit, the cardiovascular observation) are taken over by CO, the explicit flows and g_O2. A display-only derived `perfusionIndex = CO/CO0` is provided; no equation or agent uses it.
- `hydration` as a state. It becomes derived (§2.3).
- `respiratoryRate` as a state (P2). RR is a derived display quantity (§2.5a), "display only, not used by any agent or metric".
- `bloodVolume` as a state (P). It becomes derived from the water deficit, BV = BV0 − 0.10·W (§2.7). The trace column `bloodVolume` and the observation `hydration = BV/BV0` keep their meaning.

### 2.3 Derived quantities

| Name | Definition | Unit | Rest value |
| --- | --- | --- | --- |
| `bloodVolume` BV | `BV0 − 0.10·W`, BV0 = 5.0 L (P) | L | 5.0 |
| `hydration` h | `BV / BV0` | relative (v2.1 scale) | 1.0 |
| `waterDeficitPct` | `100·W/70` (P) | % body mass | 0 |
| `hbConc` Hb | `Hb_state·BV0/BV` (P, hemoconcentration) | g/dL | 14 |
| `spo2` | `100·S(P)`, `S(P) = 1/(1+(26.8/P)^2.7)` (v2.1) | % | 96.82 |
| `caO2` CaO2 | `10·(1.34·Hb·S(P) + 0.003·P)` with the concentrated Hb (P) | mL O2 / L blood | 184.49 |
| `Eeff` E_eff | `clamp((VO2_muscle − 50)/k_ex, 0, 1)` (P, lagged metabolic intensity) | – | 0 |
| `strokeVolume` SV | `clamp(SV0·(BV/BV0)^α·(1 + 0.35·min(1, E_eff/0.45))·(1 + a_sv·c), 20, 140)` (P) | mL | 70 |
| `cardiacOutput` CO | `R·SV/1000` | L/min | 5.04 |
| `qOther` Q_other | `0.75 + 0.05·CO + 1.25·(1 − 0.6·E_eff)` (P: brain, coronary, splanchnic) | L/min | 2.252 |
| `budget` B | `CO − Q_other` | L/min | 2.788 |
| `qResidual` | `B − Σ_i Q_i^phys` (P, decision D2: the "other" bed, nominal 0.25 L/min) | L/min | 0.288 |
| `vo2Target` | `VO2_base + k_ex·E`, k_ex = 2337.5 (steady-state muscle VO2; the `vo2Muscle` **state** lags it, §2.5) | mL O2/min | 50 |
| `vo2Total` | `0.25 + 2.75·E` (P, steady state) | L/min | 0.25 |
| `heartRateTarget` | §2.5 (P) | bpm | 72 |
| `gO2` g_O2 | `Q_m^phys·CaO2·E_max − VO2_muscle` | mL O2/min | 88.37 |
| `vco2` | `RER(E)·VO2_total(E)·1000` (P2) | mL/min | 200 |
| `alveolarVentilation` VA | `VA_rest + v·(VA_max − VA_rest)` (P2) | L/min | 4.315 |
| `minuteVentilation` VE | `VA/(1 − VD/VT(E))` (P2) | L/min | 6.16 |
| `veVco2` | `VE/(VCO2/1000)` (P2, validation only) | – | 30.8 |
| `respiratoryRate` RR | `VE/VT`, `VT = 0.5 + 2.0·v` L (P2; **display only, not used by any agent or metric**) | /min | 12.33 |
| `perfusionIndex` | `CO/CO0`, CO0 = 5.04 L/min | relative | 1.0 (display only) |
| `budgetMargin` | `B − Σ_i Q_i^cmd` (§2.4) | L/min | 0.288 |

Hydration mapping: v2.1 hydration target 1.0, tolerance 0.04, bounds [0.5, 1.2] correspond to BV = 5.0 L, ±0.2 L, [2.5, 6.0] L. **At rest the regional flows sum to CO** (P): Q_m + Q_s + Q_k + Q_other + Q_residual = 1.0 + 0.4 + 1.1 + 2.252 + 0.288 = 5.04 L/min. CaO2 at rest is 184.5 mL/L, not the textbook ~200 mL/L, because v2.1 uses Hb = 14 g/dL (textbook ~200 assumes Hb ≈ 15). v3 keeps the v2.1 formula.

### 2.4 Blood flows, budget and physical fallback

Flow-owning agents: `cardiovascular` → muscle (m), `nervous` → skin (s), `renal` → kidney (k). Index set `F = {m, s, k}`.

Three kinds of flow:
1. **Commanded** `Q_i^cmd`: output of the allocator (§7), held constant between allocation instants (every 5 s).
2. **Flow state** `Q_i`: first-order lag toward the commanded value:
   `dQ_i/dt = (Q_i^cmd − Q_i)/τ_Q` [L/min per min], with τ_Q = 10 s (i.e. 6 min⁻¹). Discretized exactly: `Q_i ← Q_i + (1 − e^(−dt/τ_Q))·(Q_i^cmd − Q_i)` (§2.1).
3. **Physical (effective)** `Q_i^phys = fallback(Q, B)`: the flows the physics uses, which always satisfy `Σ_i Q_i^phys ≤ B`.

Fallback (applied every physics step, from the pre-step state):
```text
q_min = {m: 0.3, s: 0.1, k: 0.3} L/min       # physical floors (assumption)
if Σ Q_i ≤ B:                Q_i^phys = Q_i
elif Σ q_min_i ≤ B:          θ = (B − Σ q_min) / Σ (Q_i − q_min_i)          # scale above floors
                             Q_i^phys = q_min_i + θ·(Q_i − q_min_i)
else:                        Q_i^phys = q_min_i · B / Σ q_min                # floors scaled
```
(If some `Q_i < q_min_i`, that term uses `max(0, Q_i − q_min_i)` and `Q_i^phys = Q_i`.) **M2 clarification:** `B` is replaced by `max(0, B)` in the fallback so that floors are never scaled to negative flows (B < 0 is possible only at extreme HR/BV bounds). The fallback is a reduced-order stand-in for the circulation physically distributing whatever output exists. Fallback activation time is recorded (§12).

- **Q_other (P)** = `0.75 (brain) + 0.05·CO (coronary) + 1.25·(1 − 0.6·E_eff) (splanchnic)` L/min, never reduced by the allocator. Resting distribution from standard physiology tables (Guyton & Hall); the exercise reduction of splanchnic flow (−33 to −45 % at 60 % VO2peak in the heat) from the J Appl Physiol study in References. The fourth term of the specified distribution, 0.25 L/min "other" tissue, is the **residual bed** `Q_residual = B − Σ_i Q_i^phys` (decision D2): it receives whatever the controlled flows leave and yields first, so regional flows always sum to CO. **Simplification:** this bed can reach 0, which real tissue cannot. With all four terms fixed the resting margin would be 0.038 L/min, smaller than the hub's 2σ_B ≈ 0.16 L/min, so the σ-margin allocator would squeeze flows at rest. With the residual bed the resting margin is 0.288 L/min.
- B = CO − Q_other = 0.95·CO − 2.0 + 0.75·E_eff.
- **Coupling constraint (S5, coordination):** `Σ_i Q_i^cmd ≤ B(t)`. It concerns the **commanded** flows (§9).
- **Flow overshoot** (lag, separate metric): `ov(t) = max(0, Σ_i Q_i − B(t))` on the flow state. Reported as peak and time integral; **not** an S5 violation.

Flow bounds for requests and allocation (assumption): `q_max = {m: 20, s: 4, k: 1.5}` L/min. **P (D4): q_max,m raised from 12 to 20 L/min.** This is a **bound, not a target**; the value is an assumption consistent with standard physiology texts (e.g. Guyton & Hall: skeletal muscle flow can approach about 20 L/min under maximal vasodilation). At E = 0.62, g_O2 ≥ 0 needs Q_m ≥ 10.84 L/min, and at E = 0.7 12.19 L/min (> 12, so S1 was infeasible by construction with the old bound).

The S3 threshold `Q_k_min` = 0.6 L/min (assumption) is a **specification**, distinct from the physical floor `q_min_k` = 0.3. Allocators may command kidney flow in [0.3, 0.6), which then violates S3.

### 2.5 Cardiovascular, oxygen and lactate

```text
HR_target = clamp(72 + E·(HRmax − 72) + k_T·max(0, T − 37) + k_W·W% + k_c·c, 40, HRmax)   # [bpm], P
R ← R + (1 − e^(−dt/τ_HR))·(HR_target − R)            # exact lag, τ_HR = 60 s (P)
VO2_total = 0.25 + E·(3.0 − 0.25)                      # [L/min] whole body, steady state (E = fraction of VO2 reserve)
VO2_target = 50 + 0.85·1000·(VO2_total − 0.25) = 50 + 2337.5·E   # [mL O2/min] muscle, steady state
VO2 ← VO2 + (1 − e^(−dt/τ))·(VO2_target(E) − VO2)    # state `vo2Muscle`; τ = 35 s rising, 50 s falling (P)
E_eff = clamp((VO2 − 50)/2337.5, 0, 1)                 # lagged metabolic intensity (P, option 1)
SV  = clamp(70·(BV/5.0)^2·(1 + 0.35·min(1, E_eff/0.45))·(1 + 0.2c), 20, 140)   # [mL]
CO  = R·SV/1000                                        # [L/min]
CaO2 = 10·(1.34·Hb·S(P) + 0.003·P),  Hb = Hb_state·BV0/BV   # [mL O2/L]
g_O2 = Q_m^phys·CaO2·0.75 − VO2                        # [mL O2/min], VO2 = state
d    = clip(max(0, −g_O2)/VO2, 0, 1)                   # unmet fraction of muscle O2 demand
l'   = .4·(1 − l) + 1.8·d + .2E                        # v2.1 form; d replaces the v2.1 deficit
```
Parameters and sources: §2.10. With nominal CaO2, E = 0.62 requires Q_m ≥ 10.84 L/min for g_O2 ≥ 0 at steady state (E = 0.7: 12.19 L/min).

**Heart rate (P).** The exercise term uses %HRR ≈ %VO2R (Swain & Leutholtz 1997; later work disputes exact equivalence, §15). HRmax = 208 − 0.7·age = 192.6 bpm (Tanaka 2001). k_T = 8 bpm/°C and k_W = 3 bpm per 1 % body-mass loss are the **low ends** of the literature ranges (8–15 bpm/°C, Mostardi 1974: 7.5–17.5 depending on intensity; 3–5 bpm per %, Montain & Coyle 1992 and the review PMC2838466). The low ends are used to avoid double counting: dehydration also raises T, which the k_T term already counts. k_c = 18 bpm per unit cardiac support is an **assumption** (≈ 12 % of HR at E = 0.62; the old v2.1 coefficient). τ_HR = 60 s (Hunt et al. 2015: ≈ 58 s).

**Nervous action n (P, decision D1): no physiological effect.** The HR equation has no n term, and every agent outputs n = 0. The action key `autonomicDrive` is kept as an inert slot so trace columns and plan messages keep their format. Reasons: the temperature part of the v2.1 law duplicates the sourced k_T term; the low-HR branch (72 − R) never fires once HR lags toward a target ≥ 72; and any remaining gain would add HR with no source.

**VO2 kinetics (P; replaces the M2 τ_VO2 = 30 s).** τ_on = 35 s, τ_off = 50 s for moderate exercise (PMC2290368: on 35 ± 14 s, off 50 ± 13 s). The kinetics still create the onset oxygen deficit that keeps S1 informative (M2 motivation). Heat production (§2.6) and the HR target follow E instantly. Agents do not observe VO2; they know E and the model parameters, and their VO2 models V̂ use the same asymmetric kinetics, so V̂ equals the plant VO2 (noise-free state).

**Lagged metabolic intensity E_eff (P, option 1; assumption).** The SV exercise factor and the splanchnic reduction are driven by E_eff, not by E. Rationale: the exercise SV rise is largely venous return via the muscle pump, and splanchnic vasoconstriction follows the sympathetic/metabolic state, so neither changes instantaneously when the motor command stops; cardiac output declines gradually after exercise. With E directly, B fell by about 5 L/min in one second at exercise offset (exercise_only, R1), the lagged flow states were squeezed by the fallback, and S1 and the factivity of K(p) were violated for ≈ 18 s regardless of the controller. Agents compute E_eff from their exact V̂.

P2 replaced the v2.1 PaO2, PaCO2 and RR equations (§2.5a; RR is no longer a state). Only the glucose, insulin and Hb_state dynamics remain inherited from v2.1, unchanged (see `docs/WEB_MODEL_CONTRACT.md`, "Complete environment equations"); exercise still enters them through `E`. The lactate recovery term is also the v2.1 form, with the v3 deficit d (above).

### 2.5a Respiration (P2)

Textbook respiratory physiology (West, Respiratory Physiology; Guyton & Hall), coupled to the P VO2:
```text
RER     = 0.80 + 0.20·E                                    # rest value textbook; linear rise = assumption
VCO2    = RER·VO2_total(E)·1000                            # [mL/min], follows E directly (rest 200)
VA      = VA_rest + v·(VA_max − VA_rest)                   # [L/min], v = respiratory action ∈ [0, 1]
PaCO2_eq = clamp(0.863·VCO2/VA, 20, 80)                    # alveolar ventilation equation [mmHg]
PAO2    = FiO2·O·(760 − 47) − PaCO2/RER                    # alveolar gas equation, FiO2 = 0.21, O = inspired-oxygen ratio
PaO2_eq = PAO2 − AaG,  AaG = AaG_rest + 7.5·E + 28.6·F     # [mmHg]; F = oxygen_fault
PaCO2 → PaCO2_eq   (exact lag, τ_CO2 = 90 s)
PaO2  → PaO2_eq(PaCO2(t))   (exact lag, τ_O2 = 10 s; the pair is a cascade, stepped exactly, below)
VE = VA/(1 − VD/VT),  VD/VT = 0.30 − 0.10·min(1, E/0.5);  RR = VE/(0.5 + 2.0·v)   # display only
```
| Parameter | Value | Source |
| --- | --- | --- |
| FiO2, P_atm, P_H2O | 0.21, 760, 47 mmHg | textbook (West; Guyton & Hall) |
| alveolar ventilation constant | 0.863 | textbook (West) |
| RER | 0.80 at rest → 1.00 at E = 1 | rest textbook; linear rise assumption |
| VA_rest | 0.863·200/40 = 4.315 L/min | textbook ≈ 4.3 (P2-a: set so that rest PaCO2 = 40 exactly) |
| AaG_rest | 0.21·713 − 40/0.8 − 95 = 4.73 mmHg | textbook ≈ 5 (P2-a: set so that rest PaO2 = 95 exactly) |
| AaG rise | +7.5 mmHg per unit E (≈ 12.5 at E = 1) | textbook range 10–15 at heavy exercise; exact rise assumption |
| VA_max | 80 L/min (VE ≈ 100 L/min at VD/VT 0.2) | assumption (untrained maximal ventilation) |
| τ_CO2, τ_O2 | 90 s, 10 s | assumptions (τ_CO2 stands for the body CO2 stores) |
| VD/VT | 0.30 at rest → 0.20 at E ≥ 0.5 | assumption (validation/display only) |
| VT | 0.5 + 2.0·v L | assumption (RR display only) |

- **Rest:** PaCO2 = 40 and PaO2 = 95 exactly (continuity with v2.1, NOMINAL_CAO2 unchanged). In code, PaCO2_eq is evaluated as 40·(VCO2/200)·(VA_rest/VA), which is algebraically identical to 0.863·VCO2/VA (VA_rest = 0.863·200/40) and exact at rest in floating point.
- **Exercise check:** at E = 0.62, VCO2 = 1806.4 mL/min, so holding PaCO2 = 40 needs VA = 38.97 L/min, i.e. v = 0.458 < 1.
- **Exact cascade step.** With E, v, O and F held over the step, c(t) = c∞ + (c0 − c∞)e^(−t/τ_C), and PaO2 obeys p' = (p∞ − d·e^(−t/τ_C) − p)/τ_O with p∞ = PaO2_eq(c∞), d = (c0 − c∞)/RER. So p(h) = p∞ + K·e^(−h/τ_C) + (p0 − p∞ − K)·e^(−h/τ_O), K = −d·τ_C/(τ_C − τ_O). Holding the pre-step PaCO2 in the PaO2 target instead failed the integrator check (1.19 mmHg vs 0.5) in unregulated R0 runs, where PaCO2 rises ≈ 4 mmHg/s.
- **PaCO2 target clamp.** The target is clamped to the state bounds [20, 80] mmHg (numerical guardrail moved into the target, as for the HR target). It binds only without a ventilatory response (R0), where 0.863·VCO2/VA_rest reaches ≈ 400 mmHg during exercise.
- **Oxygen-fault mapping** (event names kept): `oxygen_fault` F adds 28.6·F mmHg to AaG (= v2.1's steady PaO2 drop at F = 1, 10/0.35); environment O scales FiO2. **low_oxygen (O = 0.82) now lowers the steady PaO2 to 68.0 mmHg (−27 mmHg), while v2.1 lowered it to 82.1 mmHg (−12.9 mmHg).**
- The respiratory agent's action v keeps its name and bounds; its meaning is now the fraction of the alveolar-ventilation range (§5.2).

### 2.6 Temperature

Computed in SI units and converted to °C/min:
```text
T'      = 60·(H_prod − H_loss)/C_body                         # [°C/min]
M(E)    = VO2_total(E)·20 900/60                              # [W] metabolic rate (20.9 kJ per L O2)
H_prod  = M_rest + (1 − GE)·(M(E) − M_rest),  M_rest = M(0) = 87.08 W   # [W] efficiency on the exercise increment only
H_loss  = k_skin·Q_s^phys·(T − A) + sweat[L/min]·1000·2426·eff(RH)·φ_skin/60   # [W]
φ_skin  = min(1, Q_s^phys / Q_skin_sat)
eff(RH) = clamp(0.9 − 0.8·(RH − 0.2), 0.5, 0.9)                # evaporated fraction of sweat
```
(P) This replaces k_heat, H_base, k_sweat and the v2.1 η. The wind proxy V no longer enters the thermal equation. Implied resting heat production is **87.08 W** (previously 80 W); at E = 0.62 it is 562.2 W (previously 204 W with the old k_heat). k_skin is re-derived from the resting balance at 22 °C, Q_s = 0.4: k_skin = 87.08/(0.4·15) = 14.514 W/((L/min)·K). Parameters and sources: §2.10.

**Skin-perfusion coupling (`φ_skin`), educational assumption.** Sweat evaporates at the skin, but the heat it removes must first be carried from the core to the skin, and that transport is done mainly by skin blood flow. If skin perfusion is low, the skin cools while the core stays hot, so evaporative cooling of the **core** is limited by skin perfusion. `φ_skin` represents this as a saturating linear factor. It is a deliberate reduced-order simplification; v3 has no separate skin-temperature state.

v2.1 controls `cooling` (k) and `warming` (w) and the `heat` schedule event do not exist in v3. Schedule validation must reject `heat` and `agent_impairment`.

### 2.7 Blood volume and fluids

```text
W'    = sweat + urine − drink − drink0 + L·k_loss                     # [L/min], state `waterDeficit` (P)
drink = Wd·k_drink + f·sweat                                          # [L/min]; Wd = `drink` event, f = `drink_sweat_fraction` event
urine = u0·(Q_k^phys / Q_k0)·(1 − ret)                                # [L/min]
BV    = BV0 − 0.10·W                                                  # [L], DERIVED (P)
```
(P) Blood volume is derived: plasma ≈ 10 % of a sweat-induced water loss (Nose et al., as summarised in the sweat/plasma review literature; **citation details: verify**). This replaces f_plasma = 0.2 and the BV state. Renal retention acts only through urine. `fluid_loss` events add to W. The new event type `drink_sweat_fraction` (magnitude f ∈ [0, 1]) drinks f·sweat ("fraction of sweat replaced"). The old headline's dehydrated start is W0 = 4.0 L (BV = 4.6 L, 5.7 % body mass).

| Parameter | Value | Unit | Note |
| --- | --- | --- | --- |
| u0 | 0.001 | L/min | ≈ 1.4 L/day; approx. textbook resting urine rate (kept) |
| Q_k0 | 1.1 | L/min | resting kidney flow |
| drink0 | 0.001 | L/min | basal intake = u0, so neutral rest is an equilibrium |
| k_drink | 0.02 | L/min per unit Wd | scale for the v2.1 `drink` event (assumption, kept) |
| k_loss | 0.02 | L/min per unit L | scale for the v2.1 `fluid_loss` event (assumption, kept) |
| plasma fraction | 0.10 | – | Nose et al. (verify) |
| ret bounds | [0, 0.9] | – | renal retention action |

### 2.8 Environment presets

v2.1 presets are reused unchanged (`temperate` = (22, .45, .2, 1) is thermoneutral). v3 adds:

| Preset | A (°C) | H | V | O | η |
| --- | --- | --- | --- | --- | --- |
| `hot_35` | 35 | 0.45 | 0.2 | 1 | 1.0 (v2.1 η; P: eff(0.45) = 0.70) |
| `hot_33_rh50` (P) | 33 | 0.50 | 0.2 | 1 | eff(0.50) = 0.66; Montain & Coyle 1992 conditions |

### 2.9 Equilibrium and design checks (analytical; tested)

P values (the M1–M6 values are superseded; they used the pre-grounding parameters). Tests: `web/tests/v3_dynamics.test.js`, `v3_engine.test.js`.
- **Neutral rest** (temperate 22 °C, W = 0, flows at the resting shares, all actions 0, `Q^cmd` = resting shares): every rate is exactly zero (VO2 = 50 = VO2_target(0), HR = 72 = HR_target, T' = 0 by the k_skin derivation, W' = u0 − drink0 = 0). B = 2.788 ≥ 2.5 = Σ resting flows; resting margin 0.288 L/min.
- **Thermal check** (unregulated: sweat = 0, Q_s = 0.4, E = 0.62, A = 33 °C, 1800 s, T(0) = 37): ΔT = 3.88 °C (linear ODE, matched by the Euler recursion). Heat-only at rest, 35 °C: ΔT = 0.543 °C over 1800 s. The M1 1–2 °C design target no longer applies: the grounded exercise heat (562 W at E = 0.62) is about 2.8 × the old k_heat value, and thermoregulation (sweat and skin flow) is now required to keep T below 39 °C.
- **Cooling capacity:** maximum evaporative cooling is 0.025·40 433·eff·φ_skin W: 667 W at 50 % RH and 708 W at 45 % RH with Q_s ≥ 1.5, but 178 W (50 % RH) with Q_s = 0.4.
- **Budget, headline_mc (W = 0, E_eff = 0.62 at steady state):** HR_target = 146.77 bpm (c = 0, T = 37, W = 0) and 164.77 bpm (c = 1). B = 11.64 L/min (c = 0) and 16.22 L/min (c = 1). Muscle needs 10.84 L/min for g_O2 ≥ 0, S3 needs Q_k ≥ 0.6, and skin wants up to 1.5.
- **Budget, old headline (W0 = 4.0 L, BV = 4.6):** HR(0) = 72 + 3·5.71 = 89.14 bpm (decision D5) and B(0) = 3.017 L/min ≥ 2.5.
- **Passive R0 runs (closed form; audit cleanup).** With sweat 0, c 0, resting flow shares and W constant, T is a linear Euler recursion with T_eq = A + H(E)/(0.4·k_skin), and HR is the exact lag driven by it. `exercise_only` (22 °C): peak HR 186.27 bpm and peak CO 17.602 L/min, both at t = 2100 s (SV factor 1.35). Old headline (35 °C, W0 = 4 L): passive peak T 41.610 °C at T_end = 2700 s (T keeps rising in recovery toward the resting T_eq ≈ 50 °C). Test: `v3_engine.test.js`, "sanity ranges from the contract".
- **CO per VO2 (validation, §13):** at E = 0.62, c = 0, T = 37, W = 0: ΔCO/ΔVO2 = (13.87 − 5.04)/1.705 = 5.18 L/L (literature 5–6).

### 2.10 Parameter table (P)

Every parameter of the circulation–heat–fluid path, with its source (References) or "assumption".

| Parameter | Value | Unit | Source |
| --- | --- | --- | --- |
| body mass, age | 70, 22 (untrained) | kg, y | scenario definition (assumption) |
| HR_rest | 72 | bpm | assumption (v2.1 resting value) |
| HRmax | 208 − 0.7·age = 192.6 | bpm | Tanaka 2001 |
| exercise HR term | E·(HRmax − HR_rest), %HRR ≈ %VO2R | bpm | Swain & Leutholtz 1997 (exact equivalence disputed, §15) |
| k_T | 8 (low end of 8–15) | bpm/°C | Mostardi 1974 (7.5–17.5 bpm/°C by intensity) |
| k_W | 3 (low end of 3–5) | bpm per 1 % body-mass loss | Montain & Coyle 1992; review PMC2838466 |
| k_c | 18 | bpm per unit c | assumption (≈ 12 % of HR at E = 0.62) |
| τ_HR | 60 | s | Hunt et al. 2015 (≈ 58 s) |
| VO2_rest, VO2max | 0.25, 3.0 | L/min | IntechOpen review doi:10.5772/intechopen.103908 (rest ≈ 0.25; max 3.0–3.5) |
| muscle share of the exercise VO2 increment | 0.85 | – | assumption |
| VO2_base (resting muscle VO2) | 50 | mL/min | assumption (kept) |
| τ_on, τ_off (VO2) | 35, 50 | s | PMC2290368 (moderate exercise: 35 ± 14, 50 ± 13 s) |
| E_eff drives SV factor and splanchnic reduction | – | – | assumption (P option 1) |
| energy equivalent of O2 | 20.9 | kJ/L | doi:10.26402/jpp.2023.5.03 |
| gross efficiency GE | 0.20 (range 17–25 %) | – | Moseley & Jeukendrup 2001 |
| C_body | 245 000 | J/K | assumption: 70 kg × body specific heat ≈ 3.5 kJ/(kg·K) (approx. textbook); kept |
| SV0, α | 70 mL, 2 | – | SV0: approx. textbook resting value (Guyton & Hall regional distribution); assumption. Exponent α = 2: assumption |
| SV exercise factor | 1 + 0.35·min(1, E_eff/0.45) | – | Zhou et al. 2001 MSSE 33:1849; Vella & Robergs 2005 BJSM 39:190 (+≈ 35 %, plateau near 40–45 % VO2max in untrained subjects) |
| a_sv | 0.2 | per unit c | assumption |
| SV bounds | [20, 140] | mL | assumption (numerical guardrail) |
| Q_brain, coronary share, Q_splanchnic,0 | 0.75, 0.05·CO, 1.25 | L/min | standard physiology tables (e.g. Guyton & Hall) |
| splanchnic reduction | 1 − 0.6·E_eff | – | "Age alters regional distribution of blood flow during moderate-intensity exercise", J Appl Physiol (splanchnic −33 to −45 %, renal −20 to −25 % at 60 % VO2peak in heat) |
| residual "other" bed | B − ΣQ^phys (nominal 0.25) | L/min | standard physiology tables; residual form = assumption (D2) |
| resting muscle, skin, kidney flows | 1.0, 0.4, 1.1 | L/min | approx. textbook resting values (Guyton & Hall regional distribution); assumption (kept) |
| q_max,m | 20 | L/min | bound; assumption consistent with standard physiology texts (e.g. Guyton & Hall); not a target |
| E_max | 0.75 | – | approx. textbook upper value (kept; assumption) |
| sweatMax | 0.025 (1.5 L/h) | L/min | IOM 1993, Nutritional Needs in Hot Environments (NBK236237), citing Wenger 1988 (unacclimatized) |
| latent heat | 2.426 | kJ/g | standard value used with the sweat equation (Belval & Jay 2018 context) |
| eff(RH) | clamp(0.9 − 0.8·(RH − 0.2), 0.5, 0.9) | – | endpoints Belval & Jay 2018 (≈ 90 % dry, ≈ 50 % humid); linear form = assumption |
| Q_skin_sat, φ_skin form | 1.5 L/min, min(1, Q_s/1.5) | – | assumption (kept) |
| k_skin | 14.514 | W/((L/min)·K) | derived from the resting heat balance at 22 °C (assumption on the form) |
| plasma fraction of water loss | 0.10 | – | Nose et al., as summarised in sweat/plasma review literature (verify) |
| u0, drink0, k_drink, k_loss | 0.001, 0.001, 0.02, 0.02 | L/min | assumption (kept) |
| τ_Q | 10 | s | assumption (kept) |
| T_max, Q_k_min | 39 °C, 0.6 L/min | – | design assumptions (inherited); context: renal flow falls 20–25 % in exercise (J Appl Physiol study above) |
| respiratory parameters (P2) | §2.5a | – | West; Guyton & Hall, or assumption as listed in §2.5a |
| process noise σ_W | 0.005 | L/√s | assumption; = 10 × the previous σ_BV (0.0005), so BV-equivalent noise is unchanged (D3) |

**Parameter overrides (M7 sensitivity study only).** `PARAM_DEFAULTS` in `web/v3/core/contract.js` holds the values above. A Node process may set `globalThis.__HOMEOSIM_PARAM_OVERRIDES__ = {name: number}` **before** the contract module is first imported; `PARAMS = {...PARAM_DEFAULTS, ...overrides}` for that whole process. Only existing top-level numeric parameters may be overridden, with finite positive values. Without overrides `PARAMS` equals `PARAM_DEFAULTS` (tested), so default behaviour is unchanged. Every v3 module (plant and agents) reads the same `PARAMS`, so **a perturbation changes the plant and every agent's internal model together**. The M7 H5 study therefore tests the robustness of the conclusions to parameter assumptions, **not** plant–model mismatch. Each study run records its overrides in `config.paramOverrides`, and the overrides are part of the run's canonical configuration hash, so perturbed runs are never shared with baseline runs. Rule-gain constants that encode a parameter value are not overridden: R1's `skinRequestSpan` (1.1 L/min = Q_skin_sat − Q_s0) keeps its value under a Q_skin_sat perturbation.

## 3. Coupled mechanisms (summary)

| Mechanism | Coupling |
| --- | --- |
| W → BV → SV → CO → B | Dehydration shrinks the flow budget (α = 2; BV = 5 − 0.10·W). |
| W, T → HR → CO → B | Dehydration and heat raise HR (k_W, k_T), which partly offsets the SV loss (P). |
| E → VO2 → E_eff → SV, Q_spl → B | Exercise raises SV and frees splanchnic flow, with VO2 kinetics (P). |
| W → Hb → CaO2 | Hemoconcentration raises CaO2 (P). |
| cardiacSupport c → SV, HR → B | The cardiovascular agent can enlarge the budget. |
| Q_m, CaO2 → g_O2 → lactate | Insufficient muscle flow raises lactate via `d`. |
| Q_s → T (dry + evaporative via φ_skin) | Skin flow competes with muscle flow for B. |
| sweat → T↓, W↑ | Cooling costs body water (and 10 % of it blood volume), which costs budget. |
| Q_k, ret → urine → BV | Renal flow and retention trade fluid against S3. |

## 4. Noise

- **PRNG:** `mulberry32` (32-bit state, uniform in [0,1)). **Gaussian:** Box–Muller, `u1` mapped to (0,1] to avoid `log 0`; the second variate is cached.
- **Streams:** two independent generators derived from the run seed `s` (uint32): sensor stream seed `(s + 1·0x9E3779B9) >>> 0`, process stream seed `(s + 2·0x9E3779B9) >>> 0`. Draws are made in a fixed order (agents in order respiratory, cardiovascular, metabolic, renal, nervous; fields in the listed order; process noise W (P; previously BV) then T) and are **always drawn even when σ = 0**, so changing one σ does not shift the others. The same seed must give bit-identical traces.
- **Sensor noise:** additive Gaussian per observation sample, `y = x + σ·N(0,1)`, not clipped.

| Observation | σ | Unit |
| --- | --- | --- |
| paO2 | 1.0 | mmHg |
| co2 | 0.5 | mmHg |
| heartRate | 1.0 | bpm |
| glucose | 2.0 | mg/dL |
| lactate | 0.1 | mmol/L |
| temperature | 0.05 | °C |
| hydration | 0.005 | relative (≈ 25 mL BV) |
| qMuscle | 0.05 | L/min |
| qSkin | 0.03 | L/min |
| qKidney | 0.03 | L/min |

- **Process noise** (Euler–Maruyama, after the Euler update, before clamp): `W += 0.005·√dt·N` [L, dt in s] (P, D3: 10 × the previous σ_BV = 0.0005 L/√s, so the BV-equivalent noise 0.10·σ_W = 0.0005 L/√s is unchanged); `T += 0.001·√dt·N` [°C].
- **Noise-free mode:** all sensor and process σ = 0 (draws still consumed).

## 5. Agents

### 5.1 Common rules

- Agents never read true state. They receive noisy observations, the current exercise intensity `E(t)` (a known exogenous command; no future preview; this models "central command", the feedforward motor drive established in exercise physiology, in simplified form), their own previous actions, fixed known model parameters (including Hb0 = 14 g/dL), messages and consensus estimates.
- **Ambient conditions (M5 decision 1).** The current environment `(A, H, V, O)` (§2.6, §2.8) is a known exogenous input to agents, like `E`, with no future preview. It models skin thermoreception, simplified. Only the R3 MPC agents use it (in their prediction models).
- **No agent observes CO, B or g_O2.** Each flow-owning agent observes only its own flow.
- Observations are sampled at every integer second.
- Decision rate: rule-based agents (R1, R2) decide every 1 s. MPC agents (R3–R5) decide every Δ = 5 s and hold actions in between. Allocation runs every 5 s (commanded flows held 5 s, as v2.1 grants).
- A flow-owning agent outputs a request `r_i ∈ [q_min_i, q_max_i]` [L/min] and a weight `w_i ∈ [0.1, 10]` (urgency, dimensionless).

### 5.2 Per agent

| Agent | Observations (noisy) | Actions (bounded) | Request | Local derived |
| --- | --- | --- | --- | --- |
| `respiratory` | paO2, co2 | ventilation v ∈ [0,1] (P2: VA = VA_rest + v·(VA_max − VA_rest)) | – | ĈaO2 = 10(1.34·Hb0·S(P̂) + .003P̂) |
| `cardiovascular` | heartRate, qMuscle | cardiacSupport c ∈ [0,1] | r_m, w_m | own c; ADMM hub |
| `metabolic` | glucose, lactate | insulin i, glucagon g ∈ [0,1] | – | – |
| `renal` | hydration (= BV/BV0), qKidney | retention ret ∈ [0, 0.9] | r_k, w_k | B̂V = 5.0·ĥ |
| `nervous` | temperature, heartRate, qSkin | sweat ∈ [0, 0.025] L/min (P); autonomic n: inert slot, always 0 (P, D1) | r_s, w_s | – |

The nervous agent observes heartRate (kept from v2.1; since P its n law is removed, §2.5). HR alone does not reveal CO, B or g_O2.

**Agent-side models (P).** Agents know the model parameters, so their internal models use the P formulas: the VO2 model V̂ with τ_on/τ_off, E_eff = (V̂ − 50)/k_ex, SV(B̂V, c, E_eff) and Q_other(E_eff, CO). No algorithm changed.

### 5.3 Rule-based laws (R1/R2)

Interface (M2; `grant` added in M2):
```text
RuleAgent.decide({obs, E, estimates, inbox, time, grant, dt}) → {actions: {...}, request?: {r, w}}
```
`estimates` is empty in R1 (no consensus) and holds §5.4 estimates in R2. `grant` is the agent's **own** commanded flow currently in effect (the allocation result returned to its owner; null for non-owners). It reveals nothing about other flows or B.

**M2 laws** (implemented in `web/v3/agents/rules.js`; every gain is an educational-model assumption). Belief filter (v2.1, memory on): `b ← b + (1 − e^(−dt/20))·(clip(err, 0, 1) − b)`, decisions every 1 s. Priority→weight map (v2.1): `w(u) = 1 + 9u/(1+u)`.

| Agent | Law |
| --- | --- |
| respiratory | `err = max((95 − P̂)/20, (Ĉ − 40)/5)`; `v = b` (v2.1 law without the peer term). **P2-b scale adjustment: CO2 span 15 → 5 mmHg**, because the plant's ventilation sensitivity changed (the proportional law would settle at ≈ 46 mmHg at E = 0.62 with 15, ≈ 41.7 with 5). Rule-based in every rung. |
| metabolic | `i = clip((Ĝ − 92)/35)` if Ĝ > 92 else 0; `g = clip((92 − Ĝ)/35)` if Ĝ < 92 else 0 (v2.1, unchanged) |
| renal | `err = (1 − ĥ)/0.15`; `ret = min(0.9, b)`; `r_k = 1.1`; `w_k = w(max(0, (0.9 − Q̂_k)/0.3))` |
| nervous | `err = |T̂ − 37|/1.5`; if T̂ > 37: `sweat = sweatMax·b` (P: 0.025), `r_s = 0.4 + 1.1·b`, `w_s = w(b)`; else sweat 0, `r_s = 0.4`, `w_s = 1`; `n = 0` (P, D1) |
| cardiovascular | **Fast-on, slow-off VO2 demand (M2):** internal VO2 model `V̂ ← V̂ + (1 − e^(−dt/τ))·(VO2_target(E_prev) − V̂)` (same kinetics as the plant: P τ = 35 s rising, 50 s falling, exact discretization, driven by the known E; V̂(0) = 50). Demand `D = max(VO2_target(E), V̂)` rises at once at onset and decays at the model pace at offset. `r_m = clip(max(1.0, 1.15·D/(CaO2_0·E_max)), 0.3, 20)` with the known nominal CaO2_0 = 184.49 mL/L (P: steady E = 0.62 → 12.46 L/min). Internal lag model of its own flow: `q_exp ← q_exp + (1 − e^(−dt/τ_Q))·(grant − q_exp)` (exact, same as the plant). Error `e = (q_exp − Q̂_m)/r_prev + max(0, r_prev − grant)/r_prev` (fallback squeeze plus unmet grant). Integral with leak: `c_I ← clip(c_I + (0.02·e − 0.001)·dt)`. `c = clip(0.5·(D − 50)/(0.7·k_ex) + c_I)` (feedforward on the same demand D; equals 0.5·E/0.7 at steady state; P: k_ex = 2337.5). `w_m = w(E/0.7 + 5·max(0, e))` |

**R2 (M3): budget-aware cardiovascular support.** All R2 agents use the R1 laws above, except that the cardiovascular agent also computes
```text
Σr̂    = (ΣR̂_cv − own previous request) + r_m(now)     # consensus sum of requests (§5.4); own part replaced by the current request
c_req = clip( ((((1+m)·Σr̂ + Q_brain + Q_spl(E_eff))/0.95)·1000/R̂ / (SV0·(B̂V_cv/BV0)^α·f_ex(E_eff)) − 1) / a_sv )   # smallest c with B̂(c) ≥ (1+m)·Σr̂ (P)
c     = clip(max(c_R1, c_req))
```
with `B̂(c) = CO − Q_other(E_eff, CO)`, `CO = R̃·SV(B̂V_cv, c, E_eff)/1000` (P: Q_other includes 0.05·CO, hence the 0.95; E_eff from the agent's exact V̂). **R̃ is the agent's filtered HR belief (decision 20, M4 follow-up):** `R̃ ← R̃ + (1 − e^(−dt/20))·(R_obs − R̃)`, the same first-order filter and τ = 20 s as the R1 belief filters, initialised with the first observation. In M3/M4 it was the raw noisy sample, which passed sensor noise straight into c (§15). The raw-sample law can still be selected as a diagnostic (`r2HeartRate: 'raw'`). R̃ is held fixed over the inversion (conservative, because HR rises with c), and m = 0.05 (assumption). The SV clamp [20, 120] mL is ignored in this inversion. If the agent has no BV estimate yet (or never gets one, e.g. on `original_sym`), `c_req` is undefined and `c = c_R1` (R1 behaviour). Code: `budgetSupport` in `web/v3/agents/rules.js`.

R0 (passive): all actions 0 (including n), `r_i` = resting shares, `w_i = 1`.

**Structural limitation of R1 (finding, M2):** the cardiovascular rule agent cannot observe B. It sees a budget shortfall only as a squeeze of its own observed flow, so its integral-with-leak law settles with a residual squeeze (S5 margin < 0). In the headline this happens already before exercise (§13.2).

**Observation of flows (M2 decision B):** the observations `qMuscle`, `qSkin`, `qKidney` are of the **physical** flow `Q^phys` (what a flow sensor would measure), not of the lagged flow state.

### 5.4 Shared quantities for consensus (M3; implemented in `web/v3/estimation/consensus.js`)

| Quantity | Mechanism | Seeded by / contributors | Seed / contribution |
| --- | --- | --- | --- |
| BV [L] | consensus + innovation | renal | 5.0·ĥ |
| CaO2 [mL/L] | consensus + innovation | respiratory | ĈaO2 |
| Q_m [L/min] | consensus + innovation | cardiovascular | observed qMuscle (needed for ĝ_O2, §10) |
| CO [L/min] | consensus + innovation | cardiovascular | R̂·SV(B̂V_cv, c_prev, E_eff)/1000, using its own consensus BV estimate, its own previous c and E_eff from the estimator's VO2 model driven by the known E (P) (no seed until it has a BV estimate) |
| ΣQ (flow in use) [L/min] | dynamic average consensus | all agents | flow owners: own observed physical flow; others 0 |
| ΣR (requested) [L/min] | dynamic average consensus (M3 decision C) | all agents | flow owners: own previous request; others 0 |

Derived: `B̂_i = ĈO_i − Q_other(E_eff, ĈO_i)` (P). `ΣQ + Q_other` equals CO only when the budget is exhausted, so CO is seeded from HR·SV and ΣQ is a separate estimate (M3 decision A).

**Consensus + innovation (M3 decision B; replaces the ratio consensus of M1).** One round per message period (§6), synchronous, from the payloads received through the bus. For agent i and a single-seeder quantity, let `S_i` be the informed contributors: i itself if it has an estimate, plus the neighbours whose payload holds one. Then
```text
mix_i = Σ_{j∈S_i} W_ij x_j / Σ_{j∈S_i} W_ij           (renormalized Metropolis–Hastings weights)
x_i ← (1 − K)·mix_i + K·z_i   (seeder; K = 0.5, assumption)      x_i ← mix_i   (others)
```
An agent with `S_i = ∅` has no estimate (null, σ̂ = ∞). A seeder without an estimate starts at its measurement. Because uninformed agents do not mix, information travels exactly one hop per round. For constant z, `x_i = z` is the unique fixed point in the seeder's component: the error obeys `e ← (I − K e_s e_sᵀ)·W·e`, which is nonnegative, substochastic and irreducible on a connected component, so its spectral radius is < 1. With K = 0 and every agent informed, the update is the pure consensus step `x ← W x`.

**Dynamic average consensus.** `x_i(0) = φ_i(0)`; `x_i(k+1) = Σ_j W_ij x_j(k) + φ_i(k+1) − φ_i(k)`; the estimate is `N·x_i` with N = 5. With zero delay and all messages delivered, `Σ_i x_i = Σ_i φ_i` exactly. A missing neighbour message puts that weight on the agent's own value (mass is then not conserved). On a disconnected graph the estimate is N × the component average, which is wrong (§6).

## 6. Communication

- The v2.1 `MessageBus(delay, ttl)` is reused unchanged: one global delay (default 0 s), TTL 30 s, inbox keeps the latest message per `from:kind`. Message kinds used in v3: `summary`, `consensus`, `admm`, `mpc_plan` (M5), `info_request`, `info_reply`.
- Consensus runs **one round per message period (5 s)** (M0 Decision 4), over undirected graphs (new module `web/v3/estimation/graphs.js`). Node order: respiratory, cardiovascular, metabolic, renal, nervous.

| Topology | Undirected edges | Components |
| --- | --- | --- |
| `original_sym` | resp–cardio, renal–nervous | 3 ({resp, cardio}, {renal, nervous}, {metabolic}) |
| `ring` | resp–cardio, cardio–metabolic, metabolic–renal, renal–nervous, nervous–resp | 1 |
| `full` | all 10 pairs | 1 |

`original_sym` is disconnected. Estimates then converge per component, and some agents never receive some quantities. **This is a reportable result, not a bug.**

**Coupling graph for MPC plans (M5 decision A).** The three MPC agents (cardiovascular, nervous, renal) share the flow-budget constraint (S5), so in the DMPC sense they are coupled. They exchange predicted plans on a separate point-to-point `mpc_plan` channel, all-to-all among the three: 6 messages per decision instant. This coupling graph is distinct from the consensus communication graph above, and it is used regardless of the consensus topology. The engine owns a separate `MessageBus(busDelay, ttl = 30)` for it. `mpc_plan` messages are counted separately from consensus and ADMM messages (§12).

**Consensus messages (M3).** In each round every agent sends one `consensus` message to each neighbour carrying its whole estimate vector (seeded values, their seed times, and the sum-consensus states), so a round costs 2|E| messages (ring 10, full 20, original_sym 4). Rounds run at t mod 5 = 0, from t = 0 through T_end. The estimator owns its own `MessageBus(delay, ttl)` (engine option `busDelay`, default 0). With delay > 0 the latest received payload per neighbour is used until the TTL expires. Mixing weights: Metropolis–Hastings `W_ij = 1/(1 + max(d_i, d_j))`, `W_ii = 1 − Σ_j W_ij` (symmetric, nonnegative, doubly stochastic). Graph diagnostics are λ2 of the Laplacian and the spectral gap `1 − SLEM(W)`, computed with the M2 Jacobi solver (`web/v3/estimation/graphs.js`).

## 7. Allocation interface (M4)

```text
allocate({requests: {m,s,k: r_i}, weights: {w_i}, budget: B_a, qMin, qMax}) → {Q_cmd: {m,s,k}, feasible, iterations, messages}
Problem:  minimize Σ_i w_i (Q_i − r_i)²   s.t.  Σ_i Q_i ≤ B_a,  q_min_i ≤ Q_i ≤ q_max_i
```
If `Σ q_min > B_a`, the problem is infeasible: return the floors scaled to `B_a` (as in §2.4) with `feasible = false`.

1. **Independent** (R1): no coordination. `Q_i^cmd = r_i`. Proportional scaling is done physically by the fallback (§2.4), so S5 measures the lack of coordination.
2. **Centralized (exact)**: KKT water-filling. If `Σ r ≤ B_a`, `Q = r`. Otherwise `Q_i = clip(r_i − λ/(2w_i), q_min_i, r_i)` with λ ≥ 0 chosen so that `Σ Q_i = B_a` (exact breakpoint search). It is the reference for the optimality gap. v2.1 `solveOptimalAllocation` serves as an independent check for 2-flow cases only.
3. **ADMM (sharing form)**, hub = cardiovascular. This is **server–worker, not peer-to-peer.** Workers m (cardio itself), s (nervous), k (renal). With N = 3, ρ = 1.0, x̄ = mean x, warm start from the previous allocation:
   ```text
   x_i ← clip((2w_i r_i + ρ v_i)/(2w_i + ρ), q_min_i, q_max_i),  v_i = x_i − x̄ + z̄ − u
   z̄  ← min(B_a/N, u + x̄)
   u  ← u + x̄ − z̄
   ```
   Stop when the primal residual `‖x − z‖₂ = √N·|x̄ − z̄| ≤ 1e-4` and the dual residual `ρ‖z^{k+1} − z^k‖₂ ≤ 1e-4` L/min, or after 200 iterations. Here `z_i = x_i − x̄ + z̄` are the full consensus variables (Boyd §3.3).
   **M4 change (residuals):** M1 specified `N·|x̄ − z̄|` and `ρN·|Δz̄|`. The reduced dual residual ignores redistribution among the workers at a constant average. In a 1000-instance check it stopped prematurely (one solution 3.4e-3 L/min from the optimum), while the full-vector residuals kept every solution within 1.7e-4 L/min. The full-vector residuals are also what the He–Yuan monotonicity test uses. The budget price is `λ = ρ·u` (stationarity of worker i: `2w_i(x_i − r_i) + ρu = 0`). Requests are bounded to [q_min, q_max] first, as in the centralized benchmark. Infeasible case (`Σ q_min > B_a`): the hub knows the floors (public contract constants), returns the floors scaled to `B_a` with `feasible = false` and does not iterate. Warm start: x and u from the previous feasible call. Code: `web/v3/allocation/admm.js`.
   Final feasibility repair: if `Σ x > B_a`, scale above the floors. Messages: 4 per iteration (hub→nervous, hub→renal, and both replies); the hub's own local step is not counted. Iterations execute synchronously at the allocation instant. The bus delay is **not** applied inside ADMM iterations; this is a documented approximation.

Budget used: independent needs none; centralized benchmark (R5 and the gap reference) uses the same `B_a` as the method being compared; ADMM uses the hub's estimate `B̂_cv`. S5 is always judged against the **true** B.

**Allocator variants and budget sources (M4; `web/v3/allocation/registry.js`):**

| Name | Budget `B_a` | Purpose |
| --- | --- | --- |
| `independent` | none | R1 baseline |
| `centralized_oracle` (alias `centralized`, the M2/M3 name) | true B (evaluated with the new c) | upper benchmark |
| `centralized_estimated` | hub B̂ | same B̂ as ADMM: oracle vs estimated isolates the **estimation cost** |
| `admm` | hub B̂ | estimated vs ADMM isolates the **distribution cost** |

**Hub budget estimate (M4 decision A; P form).** `B̂ = CO − Q_other(E_eff, CO)`, `CO = R_obs · SV(B̂V_cv, c_current, E_eff)/1000` [L/min], E_eff from the hub's exact V̂ (the estimator's copy if the hub agent has none, e.g. R0). R_obs is the cardiovascular agent's observed HR, B̂V_cv its consensus BV estimate, c_current the cardiac support it has just chosen this second, and SV the model's `strokeVolumeOf` (with clamp). This is the same formula as the R2 support law (§5.3). Since decision 20 the support law uses the filtered HR R̃, while the allocator's B̂ keeps the raw observed HR, as specified in M4 decision A; the σ_B derivation below assumes this. It avoids the one-round staleness of the consensus `ĈO − Q_other`, which uses the previous c. `centralized_estimated` and `admm` use exactly this B̂.
**Budget margin switch (decision 19, M4 follow-up).** `budgetMargin: 'none' | 'sigma'`. Default since M6 (decision 32): `'sigma'` for R2–R4 with a B̂-based allocator, otherwise `'none'`. `'none'` remains selectable, and the earlier reproduction runs and tests pass it explicitly. With `'sigma'`, the B̂-based allocators (`centralized_estimated`, `admm`) and, from M5, the MPC budget constraint (§8) use `B_a = B̂ − z·σ_B` with z = 2 (assumption): the hub allocates only what it knows is available. Any other allocator with `'sigma'` is rejected. This is an uncertainty margin in the allocation and is distinct from the S5 numerical tolerance ε_S5 (§9, decision 18), which only affects evaluation. If `B̂ − z·σ_B < Σ q_min`, the call is infeasible and flagged as usual.
**σ_B derivation** (`hubBudgetSigma` in `registry.js`). First-order propagation through `B̂ = 0.95·R·SV(B̂V, c, E_eff)/1000 − Q_brain − Q_spl(E_eff)` (P) with `SV = SV0·(B̂V/BV0)^α·f_ex(E_eff)·(1 + a_sv·c)`:
```text
∂B̂/∂R  = 0.95·SV/1000                [L/min per bpm]
∂B̂/∂BV = 0.95·R·α·SV/(1000·B̂V)      [L/min per L]   (0 when SV is on its clamp [20, 140] mL)
σ_B    = sqrt((∂B̂/∂R · σ_R)² + (∂B̂/∂BV · σ̂_BV)²)   (errors assumed independent)
```
σ_R = 1 bpm is the HR sensor σ (§4). It is a known model constant, as in the consensus seed σ (§10), and the hub uses it whether or not noise is enabled in a run. σ̂_BV is the hub's own consensus σ̂ for BV (§10: seed σ, age drift, neighbour disagreement). c is the hub's own action. **Not included:** drift of B during the 5 s hold, and the HR increase in response to a higher c (conservative). σ_B is an uncalibrated model quantity; its coverage is checked in M6 together with the other σ̂. Each allocation log entry records `budgetHat` (B̂), `sigmaB` and `budgetUsed`.
**Budget unknown (M4 decision B).** While the hub has no BV estimate (the first round on ring; always on `original_sym`), a B̂-based allocator passes the requests through as `independent` does. The call is flagged `budgetKnown: false` and counted in `metrics.allocation.budgetUnknownCalls`.
**Consensus for the hub only (M4 decision C).** A B̂-based allocator under R0/R1 runs the consensus estimator so the hub has B̂V. The R0/R1 agents ignore the estimates, and consensus messages are counted.
**Allocation log.** Each run stores `allocationLog`, one entry per allocation call: `t, budgetTrue, budgetUsed, budgetKnown, feasible, iterations, messages, sumQcmd`. ADMM calls also store `primal, dual, converged, repaired, gap, gapAbs, Jcentral, maxDeviation`, with the reference being centralized on identical inputs.

## 8. MPC interface (M5)

Code: `web/v3/optim/qp.js` (QP solver), `web/v3/control/mpc.js` (condensed linear MPC), `web/v3/control/mpc_agents.js` (R3 agents). **Every weight, penalty, reference and margin in this section is an educational-model assumption** (`MPC_PARAMS`).

- **Timing.** Decision interval Δ = 5 s, horizon H = 12 steps (60 s). MPC agents decide at t mod 5 = 0, in the same tick as and before the allocation, and hold actions and requests in between. Internal models (the cardiovascular VO2 model) update every second; the nervous action n is held at 0 (P, decision D1, §2.5).
- **Agents.** R3 runs MPC for cardiovascular (local states R, Q_m, VO2; decisions c, r_m), nervous (T, Q_s; sweat, r_s) and renal (W (P; previously BV), Q_k; ret, r_k). Respiratory and metabolic keep their M2 rule laws. The planned flow input is the requested commanded flow Q_i^cmd, i.e. the plan assumes grant = request.
- **Operating point (agent information only).** Observed HR, T, and the agent's own observed physical flow (raw noisy samples). BV: the consensus estimate B̂V (renal falls back to 5·ĥ), entered as W = (5 − B̂V)/0.10 (P). **The hub does not observe T, so its operating point holds T = 37** (P, approved): its HR prediction omits the thermal HR term k_T·(T − 37), which is conservative (it underestimates HR and hence B). CaO2: the consensus estimate ĈaO2 (nominal 184.49 if none). VO2: the cardiovascular internal model (§5.3). Ambient conditions: known (§5.1). All other states are held at rest values.
- **Prediction model.** `linearizeStep` of the v3 1 s step map, **without clipping and without the §2.4 fallback** (`{fallback: false}`; M0 decision 5). The local rows and columns are kept, non-local states are held at the operating point, and non-decision inputs are held at the operating point, except known neighbour inputs. The affine model is composed to Δ with the input held: `A_Δ = A^5`, `B_Δ = Σ_j A^j B`, `c_Δ,k = Σ_j A^j d_k`. It is re-linearized at every decision. `E` and the environment are held over the horizon.
- **VO2 row at the kinetics kink (P).** VO2 has τ_on = 35 s rising and τ_off = 50 s falling, so the step map has a kink at VO2 = VO2_target(E). When the operating point is within the central-difference step h = 1e-6·max(1, VO2) of the target (at rest, and in steady exercise once the transient has decayed), the linearized entry A[VO2][VO2] is the average of the two factors, (e^(−1/35) + e^(−1/50))/2, which matches neither branch. The prediction is unaffected: no input enters the VO2 row, and at the kink the operating point is that row's fixed point, so the predicted VO2 stays at VO2_target(E) whatever the A entry. Elsewhere the error is bounded by h. Tested in `web/tests/v3_linearize.test.js` ("linearized v3 step at neutral rest").
- **Neighbour plans** (coupling graph, §6) are known inputs: the nervous plan gives sweat(k) (to renal), r_s(k) and the current n (to cardiovascular), and the renal plan gives r_k(k) (to cardiovascular). They are shifted by the elapsed steps, with the last value held. Plans sent at a decision instant are used at the next one (Jacobi-style, synchronous). Before any plan arrives, the hub uses its consensus `ΣR − ownR` for the others' requests (rest shares if none), and the renal agent uses sweat = 0.
- **QP.** Condensed: variables are the H·2 inputs plus one slack ≥ 0 per soft row. Input boxes are hard: c ∈ [0, 1], r_m ∈ [0.3, 20] (P), sweat ∈ [0, 0.025] (P), **r_s ∈ [0.1, Q_skin_sat = 1.5]** (M5 decision 2), ret ∈ [0, 0.9], r_k ∈ [0.3, 1.5]. A soft row is `(expr − bound)/scale + s ≥ 0` (or ≤ for upper bounds), so slack and dual are in units of the row scale. The slack cost is `linear·s + quad·s²`.

| Row (agent) | Expression, k = 1…H unless stated | Scale m_ref | Slack penalty (linear / quad) |
| --- | --- | --- | --- |
| S1 (cv) | `E_max·ĈaO2·Q_m(k) − VO2(k) ≥ 0` | `max(0.15·VO2(k), 2σ_g)`, `σ_g = E_max·ĈaO2·σ_Qm` (M5 decision 3) | 1e4 / 1e2 |
| S1 margin target (cv) | same expression `≥ m_ref` | same | 1e3 / 10 |
| S5 (cv = hub only, decision B), k = 0…H−1 | `B̂(R(k), c(k)) − r_m(k) − r̂_s(k) − r̂_k(k) ≥ margin`; B̂ linearized at (R_obs, c_prev) with the hub's B̂V; margin = 0, or `2σ_B` with `budgetMargin = 'sigma'` (decision 19) | 1 L/min | 1e2 / 1 |
| S2 (nerv) | `T(k) ≤ T_max = 39` | 2 °C | 1e4 / 1e2 |
| S3 (ren) | `Q_k(k) ≥ Q_k_min = 0.6` | 0.3 L/min | 1e4 / 1e2 |

  **Penalty order (M5, confirmed):** STL safety rows (1e4) > the agent's own margin targets (1e3) > the hub's S5 row (1e2 per L/min). With equal penalties the hub planned r_m exactly at g_O2 = 0, and any ADMM shortfall then violated S1. The S5 row's main effect is on c; the shared budget itself is negotiated by ADMM.
- **Costs** (normalized; weight·((value − ref)/scale)² per step):
  - cardiovascular: c² (1), r_m² (0.1 per (L/min)²); Δc² (0.1), Δr_m² (0.01).
  - nervous: ((T − 37)/0.5)² (10), plus an **S4 terminal-window penalty** ((T − 37)/0.5)² (50) on the last 3 steps; (sweat/0.02)² (1), ((r_s − 0.4)/1.1)² (1); Δ terms 0.1 each on the same scales.
  - renal: ((BV − 5.0)/0.2)² (10), written exactly in the local state W since P: (W/2.0)² (10); ((Q_k − 1.1)/0.3)² (1); (ret/0.9)² (0.01), ((r_k − 1.1)/0.3)² (0.01); Δret (0.01), Δr_k (0.1).
- **Cardiac-support rate limit (M5 decision 4; hard row).** `c(k) − c(k−1) ≥ −δc` per Δ step, with c(−1) = the current c. Derivation: B is affine in c (`∂B/∂c = (1 − 0.05)·R·SV(BV, 0, E_eff)·a_sv/1000` since P, SV clamp aside). After a commanded drop D, a flow state with the exact lag sheds only `(1 − e^(−Δ/τ_Q))·D` in one step of Δ. Requiring that B fall per step by no more than the flows can shed, for a drop equal to the full support range, gives `δc = 1 − e^(−Δ/τ_Q) = 1 − e^(−0.5) ≈ 0.393`, independent of ∂B/∂c. A full 1 → 0 reduction therefore takes ≥ 3 steps (15 s). Increases of c are not limited.
- **Output.** The agent applies the first input. It sends `(r_i, w_i)` to the allocator (ADMM on the hub's B̂, §7, honouring `budgetMargin`) and publishes its planned input sequence on `mpc_plan`. **Weight (decision C):** `w_i = clip(1 + 9u/(1+u), 0.1, 10)` with `u = max_{k=0…H} (1 − margin_k/m_ref)⁺` over the agent's own spec row (cv S1, nerv S2, ren S3). **k = 0 is the current estimated state** (confirmed in M5): the plan assumes grant = request, so an ongoing squeeze of the agent's flow shows up only at k = 0.
- **Solver.** Dense OSQP-style ADMM (Stellato et al. 2020, Alg. 1) with its own Cholesky. Per-row ρ (equality rows × 1e3), relaxation α = 1.6, adaptive ρ, the OSQP termination and infeasibility tests, and warm start from the previous decision. In MPC: eps_abs = 1e-6, eps_rel = 0 (a relative test would include the 1e4 slack prices in ‖q‖ and loosen the dual test), max 4000 iterations. Optional Ruiz equilibration (`scaling`) is implemented and tested but **off by default**: in the M5 time-boxed check it did not reduce total solve time (§15). Solve time is wall-clock, logged per decision, and excluded from determinism checks.
- **Log.** `mpcLog` has one entry per agent and decision: `t, agent, status, iterations, solveMs, r, w, urgency, margin0, activity` (per row group: slack, active by dual/slack, tight, min margin; S4: predicted terminal-window deviation), plus `budgetHat, sigmaB` for the hub. The summary is `metrics.mpc` (§12).

## 9. STL specifications

Evaluated post-run with the v2.1 `evaluateFormula` on traces sampled at every integer second from t = 0 **through t = T_end inclusive**. For the headline, t = 2700 must be present so that S4 at t_e = 2100 is decidable. The same G-specs are MPC constraints (§8).

| Id | Formula | Signal (trace name) | Threshold (assumption) |
| --- | --- | --- | --- |
| S1 muscle O2 safety | `G[0,T_end](gO2 ≥ 0)` | `gO2` (true, from Q_m^phys) | 0 mL/min |
| S2 thermal safety | `G[0,T_end](temperature ≤ T_max)` | `temperature` | T_max = 39.0 °C |
| S3 renal perfusion | `G[0,T_end](qKidney ≥ Q_k_min)` | `qKidneyPhys` | Q_k_min = 0.6 L/min |
| S4 thermal recovery | `F[0,600](temperature ≤ 37.5 ∧ temperature ≥ 36.5)` at t_e | `temperature` | 37 ± 0.5 °C |
| S5 budget | `G[0,T_end](budgetMargin ≥ −ε_S5)` | `budgetMargin = B − ΣQ^cmd` | 0 L/min, with numerical tolerance ε_S5 = 0.01 L/min (from M4 on) |

**S5 tolerance (decision 18, 2026-11-11).** From M4 on, S5 is evaluated as `ΣQ^cmd ≤ B + ε_S5`, ε_S5 = 0.01 L/min, in the STL formula, the violation seconds and the robustness. This is a **numerical tolerance** for float round-off (allocators that command exactly B) and sub-mL/min drift of B during the 5 s allocation hold. It is **not an allocation margin**: allocators still target `ΣQ^cmd ≤ B`, and the MPC S5 constraint (§8) stays `≥ 0`. Results saved before M4 (`results/v3/m2_*`, `results/v3/m3_check`) used ε = 0 and are not rewritten.

S4 applies only to scenarios with exercise (t_e = exercise end). Otherwise it is reported as not applicable.

## 10. Epistemic guard (M6)

- For each quantity x it holds, agent i keeps an estimate `x̂_i` and a standard deviation
  `σ̂_x,i = sqrt(σ_sensor,x² + (κ_x·a_i)² + δ_i²)`, where `a_i` is the age in seconds of the newest seed information reaching i (propagated through consensus as the minimum neighbour age plus the message period), κ_x is an assumed drift rate (κ_Qm = 0.02 L/min/s, κ_CaO2 = 0.2 mL/L/s), and δ_i is i's largest disagreement with a neighbour in its last consensus round. If i has no estimate, σ̂ = ∞.
- **M3 implementation of σ̂.** Ages are carried as seed times: the seeder stamps its measurement time at each round; a mixed value takes the newest seed time among its contributors; `a_i = t − seedTime` and grows between rounds (so it is 5 s per hop at round time). `σ_sensor,x` is the seed's measurement σ at nominal values, from first-order propagation of the §4 sensor σ: BV 0.025 L; CaO2 = |dCaO2/dP|(95 mmHg)·1 mmHg; Q_m 0.05 L/min; CO = CO0·sqrt((1/72)² + (2·0.025/5)²). New assumed drift rates (M3): κ_BV = 0.0005 L/s and κ_CO = 0.02 L/min/s. For the sums ΣQ and ΣR the choice is `σ̂ = N·δ_i` (disagreement only, with no sensor or age term). These σ̂ are not calibrated in M3; the coverage check is M6's job.
- `ĝ_O2,i = Q̂_m,i·ĈaO2_i·E_max − V̂_i`, with first-order propagated `σ̂_g,i = E_max·sqrt((ĈaO2·σ̂_Qm)² + (Q̂_m·σ̂_CaO2)²)` [mL O2/min]. Q̂_m and ĈaO2 (and their σ̂) are the agent's consensus estimates (§5.4). Code: `web/v3/epistemic/knowledge.js`.
- **VO2 term (M6 decision 33; supersedes the first M6 draft's fast-on demand).** V̂_i is the agent's own muscle VO2 model: plant kinetics (P: τ_on 35 s / τ_off 50 s, exact discretization) driven by the known E and advanced with the previous E. **V̂ is exact**: E is known, the kinetics are the plant's, and VO2 has no process noise, so V̂ equals the plant's VO2 state (tested). The draft used the fast-on, slow-off demand `max(VO2_target(E), V̂)`. That `max()` added only onset bias: at exercise onset ĝ fell far below the truth, which made K(¬p) non-factive for every agent (30–121 false ticks per agent in a diagnostic R2 headline). It is not used for knowledge. The R1/R3 cardiovascular controllers still use their own demand laws (§5.3, §8).
- **Knowledge** (z = 2, assumption). With the interval `I_i = [ĝ − zσ̂, ĝ + zσ̂]`:
  - `K_i(muscleO2Safe)` iff `ĝ − zσ̂ ≥ 0`;
  - `K_i(¬muscleO2Safe)` iff `ĝ + zσ̂ < 0`;
  - otherwise i does not know whether. An agent without Q̂_m or ĈaO2 has `I_i = (−∞, ∞)` and does not know whether.

  Per tick, the record is `{agent, prop: 'muscleO2Safe', knows, knowsNot, unknown, hasEstimate, interval, gHat, sigma, source}`.
- **Epistemic monitor (M6).** Whenever consensus runs (R2–R4, or a B̂-based allocator), the engine computes the record for every agent at every integer second. It only observes and gives agents nothing. The R4 nervous agent's own (possibly fused) record replaces its consensus-based record. The truth is g_O2 at observation time (§12 convention).
- **Guard (R4):** the nervous agent may request `r_s > Q_s0 = 0.4` L/min only if `K_nervous(muscleO2Safe)`. Otherwise the permitted set U^K bounds `r_s ≤ 0.4`. In R4 this is the upper bound of r_s in the nervous MPC at each decision instant (otherwise Q_skin_sat = 1.5, §8). Sweat is not guarded. Code: `web/v3/epistemic/guard.js`. The guard uses only K(p).
- **Information action** (R4, switch `infoAction`; M6 decision B). Trigger: the nervous agent sends `info_request` to cardiovascular only while it **does not know whether** muscleO2Safe holds, and at most once per **15 s** (cooldown, assumption; replaces the M1 "when the guard blocks, 10 s" rule). Querying under K(¬p) cannot change the guard decision. The cardiovascular agent answers each new request in the same second with `info_reply {gHat, sigma, tSample, caO2Hat}`:
  - Contents: its fresh ĝ_O2 from its own current Q_m observation (σ = sensor σ_Qm), its consensus ĈaO2 (σ̂_CaO2) and its exact V̂.
  - Delivery: the reply goes through the bus with the normal delay and TTL; with zero delay the round trip is 1 s.
  - Channel: this is a **separate point-to-point query channel**, outside the consensus topology and the plan graph, allowed whether or not nervous and cardiovascular share a consensus edge.
  - Counting: its messages (`info_request`, `info_reply`) are counted separately from consensus, ADMM and plan messages.
- **Fusion of the reply (M6 decision C): covariance intersection.**
  - **Aging:** the newest reply ages as `σ_reply(t) = sqrt(σ² + (E_max·ĈaO2·κ_Qm·(t − tSample))²)` with ĝ held, and is dropped after the TTL (30 s).
  - **Fusion:** the nervous agent fuses it with its consensus belief by covariance intersection: `1/σ² = ω/σ_a² + (1 − ω)/σ_b²`, ω ∈ [0, 1] minimizing σ².
  - **Scalar case:** 1/σ² is affine in ω, so the optimum is at ω ∈ {0, 1}, and CI takes the estimate with the smaller current σ.
  - **Why not inverse-variance fusion:** `1/σ² = 1/σ_a² + 1/σ_b²` would be **overconfident**, because both estimates derive from the same cardiovascular Q_m sensor (the consensus Q_m is seeded by it) and their errors are positively correlated.
- **Calibration requirement (M6):** noisy runs report empirical coverage per agent: the fraction of ticks, among those where agent i has an estimate, at which the true g_O2 lies inside `[ĝ_O2,i − z·σ̂_g,i, ĝ_O2,i + z·σ̂_g,i]`. Ticks without an estimate are counted separately. The hub budget is reported the same way: the fraction of B̂-based allocation calls with `B̂ − z·σ_B ≤ B_true`. The target is about 95 % for z = 2. Measured values are reported as is; σ̂ parameters (κ, z) are not tuned.
- **Factivity (M6 finding).** In the noise-free checks K(p) is factive: whenever K_i(p) holds, g_O2 ≥ 0. K(¬p) is **not** always factive at exercise onset, because the consensus Q̂_m lags the flow ramp by more than the κ_Qm age allowance (0.02 L/min/s), so an agent can "know" g_O2 < 0 while g_O2 ≥ 0. The worst cases are agents two hops from the Q_m seeder (renal and nervous on ring), whose Q̂_m is about 10 s stale. Under R3/R4 the hub's request ramps gradually, and the seeder's own consensus + innovation filter (K = 0.5) lags the ramp too, so every agent has some false K(¬p) ticks at onset, including the cardiovascular seeder and every agent on full. This is a calibration finding; κ is not tuned. A false K(¬p) only suppresses the query, and the guard blocks either way. Values: `docs/V3_PROGRESS.md`, M6 entry.
- **Relation to v2.1 S5 knowledge.** In v2.1, `K_i φ` holds iff φ holds in every world whose observation signature equals agent i's. That is an equivalence relation, so the logic is S5. In v3 the information set is the set of worlds whose true g_O2 lies in the observation interval `[ĝ − zσ̂, ĝ + zσ̂]`. `K_i(g_O2 ≥ 0)` holds iff every world in that interval satisfies the proposition, which is exactly the lower-bound test above. Because the interval is centred on a noisy estimate, the actual world lies inside it only with high probability (≈ 95 % for z = 2 under Gaussian errors). The truth axiom (T) therefore holds only probabilistically, and overlapping intervals do not partition the worlds. This is confidence-based knowledge (justified belief), not exact S5 knowledge, and the reports must say so.

## 11. Scenarios

dt = 1 s for all. The initial state is the §2.2 rest values except where stated: W(0) = W0 and HR(0) = HR_target(E = 0, T = 37, W0, c = 0) = 72 + 3·W0% (P, decision D5; 72 when W0 = 0). Commanded and state flows start at the resting shares, actions start at 0. Legacy custom scenarios may give `bloodVolume0`; it is converted to W0 = (5 − BV0)/0.10.

| Scenario | W0 (BV(0)) | Environment | Exercise | Drinking | T_end | t_e |
| --- | --- | --- | --- | --- | --- | --- |
| **`headline_mc`** (P, primary) | 0 (5.0 L) | `hot_33_rh50` | E = 0.62 on [300, 3900) | none | 4500 s | 3900 |
| `headline_mc_drink50` (P) | 0 (5.0 L) | `hot_33_rh50` | E = 0.62 on [300, 3900) | 50 % of sweat replaced on [0, 4500) | 4500 s | 3900 |
| `exercise_heat_dehydration` (old headline, kept for continuity; no longer primary) | 4.0 L (4.6 L) | `hot_35` | E = 0.7 on [300, 2100) | none | 2700 s | 2100 |
| `exercise_only` | 0 (5.0 L) | `temperate` | E = 0.7 on [300, 2100) | none | 2700 s | 2100 |
| `heat_only` | 0 (5.0 L) | `hot_35` | none (rest) | none | 2700 s | n/a |

**headline_mc** follows Montain & Coyle 1992 (J Appl Physiol 73:1340, doi:10.1152/jappl.1992.73.4.1340): 62–67 % VO2max, 33 °C, 50 % RH, with no fluid or with graded replacement. **E = 0.62 of VO2 reserve** gives VO2_total = 0.25 + 0.62·2.75 = 1.955 L/min = 65 % of VO2max (the middle of their range); E is the fraction of VO2 reserve, not of VO2max. The exercise is shortened from their 2 h to 3600 s for compute.

## 12. Metrics

Primary (per run):
- STL robustness and satisfaction for S1–S5 (`unknown` is not counted as a violation).
- Time in violation per spec [s].
- Peak T [°C], minimum true g_O2 [mL/min], final BV [L].
- Control effort: `Σ_t Σ_a (u_a/u_a,max)²·dt` over all bounded actions [s].
- Messages sent, by kind; information-channel messages (`info_request`, `info_reply`) are reported separately from consensus and ADMM messages.
- Flow overshoot: peak and integral of `max(0, ΣQ − B)` [L/min, L].
- Fallback activation time [s].

Milestone-specific:
- Estimation RMSE per quantity and agent vs truth (M3). It is computed on the 1 s trace over the samples where the agent has an estimate, and the samples without one are reported as `missingSeconds`. The truth is taken at observation time (derived under the actions in effect over [t−1, t), the values the agents measure). The truth for ΣQ is `ΣQ^phys` and for ΣR the sum of the previous requests. Estimates are those available at decision time t, so they include up to 4 s of staleness between rounds.
- Allocation optimality gap `(J − J_central)/max(J_central, 1e-9)` at identical inputs (M4). The relative gap is ill-conditioned when J_central ≈ 0 (budget barely binding), so it is also reported over calls with J_central ≥ 1e-3, together with the absolute gap `J − J_central` and the maximum flow deviation |Q − Q*| [L/min]. Summary: `metrics.allocation` (calls, budget-unknown, infeasible and capped calls, iterations, messages, gap, gapBinding, gapAbs, maxDeviation, and the B̂ − B error).
- Cardiac-support oscillation (M4): `metrics.cardiacSupport` = total variation Σ|Δc| over the 1 s trace, reversals (sign changes of Δc with |Δc| ≥ 1e-3), large reversals `reversalsLarge` (same with |Δc| ≥ 0.01; M4 follow-up), and the largest 1 s change.
- MPC solve time [ms], wall-clock and non-deterministic (M5). `metrics.mpc[agent]` = decisions, solver status counts, QP iterations (mean, max), solve ms (mean, max), and per row group the number of decisions in which the row is active by dual (> 1e-3, normalized units), active by slack (> 1e-6), or tight (predicted margin < 0.99·m_ref; S5: < 0.1 L/min). S4 (a penalty) counts the predicted terminal-window |T − 37| outside the 0.5 °C band and above 0.25 °C. `messages.mpc_plan` counts plan messages.
- Epistemic interval coverage per agent (§10), reported honestly (M6). `metrics.epistemic = {z, agents: {id: {ticks, noEstimate, withEstimate, knows, knowsNot, unknown (includes no-estimate ticks), inside, coverage, factivityViolations (K(p) ∧ g < 0), knowsNotViolations (K(¬p) ∧ g ≥ 0)}}, guard: {activeSeconds, decisions, blockedDecisions, atBoundDecisions} | null, info: {info_request, info_reply} | null}`. Guard-active seconds are the ticks "blocked by the guard" (R4 nervous does not know p). Budget coverage is `metrics.allocation.budgetCoverage = {calls, covered, fraction, z}`. Trajectory columns: `ep_nerv` (1 knows, −1 knows-not, 0 not-know-whether), `ep_nerv_lo`, `ep_nerv_hi`, `guardActive`. R4 runs also store `infoLog` ({t, kind}).

Fixed-resting-reference IAE (v2.1's main metric) is **not** a primary v3 metric. It may be reported only as secondary context.

## 13. Controller ladder

| Id | Agents | Estimation | Allocation |
| --- | --- | --- | --- |
| R0 | passive: all actions 0, r_i = resting shares | none | independent |
| R1 | rule-based (M2) | local only | independent |
| R2 | rule-based (+ B̂ cardiac support, §5.3) | consensus (M3) | hub-based ADMM on the hub's B̂ (default from M4; M3 used centralized KKT with true B) |
| R3 | DMPC with STL constraints (M5, §8): local MPC for cardiovascular, nervous, renal; rules for respiratory, metabolic | consensus | hub-based ADMM on the hub's B̂ ("plan locally, negotiate the shared flow") |
| R4 | R3 + epistemic guard on the nervous r_s bound (switch `guard`, default on) + information action (switch `infoAction`, default on; off = "guard-only") (M6, §10) | consensus | hub-based ADMM on the hub's B̂ |
| R5 (optional) | centralized MPC with true state, upper bound | – | centralized |

### 13.1 Acceptance criterion: the headline conflict must exist

**Since P this is checked on `headline_mc` (no drinking)** with threshold ≥ 10 % of the 3600 s exercise window (≥ 360 s); the old-headline version (≥ 180 s of [300, 2100)) is kept as a test. Values: `docs/V3_PROGRESS.md`, P entry (`node web/v3/tools/p_report.js p_check`). Original M2 text:

In `exercise_heat_dehydration`, noise-free, using the M2 rule laws with the **centralized** allocator and true B:
1. **Budget conflict:** `Σ_i r_i > B(t)` for at least **10 % of the exercise window** (≥ 180 s of [300, 2100)).
2. **Skin flow matters:** a run with the skin request forced to `q_min_s` (0.1 L/min) must have a peak T at least **0.1 °C higher** than the otherwise identical uncapped run.

If either fails, M2 retunes parameters (preferring k_ex, k_heat, Q_skin_sat, a_sv) and updates this contract in the same commit, with old and new values and the reason.

### 13.2 M2 status of the acceptance checks (from saved runs in `results/v3/m2_baseline/`)

**Pre-grounding note (P):** every status below and every saved run in `results/v3/m2_*` … `m6_check` used the pre-grounding parameters (v2.1 HR law, k_heat, f_plasma, Q_other = 2.0). They are kept unchanged and are not comparable to P results.

(Current saved runs: `results/v3/m2_baseline_v3/`, with the fast-on, slow-off R1 rule. `m2_baseline_v2/` has VO2 kinetics and exact lags but the old R1 request; `m2_baseline/` is from before the decisions. Both older sets are superseded and kept unchanged.)
- §13.1 criteria 1 and 2 are met (values in the M2 entry of `docs/V3_PROGRESS.md`, generated from the saved JSON).
- **Headline pre-exercise squeeze: R1 limitation (decided 2026-11-11; parameters kept).** At BV(0) = 4.6, B(0) = 2.27 < 2.5. In R1 the fallback is active and S5 is violated for the whole pre-exercise window. The cause is that the cardiovascular rule agent does not know B and sees the shortfall only as a squeeze of its own flow (§5.3). Q_other and BV(0) are **not** retuned.
- **Requirement for R2 and above (binding):** the cardiovascular agent's support law must use its estimated budget B̂ (§5.4) and must raise c when B̂ is below the total requested flow Σ_i r_i. In `exercise_heat_dehydration`, R2+ must reduce the **pre-exercise fallback time to ≤ 60 s**. If a milestone cannot meet this, it stops and reports. **Scope (M3 decision D):** the requirement applies to the `ring` and `full` topologies. On `original_sym` the cardiovascular agent is in a different component from the renal BV seeder and never gets B̂V, so R2 reduces to R1 there. That is reported as a topology result, not a milestone failure.
- **M3 status:** R2 with the centralized allocator (true B) meets the requirement on ring and full, noise on and off (saved runs in `results/v3/m3_check/`; values in the M3 entry of `docs/V3_PROGRESS.md`, printed by `node web/v3/tools/m3_report.js`). M4 must re-check it with ADMM on B̂.
- **M5 status:** R3 (local MPC + ADMM on the hub's B̂) meets the requirement on ring and full, with budgetMargin none and sigma (noise on; pre-exercise fallback 5 s in each run; saved runs in `results/v3/m5_check/`, printed by `node web/v3/tools/m5_report.js`).
- **M4 status:** R2 with ADMM on the hub's B̂ meets the requirement on ring and full, noise on and off (saved runs in `results/v3/m4_check/`; values in the M4 entry of `docs/V3_PROGRESS.md`, printed by `node web/v3/tools/m4_report.js`).

## 14. Implementation notes (M2)

- **Engine step order and recording.** At each integer second t: observe (noisy; flows from the commands in effect over [t−1, t)) → estimator slot → agents decide → if t mod 5 = 0, allocate using the true B evaluated with the new cardiac support → record → advance. The record at t holds the true state at t, with derived quantities (B, Q^phys, g_O2, budgetMargin) evaluated under the actions and commanded flows in effect over [t, t+1). So `budgetMargin(t) = B(t) − ΣQ^cmd(t)` uses the same commands as the physics.
- **Allocators in M2:** independent (R0/R1) and centralized KKT (§7.2, built early for the §13.1 check; approved M2 decision A). ADMM remains M4.
- **Allocation in M4:** the allocator slot takes a registry entry (`ALLOCATORS[name] = {budget, make}`). Stateful allocators (ADMM warm start) are created once per run. At t mod 5 = 0 the engine computes the true B, and for B̂-based allocators the hub's B̂ (§7), with the cardiac support chosen this second. It then calls `allocate`, appends to `allocationLog`, and records `allocBudget` and `cv_cBudget` (R2 c_req, NaN otherwise) per second.
- **Saved results:** saved run files store trajectories at **5 s resolution** (plus T_end), unless a milestone says otherwise. Metrics and STL are computed on the full 1 s trajectory before downsampling (decision 2026-11-11).
- **Integrator diagnostic (M2 decision C):** `Environment.advance(..., {substeps})` sub-steps only the physics; decisions stay at integer seconds. It is not a new engine dt. The allowed engine dt values stay {1, 0.5, 0.25} s.
- **Estimator slot (M3):** `estimator.update({time, observations, own})` is called at every integer second, before the agents decide. `own[agent] = {actions, request}` holds that agent's own previous actions and its own previous request (local knowledge only). The returned per-agent estimates are passed to `decide` as `estimates`. Run files include the `est_<agent>_<q>` and `true_<q>` columns (NaN, saved as null, when the agent has no estimate).
- **Linearization:** central differences on the unclipped, noise-free Euler step map (`web/v3/environment/linearize.js`). Since M5, `derive`, `rates`, `eulerStep` and `linearizeStep` take an opt-in `fallback: false` flag (the physical flow then equals the flow state). It is used only by the MPC prediction model; the default and the plant are unchanged.
- **R3 in the engine (M5):** `controller: 'R3'` (default allocator `admm`; consensus estimator on). The engine passes `inbox` (received `mpc_plan` messages) and `environment` to every agent's `decide`. After the agents decide at a decision instant, each MPC agent's solve is appended to `mpcLog` and its plan is sent to the other two MPC agents and delivered. Engine option `mpc: {…}` overrides `MPC_PARAMS` (diagnostics only, e.g. `{qp: {scaling: 10}}`). Eigenvalues come from Hessenberg + Francis double-shift QR (general matrices), or cyclic Jacobi (symmetric matrices; use it for graph Laplacians in M3).

## 15. Known limitations

- **HR ceiling (resolved in P).** Before P, HR reached only about 93 bpm at E = 0.7 (v2.1 law). The P law reaches the HRR-predicted 146.8 bpm at E = 0.62 (c = 0, T = 37, W = 0), plus thermal, dehydration and support terms.
- **%HRR ≈ %VO2R (P).** The exercise HR term assumes equivalence of %HRR and %VO2R (Swain & Leutholtz 1997); later work disputes exact equivalence.
- **k_T and k_W at rest (P).** Both coefficients come from exercise data but are applied at rest too (e.g. heat_only, and the old headline's resting HR of 89.1 bpm at 5.7 % dehydration).
- **Heat and HR follow E instantly (P).** Heat production, VCO2 (P2) and the HR target use E directly; only SV and splanchnic flow use the lagged E_eff. HR is lagged by τ_HR.
- **Residual "other" bed can reach 0 (P, D2).** Real tissue cannot have zero flow.
- **Dehydration → temperature coupling is weak (P).** The only model path from water loss to core temperature is W → BV (10 % of the loss) → SV → B → skin flow (when the budget binds), plus hemoconcentration. Mechanisms such as reduced sweating sensitivity or altered skin-flow thresholds with hyperosmolality are absent. The no-drink vs 50 % comparison is reported in the P entry, not tuned.
- **Hemoconcentration bias (P).** The respiratory agent computes ĈaO2 with the nominal Hb0 = 14 g/dL, so it underestimates CaO2 when Hb concentrates (conservative). The size on headline_mc is reported in the P entry.
- **VE/VCO2 is near-tautological (P2).** VE/VCO2 = 863/(PaCO2·(1 − VD/VT)) at PaCO2 equilibrium, so it only re-expresses the PaCO2 level and the assumed VD/VT. The main respiratory validation is that PaCO2 stays close to 40 mmHg during moderate exercise (P2 entry).
- **Respiratory rule is proportional (P2).** It settles above 40 mmHg during exercise (offset), and with noise on it hyperventilates slightly at rest: v is clipped at 0, so sensor noise only ever raises ventilation, and the 5 mmHg span amplifies this. Values: P2 entry.
- **No ventilatory feedforward (P2).** Ventilation responds only to the PaCO2/PaO2 error, not to E (central command); R0 has no ventilatory response at all and its PaCO2 target hits the 80 mmHg guardrail during exercise.
- **Hub HR prediction holds T = 37 (P).** It underestimates HR and hence B (conservative).
- **Linearized VO2 at the τ_on/τ_off kink (P).** The MPC's numerical linearization averages the two VO2 lag factors at the kink; the predicted VO2 is still exact there, and elsewhere the error is bounded by the difference step (§8).
- **Exercise offset with E-driven SV (P finding, resolved by E_eff).** See §2.5.
- **R1 at exercise offset (resolved in M2 by the fast-on, slow-off rule, §5.3).** A request that follows VO2_target(E) drops as soon as E = 0, while VO2 decays with τ_VO2 = 30 s, so S1 was violated for about 50 s after exercise. A request driven by the VO2 model alone lags at onset and violated S1 at onset instead. The cardiac feedforward driven by E alone dropped B at E = 0 and caused a 2 s violation. Both the request and the feedforward now use `max(VO2_target(E), V̂)`. Tests assert no S1 violation for R1 in exercise_only (noise off) on [300, 400] s and [2100, 2200] s. Violations caused by the budget squeeze in the headline remain; that is the R1 limitation of §13.2.
- Lag states are integrated exactly. The other states use explicit Euler at dt = 1 s; the M2 integrator check against 10 sub-steps passes.
- **Consensus tracking (M3).** One round per 5 s limits tracking. Even noise-free, the Q_m and CO estimates lag the fast flow and HR transients (exercise onset and offset), and the seeder's own estimate is filtered by K = 0.5.
- **Seeder vs other agents' error (M3, noise on).** For the slowly changing BV and CaO2 the seeding agent has a **higher** RMSE than the other agents. Its innovation term injects the raw noisy measurement each round, while the others receive a smoothed average. For the fast-changing Q_m and CO the seeder is more accurate, because the other agents' values are stale by one round (5 s) per hop. Values: `docs/V3_PROGRESS.md`, M3 entry.
- **Dynamic-average-consensus spikes (M3).** In ΣQ and ΣR an agent's own change in contribution enters its estimate multiplied by N = 5 for one round before it spreads. This gives transient over- or undershoots, largest at the cardiovascular agent, whose request changes most. The R2 law (§5.3) subtracts its own contribution φ and adds its current request. That removes one copy of its own value, not the N-fold amplification: for one round after its own request changes by Δφ, Σr̂ is off by (N − 1)·Δφ, and this reaches c_req.
- **S5 under the centralized allocator (M3 finding, M2 property).** The allocator commands exactly B at allocation instants (Σ Q^cmd = B, so float round-off yields margins of about −1e-16), and B moves during the 5 s hold, mostly by less than 1 mL/min. The `violationSeconds.S5` count therefore includes many negligible violations. A few seconds of real violation (≈ −0.15 L/min) follow exercise offset, when c drops while the commands are held. Resolved for evaluation by the S5 numerical tolerance ε_S5 = 0.01 L/min from M4 on (§9, decision 18). It removes the round-off and drift counts but not the real offset violation. The allocator itself is not changed.
- Blood volume has no restoring term outside the fallback. At rest, BV is a pure integrator (unit eigenvalue of the linearized step map).
- **S5 under an estimated budget (M4 finding; decision 19 adds the optional σ margin).** With noise, the hub's B̂ is nearly unbiased but has about 0.07 L/min RMSE, mostly from HR sensor noise × SV. Allocators that command exactly B̂ when the budget binds therefore exceed the true B by more than ε_S5 on roughly half of the binding seconds. No safety margin is applied (decision 18: ε_S5 is not an allocation margin). This is the estimation cost and is reported as such. Values: `docs/V3_PROGRESS.md`, M4 entry.
- **ADMM iteration cap (M4; accepted, decision 21).** With ρ = 1 and 200 iterations (contract values, not tuned), cold-start ADMM hits the cap on many tight and floor-level instances. In the simulation, the warm start is far from the new solution right after large request jumps (exercise onset), and capped calls there deviate from the centralized solution by a few mL/min. The feasibility repair keeps ΣQ ≤ B̂ in every case.
- **R2 cardiac-support chatter under noise (M4 finding; reduced by decision 20).** In M4, c_req (§5.3) was recomputed every second from the raw noisy HR. Since the follow-up it uses the filtered HR belief, which removes most of the chatter: on the headline (ring, noise on), large reversals (|Δc| ≥ 0.01) fall from 519 to 14 and the total variation of c by about 92 %. Small reversals (|Δc| ≥ 1e-3) fall only from 541 to 306; values are in `docs/V3_PROGRESS.md`. The original M4 description of the raw-HR law follows. With noise on, c reverses direction hundreds of times per headline run, and the reversals are spread evenly over the 5 s consensus cycle, so they are driven by sensor noise rather than the Σr̂ spike. This happens with every allocator. In the headline, the Σr̂ spike at exercise onset (cardiovascular overestimate up to N·Δr) does not reach c, because c is already saturated at 1. At offset, c falls and then decays monotonically.
- **Linear MPC on a saturating nonlinearity (M5 decision 2).** Evaporative cooling depends on `φ_skin = min(1, Q_s/Q_skin_sat)`. The MPC's linearization at Q_s < 1.5 extrapolates the slope beyond the kink, so the nervous agent requested up to ≈ 3 L/min of skin flow, which pushed kidney flow to its floor through ADMM. The MPC skin request is therefore capped at Q_skin_sat = 1.5 L/min (the same cap as R1). The small dry-heat benefit of Q_s > 1.5 is given up.
- **MPC horizon vs thermal time scale (M5).** The thermal time scale (tens of minutes) is long compared with H·Δ = 60 s. Within the horizon the predicted temperature changes by only hundredths of a °C, so the S2 row (T ≤ 39 °C) is never active, and thermal regulation is driven by the T-tracking and S4 terminal-window costs. Values: `docs/V3_PROGRESS.md`, M5 entry. The horizon was not changed.
- **Exercise offset under R3 (M5).** Without a rate limit, the hub cut c within one step at E = 0. B fell by ≈ 1 L/min while the lagged flow states were still high, so the fallback squeezed Q_m^phys (S1 −21.5 mL/min for 2 s in the exercise_only prototype). The hard limit δc ≈ 0.393 per step (§8) addresses this; any residual offset violation in the saved runs is reported in the M5 entry, not fixed further.
- **Plans assume grant = request (M5).** The predicted margins at k ≥ 1 assume that the allocator grants the request. A squeeze by ADMM or by the fallback enters only through the current estimated state (k = 0 in the weight) and through re-planning at the next decision.
- **QP scaling (M5).** Ruiz equilibration with cost scaling (OSQP §5.1) was implemented and tested (same solutions as unscaled). On the R3 headline (ring, noise on) it cut mean cardiovascular QP iterations only from 658 to 617, raised mean renal iterations from 37 to 945, and lengthened the run (`results/v3/m5_scaling/scaling.json`, `node web/v3/tools/m5_scaling.js --print`). The default stays unscaled (`scaling: 0`).
- **ADMM QP iteration cap (M5).** The cardiovascular QP (36 variables, linear slack prices up to 1e4, no scaling) averages about 650–760 iterations in the exercise scenarios and hits the 4000-iteration cap in 0–5 of 541 decisions per run. The capped iterate is still used (status `max_iter` is logged).
- **σ̂_Qm during flow ramps (M6 finding).** The age-drift allowance κ_Qm = 0.02 L/min/s is far below the flow ramp rate at exercise onset (≈ 0.36 L/min/s for a step request). The consensus Q̂_m also lags under a gradual MPC ramp. Agents far from the seeder are therefore overconfident during onset: coverage drops, and K(¬p) can be false. κ is not tuned (§10).
- **Centralized breakpoint search at B = Σq_min (fixed in M4).** Float round-off at the largest breakpoint made the M2 search throw when the budget equalled the floor sum exactly. It now returns all flows at their floors.

## References (milestone P)

Exactly the sources given for milestone P. Details marked "verify" have not been checked against the original.

- Tanaka H, Monahan KD, Seals DR (2001). Age-predicted maximal heart rate revisited. HRmax = 208 − 0.7·age.
- Swain DP, Leutholtz BC (1997). %HRR and %VO2R. (Later work disputes exact equivalence.)
- Mostardi R et al. (1974). Heart rate rise with core temperature during exercise, 7.5–17.5 bpm/°C depending on intensity.
- Montain SJ, Coyle EF (1992). Influence of graded dehydration on hyperthermia and cardiovascular drift during exercise. J Appl Physiol 73:1340. doi:10.1152/jappl.1992.73.4.1340.
- Review of dehydration and cardiovascular drift, PMC2838466 (per 1 % body-mass loss: HR rise 3–5 bpm, core temperature rise 0.12–0.25 °C).
- Hunt et al. (2015). Heart-rate kinetics, time constant ≈ 58 s.
- IntechOpen review, doi:10.5772/intechopen.103908 (VO2 rest ≈ 0.25 L/min, max 3.0–3.5 L/min).
- PMC2290368. VO2 kinetics in moderate exercise: τ_on 35 ± 14 s, τ_off 50 ± 13 s.
- Energy equivalent of oxygen, doi:10.26402/jpp.2023.5.03 (20.9 kJ/L).
- Moseley L, Jeukendrup AE (2001). Gross efficiency 17–25 %.
- Zhou B et al. (2001). Stroke volume does not plateau during graded exercise in elite male distance runners. Med Sci Sports Exerc 33:1849.
- Vella CA, Robergs RA (2005). A review of the stroke volume response to upright exercise in healthy subjects. Br J Sports Med 39:190.
- Guyton & Hall, Textbook of Medical Physiology (standard resting regional blood-flow tables).
- "Age alters regional distribution of blood flow during moderate-intensity exercise", J Appl Physiol (splanchnic −33 to −45 %, renal −20 to −25 % at 60 % VO2peak in the heat).
- Institute of Medicine (1993). Nutritional Needs in Hot Environments, NBK236237, citing Wenger (1988): sweat rate ≈ 1.5 L/h unacclimatized.
- Belval LN, Jay O et al. (2018). Evaporative efficiency of sweat, ≈ 90 % in dry and ≈ 50 % in humid conditions.
- Nose H et al., as summarised in the sweat/plasma review literature: plasma ≈ 10 % of sweat-induced water loss (citation details: verify).
- NEJM Evidence, doi:10.1056/EVIDra2400363: cardiac output rises 5–6 L/min per L/min of VO2.

Added in P2 (respiration, §2.5a):
- West JB, Respiratory Physiology: The Essentials (alveolar ventilation equation, alveolar gas equation, FiO2, water vapour pressure, RER, A–a gradient, dead space).
- Guyton & Hall, Textbook of Medical Physiology (as above; respiratory chapters).
