# Browser laboratory v2.1: model and interface contract

## Controller availability / single-agent ablation

The simulation configuration accepts `disabledAgent: null | 'respiratory' | 'cardiovascular' | 'metabolic' | 'renal' | 'nervous'`. `null` is the default. A selected controller is unavailable from t=0 for the entire run. It receives no new observations or messages, does not update its private belief, makes no decisions, and publishes no messages. Its owned controls are zeroed, and its resource request is zero. Runtime sends on topology edges incident to it are suppressed; the configured graph itself is unchanged. This start-of-run convention means there are no pre-failure queued messages from that controller. Healthy agents continue using their ordinary local observations and existing policies.

This is a **controller failure experiment**, not biological organ failure. The environment continues to update all physiological variables using the same equations and parameters. The unavailable controller does not remove, damage, or stop the corresponding physiological process. In particular, a disabled Cardiovascular or Nervous controller cannot retain a cardiac/cooling grant, and the environment continues its normal dynamics. The browser selector is labeled **Agent availability**; applying a new selection resets the run to t=0. System details display “Controller disabled,” never “organ failed.”

The deterministic study configuration and outputs are in [`results/agent_failure/`](../results/agent_failure/summary.md). It uses the five existing scheduled event types with 60–360 second exposure windows. Results compare the disabled run minus a matched all-enabled run; IAE remains a fixed-resting-reference deviation metric and not a clinical score. STL statuses use the existing monitor unchanged; `unknown` is not counted as a violation. See [`docs/AGENT_FAILURE_ANALYSIS.md`](AGENT_FAILURE_ANALYSIS.md) for the interpretation and [`docs/AGENT_FAILURE_MANUAL_TEST.md`](AGENT_FAILURE_MANUAL_TEST.md) for browser checks. Manual browser validation is pending unless separately recorded by the user.

The new configuration key is exported as run provenance. Existing configurations that omit it are interpreted as all agents active. This extension does not add timed mid-run failure, restart, recovery, or multiple simultaneous controller failures.

## V2.1 extension — capability and negotiated assistance (2026-11-09)

**Current model version is `homeosim-web-2.1`.** This section supersedes the v2.0 actuation, message and cooperative-policy descriptions below; the eleven physiological rate equations are unchanged. Previous v2.0 comparison results must not be relabeled as v2.1. These changes are proposed academic mechanisms for review by the agent, environment, coordination and experiment owners in [team ownership](team/ownership.md), not measured physiology.

### Agent capability interface

Each agent owns a [Capability](../web/agents/capability.js) object with fatigue, scheduled impairment, actual effort, applied controls and unmet requested control. It receives its own impairment and the allocator's controls, not additional physiological observations. `apply(requested, allocated)` bounds each owned actuator by available capacity; `advance(dt, enabled)` updates private fatigue; `snapshot()` exports copies for recording.

```text
available = (1 - impairment) (1 - 0.6 fatigue)
applied_control = min(allocated_control, available)
effort = maximum applied control owned by this agent
fatigue_next = clamp(fatigue + dt/60 [0.08 effort^2 - 0.04 (1-effort) fatigue], 0, 1)
unmet = sum(max(0, requested_control - applied_control))
```

All quantities except time are dimensionless. The fatigue coefficients are illustrative per-minute rates. Recovery occurs during lower effort. `fatigue:false` disables fatigue accumulation for a controlled ablation, but does not disable explicit impairment. `agent_impairment` schedule events require an `agent` ID and magnitude in [0,1]; overlapping impairments add and clamp at 1. They act over half-open intervals and preserve perception and requests while limiting delivery. All five agents can be impaired. Capacity is checked each physics tick, including between decision boundaries. A recorded capability is post-step; applied controls used the capacity at the beginning of that interval.

The new preset combines exercise from 60–360s with 85% respiratory impairment from 90–360s. This is distinct from reduced environmental oxygen or hemoglobin. Unmet control includes both resource scarcity and actuator incapacity; it is not a clinical deficit. Metrics report integrated unmet control and peak fatigue. Neutral mode retains hypothetical requests but delivers zero controls, so its unmet-control total must not be interpreted as a failed treatment promise.

### Assistance protocol

[AssistanceExchange](../web/coordination/assistance.js) orchestrates a bilateral respiratory→cardiovascular protocol using agent-local decisions. It cannot read true environment state. It uses the same delayed/expiring [message bus](../web/communication/bus.js) as summaries. Messages now include a `kind`; inbox keys include both sender and kind to avoid overwriting summaries with handshake messages.

1. When respiratory belief exceeds 0.15 and no exchange/support is active, request `0.45 × belief` cardiac assistance. Requests are at least 15s apart, and the handshake expires after 30s.
2. On delivery, the cardiovascular agent evaluates its own belief and capacity. It rejects if local belief exceeds 0.7; otherwise it offers `min(request, 0.5 × max(0, available - local belief))`, retaining a reserve.
3. On offer delivery, the respiratory agent accepts a positive offer only while its belief remains above 0.05. The answer is sent back through the bus.
4. Only delivered acceptance activates a 20s assistance interval. The cardiovascular requested action is then `clip(local belief + accepted assistance)`. A queued or expired acceptance grants no support.
5. Assistance still competes with cooling in the central allocator and remains subject to capability limits. A promise does not bypass physical bounds. Actual support is conservatively attributed as `min(promised amount, max(0, actual cardiac control - current local belief))`; its integrated fraction and the provider's locally observed oxygen-delivery change are recorded at completion. The observed change alone is not causal evidence; the `assistance:false` ablation tests the protocol's effect.

At zero delay, request/offer/answer can complete at the same simulated boundary; with delay d, acceptance needs at least 3d. A bounded four-pass delivery loop processes only messages eligible at the current time. Sender, recipient, request ID, stage and deadline gate transitions. The default 30s TTL still applies independently. Events distinguish requests, offers, acceptance, rejection, timeout and completion with policy reasons.

Mode differences remain explicit: independent uses local policies only; communicating uses summary-driven gains with proportional resource sharing; cooperative uses accepted cardiac assistance plus prioritized resource grants. Cooperative `assistance:false` disables the handshake/assistance boost while retaining other summaries and allocation. `coordination:false` restores the communicating policy and proportional sharing, preserving the existing no-allocator ablation. `messages:false` prevents all peer/handshake traffic. This is not distributed consensus or a general planner. Only respiratory/cardiovascular assistance is negotiated; other agents retain their documented local policies and summary links.

The central allocator now accounts for actual controls. A five-second reserved grant with an integrated shortfall is marked **breached**, not fulfilled. Fulfilled still means delivered actuation, not physiological success. Its events include decision reasons.

### Visualization and reproducibility

The Body & interactions route is a clickable 2D schematic of all five agents. Only recorded `delivered` events in the preceding five simulated seconds highlight a communication path; paused replay uses its own time. Labels show private capacity/fatigue and decision explanations. Locations are schematic, not anatomical. System pages include capacity/fatigue/unmet-control histories. The new impairment event is editable in Schedule & environment.

Run `node web/experiments/demo-matrix.js results/mas-v21-demo.json` for exercise, impairment and delayed-assistance demonstrations, seven matched conditions each. Output paths must not already exist. The [v2.1 demo record](MAS_V21_DEMO.md) reports measured results and boundaries. Export schema adds per-agent capability/reason, message kind, assistance state, capability metrics and protocol events; consumers must check the version.

Implemented 2026-11-09 on the existing development branch in response to the [handoff](NEXT_SESSION_HANDOFF.md). These are **proposed academic model parameters and evaluation criteria for team review**, not a validated physiological model or approved clinical thresholds. The original Python model, experiments and saved results remain unchanged and are a distinct legacy baseline.

## Scope and changed assumptions

The v1 browser prototype had an unbalanced heat/fluid baseline, per-tick coefficients without a time unit, unrestricted state reads, an ineffective zero-delay distinction, and coordination labels without obligations. It has been replaced, not merely reskinned. V1 trajectories are not comparable to v2 results. Preserve original Python results separately. Browser model v2.1 adds a bounded autonomic action and makes environment-event magnitude not applicable. Earlier browser v2.0 experiment results were generated with the previous equations and are not numerically comparable to v2.1. The Python baseline is unchanged.

V2.1 uses a single dependency-free JavaScript engine in browser playback, the experiment Web Worker and Node batch runs. This choice avoids duplicate new models and permits direct tests; it is not evidence that Python is intrinsically slow. The UI is a consumer of snapshots, never a state owner.

Eleven dynamic state variables and three derived indicators are included. V1 stroke-volume and vascular-resistance proxies and its relative cardiac-output display were replaced by one explicit perfusion proxy: the earlier sequential dependencies lacked a defensible unit contract. V2 retains their intended circulatory-capacity role without claiming to calculate blood pressure or absolute cardiac output. In browser v2.1 the nervous agent observes temperature and heart rate, regulates cooling/warming, and applies a limited temperature/heart-rate autonomic response. It remains a simplified educational controller, not a complete or clinically validated nervous system. Legacy Python functionality is untouched.

No ECG, disease classifier, infection model, blood-cell production, circadian rhythm, sleep model, sensor integration, patient records or validated diagnostic probabilities are implemented. Hemoglobin is a scheduled oxygen-capacity perturbation, not a complete hematology model. Rest means no exercise input.

## Shared interfaces and ownership

| Module / interface | Purpose and inputs | Output and constraints |
| --- | --- | --- |
| [Contracts](../web/core/contracts.js) | Version, targets, scales, tolerances, bounds, local visibility and event presets | Shared metadata; any coefficient/interface change requires model version review |
| `Environment.snapshot()` | No inputs; environment owns private true state | Fresh copy plus derived quantities; modifying it cannot mutate state |
| `Environment.advance(actions, inputs, dt)` | Bounded normalized controls, scheduled inputs, seconds | Simultaneous old-state Euler transition and list of clipped fields; internal engine interface, not exposed to agents |
| `observe(agentId, snapshot)` | State snapshot in orchestration only | Frozen object containing exactly the agent's permitted numeric fields |
| `Agent.sense(observation, interval, memory)` | Restricted observation, decision interval in seconds, ablation flag | Updates private belief, never true physiological state |
| `Agent.decide(inbox)` | Fresh, non-expired summaries addressed to this agent | Requested controls in [0,1]; does not apply them |
| `MessageBus.send / deliver / receive` | Source/destination, urgency + local fields, timestamps | Unique IDs, typed sent/delivered/expired events, latest fresh summary per sender |
| `Allocator.allocate(requests, time, cooperative, strategy)` | Requester, control, amount, priority; no true state | Capacity-limited greedy/optimal grants, decision metrics, five-second commitment lifecycle |
| `Simulation.step / advance` | Frozen effective configuration, fixed seconds | Shared orchestrator; updates agents, bus, allocator, environment and metrics in explicit order |
| `Simulation.snapshot / export` | No mutation by consumers | Copied current context or full export; state/actions/beliefs/observations, requests, grants, inputs, metrics and events |
| `evaluateFormula(trajectory, formula, time)` | Strictly increasing timestamped `{time,state}` observations, structured formula, simulated timestamp | Robustness, boundary-aware Boolean satisfaction, critical/witness time, or explicit unknown result; no interpolation |
| `evaluatePropertyLibrary(trajectory, {schedule, environment})` | Recorded state trajectory and effective scheduled disturbances | Six named safety/recovery properties with physical-unit robustness and recovery anchors |
| `compare(options, duration)` | Identical schedule/state/capacity/time configuration across conditions | Neutral, independent, communicating, cooperative, no-memory, no-message and no-allocator results; trace every 30s, metrics every tick, STL over captured physics-step states |
| `compareAllocationStrategies(options, duration, capacities)` | Matched cooperative configurations | Greedy vs exact optimal allocation across four schedules and three capacities; per-variable outcomes and allocation decision records |
| `compareSTLStudy(duration)` | Fixed browser v2.1 baseline and five 900-second study schedules | IAE and STL robustness from a single run per scenario, including recovery anchor metadata |
| Charts and pages | Read-only recorded snapshots | Display decimation only; no skipped integration or agent decisions |

Cross-component changes are visible here for review under [team ownership](team/ownership.md): environment/architecture (Pranav), agents/integration (Stalin), communication/coordination (Shriiraz), experiments/criteria (Harshith), visualization (Asish). Implementation does not imply their approval. Review this contract before treating v2 as the course's final evaluation specification.

## Time and execution contract

- Default physics dt = **1 simulated second**. Supported diagnostic refinements: 0.5 and 0.25 seconds. A day = 86,400 seconds, the maximum run duration.
- All differential rates below are **state units per minute**. Euler: `x(t+dt) = clamp(x(t) + rate(t) * dt/60, lower, upper)`. Every right-hand side reads the same pre-step state.
- Agent decisions occur each integer simulated second. Belief filter interval = 1 second regardless of physics dt. Controls are held between decisions.
- Peer summaries publish every 5 seconds. Delivery checks run each physics tick. Priority grants last 5 seconds. These clocks do not depend on render speed.
- At a boundary: evaluate schedule; observe/update all beliefs; publish if due; deliver eligible messages; decide using inboxes; allocate; transition environment; integrate metrics; record.
- Zero-delay messages published at t are available to that same decision at t. A one-second delay cannot arrive before t+1. Non-grid delivery times arrive on the first later physics boundary. TTL = 30 seconds; messages are expired if `time > expiresAt`, not merely because their scheduled delivery is late. A delay above TTL yields expiry without delivery.
- Histories sample every 5 seconds (including initial context). Each sample contains the new state plus the decision/inputs used for the interval ending at that time. The initial sample has observations but no executed controls. Full events and every-tick metric accumulators are separate from sample storage. Exports explicitly describe sampling; they are not a full tick-by-tick physiological trace.
- Playback controls change fixed steps per wall-clock frame, never dt. At high speed the renderer is best-effort; it cannot guarantee requested speed on slow devices. A browser-tab stall is not interpreted as hours of physiological evolution. Pause freezes time. Replay reads existing samples without changing agents or state. Navigation preserves the same in-memory run; a page reload does not.
- Applying configuration/reset creates a fresh engine and clears queues, private memory, grants and recordings. Export before resetting. Current UI does not support importing an old export as a replay session.

## Inputs, schedules and environment

Intervals are half-open `[start,end)` in simulated seconds. Disturbance magnitudes are dimensionless proxies in [0,1]; overlapping additive events sum without automatic normalization. Environment events instead switch categorically to a named preset for the interval: magnitude is not applicable and may be omitted. Older saved environment events that contain a valid magnitude remain accepted; the value is ignored. Later listed active environment events override earlier ones. The UI requires events to fit the chosen horizon.

| Event | Meaning in equations |
| --- | --- |
| exercise | E: metabolic demand, heart-rate setpoint, heat, fluid loss and tissue demand |
| oxygen_fault | F: reduced oxygen exchange input, not a named disease |
| fluid_loss | L: additional water-balance drain |
| glucose_drain | D: additional glucose sink |
| heat | Q: extra heat input, not a diagnosed fever mechanism |
| hemoglobin_loss | B: changes Hb equilibrium from 14 to `14-5B` |
| meal | M: constant absorption input over the interval; not grams of carbohydrate |
| drink | W: constant fluid input over the interval; not millilitres |
| environment | Ambient temperature A, relative humidity H, wind proxy V, inspired oxygen ratio O |

Presets `(A,H,V,O)`: temperate `(22,.45,.2,1)`; hot/humid `(34,.82,.08,1)`; cold/windy `(5,.45,.8,1)`; low oxygen `(22,.45,.2,.82)`. Temperature uses °C; humidity is a fraction; wind is dimensionless, not m/s; O is relative to a reference atmosphere, not inspired oxygen fraction. Ambient heat is modeled relative to 22°C so the neutral model does not continuously lose unbalanced heat. Humidity/wind affect active evaporation. There is no absolute whole-body energy budget.

Meal dose is proportional to magnitude × duration. The one-day preset has meals at elapsed 00:30, 06:00 and 12:00, exercise at 02:00, drinks at 02:30 and 08:00, and a hot exposure from 07:00–09:00. This is an illustrative elapsed-time schedule, not a personalized daily routine.

## Complete environment equations

State symbols: `P` PaO2, `C` CO2, `R` heart rate, `F_p` perfusion, `G` glucose, `I` insulin effect, `h` hydration, `T` temperature, `l` lactate, `Hb` hemoglobin, `RR` respiratory rate. Controls `v,c,i,g,r,k,w,n` mean ventilation, cardiac support, insulin, glucagon, retention, cooling, warming, and autonomic drive. Each action is bounded to [0,1].

Derived quantities:

```text
S = 1 / (1 + (26.8/P)^2.7)                     # fractional saturation
SpO2 = 100 S                                  # percent
Ca = 1.34 Hb S + 0.003 P                       # mL O2/dL proxy
Ca_ref = Ca evaluated at P=95, Hb=14
delivery = F_p Ca / Ca_ref                     # dimensionless
deficit = max(0, 1 + 0.25 E - delivery)
eta = clamp((1-H+V)/0.75, 0.1, 2)              # evaporative effectiveness
```

Rates (per minute):

```text
P'   = .35(95-P) + 9v - 10F - 25(1-O) - 3E
C'   = .4(40-C) + 6E - 7v
R'   = .8(72 + 30E + 18c + 6n - R)
F_p' = .6(1 + .55c + .2(R/72-1) + .8(h-1) - .12k - F_p)
G'   = .12(92-G) + 14M - 8D - 4E + 10g - 12I
I'   = .5(i-I)
h'   = .08(1-h) + .015r + .03W - .025L - .004E - .012k eta
T'   = .18(37-T) + .018(A-22)(1+V) + .25E + .35Q - .45k eta + .3w
l'   = .4(1-l) + 1.8 deficit + .2E
Hb'  = .5(14-5B-Hb)
RR'  = .8(14+12v-RR)
```

Coefficients multiplying deviations have units min^-1; coefficients multiplying dimensionless inputs have units of their resulting state/minute. E.g. 14M is mg/dL/min; .012k eta is relative hydration/min. The new `6n` term adds at most 6 bpm to the heart-rate target: it is one-third of the existing maximum 18 bpm cardiac-support contribution and one-fifth of the 30 bpm full-exercise contribution. This conservative cap is an explicit design choice, not a measured physiological gain. Autonomic drive is `n=clip(max(0,(T-37)/1.5)+max(0,(72-R)/30))`, using the existing 1.5 °C temperature and 30 bpm heart-rate scales. Thus thermal stress can recruit a modest autonomic heart-rate response, while a heart rate below the neutral reference can recruit a restorative response. It is zero at neutral baseline; elevated heart rate alone does not recruit it, avoiding reinforcement of exercise tachycardia. It does not duplicate the cardiovascular agent's oxygen/perfusion-driven support action. This is a simplified educational feedback, not clinical physiology. Perfusion is a surrogate combining cardiac, heart-rate and fluid influences, not pressure or absolute flow. All restoration terms remain in the neutral-control condition, explicitly separating passive dynamics from agent action.

Targets/scales/tolerances/bounds/units are defined once in [contracts](../web/core/contracts.js) and rendered from that metadata on the Model page. The initial state is the complete target vector. At temperate baseline with no disturbances and zero controls all eleven rates are zero. State clamps are numerical guardrails, not physiological truth or evidence of stability.

## Agent policy equations

Let `clip(x)=min(1,max(0,x))`, `b` be private belief, and `p_id` the latest fresh urgency from that peer (zero if absent).

| Agent | Permitted fields | Raw urgency |
| --- | --- | --- |
| Respiratory | P, C | max((95-P)/20, (C-40)/15) |
| Cardiovascular | F_p, delivery | max((1-F_p)/.3, (1-delivery)/.3) |
| Metabolic | G, l | max(abs(G-92)/35, (l-1)/3) |
| Renal | h | (1-h)/.15 |
| Nervous / autonomic | T, R | abs(T-37)/1.5 |

At each decision, `b_next = b + (1-exp(-1/20)) (clip(urgency)-b)`; no-memory ablation sets `b_next=clip(urgency)`. The time constant is a chosen 20 seconds, not measured organ memory.

```text
v = clip(b_respiratory + .35 p_cardiovascular)
c = clip(b_cardiovascular + .45 p_respiratory)
i = clip((G-92)/35) if G>92 else 0
g = clip((92-G)/35) if G<92 else 0
r = b_renal
k = clip(b_thermo (1-.7 p_renal)) if T>37 else 0
n = clip(max(0,(T-37)/1.5) + max(0,(72-R)/30))
w = b_thermo if T<37 else 0
```

Metabolic control uses the signed local glucose error directly; its displayed urgency also reflects lactate but is not a separate lactate actuator. Memory affects the other controllers, not this sign-correct local metabolic law. Nervous/autonomic cooling and warming remain based on temperature urgency and renal peer urgency; the additional autonomic drive uses only observed heart rate and has no new message dependency. A low Hb fault lowers content/delivery, raises cardiac urgency and tissue lactate, and can recruit ventilation through the cardiac→respiratory message. More ventilation cannot repair Hb itself.

## Modes and coordination authority

The original topology has three directed peer edges: respiratory→cardiovascular, cardiovascular→respiratory and renal→nervous. Payloads contain sender urgency and sender-local observations. Receiving policies use urgency; local fields are recorded for inspection. Independent/neutral modes do not publish. A message-disabled cooperative ablation retains allocation but uses no peer summaries.

Cardiac and cooling controls compete for capacity K, default 1 (range 0 to 2). Other controls remain locally bounded and do not consume this resource. This is an illustrative actuation budget, not a conserved biological energy law.

- **Neutral:** all applied controls zero; private policies may still be inspected, but do not affect state.
- **Independent:** local observations/memory, no inbox; requested cardiac and cooling values are scaled proportionally if their sum exceeds K.
- **Communicating:** same local policies plus the three peer edges; same proportional capacity rule. No centralized priority grants.
- **Cooperative:** same information and policies, plus a centralized request allocator. Requests include amount and priority. Cardiac priority is `b_cardio+.45 p_respiratory`; cooling priority is `b_thermo`. The default `greedy` allocator preserves the priority-descending, control-name-tie-break rule. The selectable `optimal` allocator minimizes weighted squared unmet demand under the same capacity. Zero-demand requests do not count as accepted. Nonzero requests are accepted, partial or rejected. Grants are held for five seconds, even if local demand changes in that interval; this can hurt recovery. A commitment is fulfilled only in the narrow software sense that its allocation was applied for its entire interval. An active commitment at run end remains pending, not fulfilled.

This is a **centralized allocator, not consensus**. No-allocator ablation retains cooperative peer communication but substitutes proportional sharing, making it operationally equivalent to communicating mode with identical settings. Do not claim cooperation always improves outcomes: stale summaries, held grants, resource scarcity and fluid/temperature trade-offs can worsen particular metrics.

## Milestone 4: centralized constrained resource optimization

The cooperative mode can select `greedy` (the backward-compatible default) or `optimal`. This selector has no effect in neutral, independent or communicating modes. Both cooperative strategies receive the same two requests and the same priorities: cardiac support `r_c` and autonomic cooling `r_t`. They share finite capacity `K`, with `0 <= K <= 2`.

The optimal allocator solves:

```text
minimize J(u_c,u_t) = w_c (u_c-r_c)^2 + w_t (u_t-r_t)^2
subject to 0 <= u_c <= r_c, 0 <= u_t <= r_t, u_c + u_t <= K
```

Requests are validated as finite values in `[0,1]`; capacity must be finite and nonnegative; weights must be finite and strictly positive. The objective is strictly convex because its Hessian is diagonal with positive entries `2w_c, 2w_t`. The feasible set is a nonempty convex intersection of linear inequalities. Therefore there is a unique optimum. If demand fits, both requests are granted; if `K=0`, both grants are zero.

For binding capacity, the KKT stationarity conditions give `u_i = clamp(r_i - lambda/(2 w_i), 0, r_i)`, where `lambda >= 0` is chosen to use the available capacity. The implementation uses a deterministic active-set solution in unmet-request variables `x_i=r_i-u_i`: while a request remains active, split the current shortage in proportion to `1/w_i`; if an agent's unmet share reaches its whole request, fix that agent at zero grant and redistribute the remaining shortage over the other active request. This is the exact two-variable KKT solution, including boundary optima. Inverse weights are scaled by the smallest active weight to avoid overflow for very small or large valid weights. The capacity sum is checked after solving.

Priority maps monotonically to weight as `w(p)=1+9 p/(1+p)`. It starts at 1 for zero priority and approaches 10 for large finite priorities. This keeps weights positive and well-conditioned while making higher-priority unmet demand more costly. The map uses only the supplied agent priorities, which are derived from policy-local belief and accepted peer urgency; it does not read environment state. The priority is a software urgency signal, not a clinical importance scale.

`J` is the weighted sum of squared unmet requests at a commitment decision. Each decision record includes requests, grants, capacity, binding status, weights, unmet demand, capacity use, selected `J`, same-input greedy `J`, exact optimal `J`, and `gap = J(selected)-J(optimal)`. The gap is nonnegative up to floating-point tolerance for feasible grants; for the optimal strategy it should be approximately zero. Totals include decision counts and accumulated objective values. Binding seconds count physics ticks during which the currently held commitment originated from a binding decision. This is separate from actuator saturation. Grants are recalculated only when the prior five-second commitment expires, so `J` evaluates the requests at commitment time and does not establish optimality as requests evolve during the hold.

The strategy comparison in `compareAllocationStrategies` holds initial state, policies, graph, communication settings, environment, disturbance schedule, time step and horizon constant within each greedy/optimal pair. It covers neutral baseline, exercise, heat and combined exercise/heat at capacities 1.0, 0.5 and 0.3. Results include fixed-resting-reference mean and per-variable IAE, existing recovery fields, communication/graph summaries and allocation metrics. The optimizer minimizes this allocation objective, not physiological IAE; any physiological improvement or regression must be reported as an observed outcome, not a solver guarantee.

This is **centralized constrained optimization**, not ADMM, consensus or decentralized optimization. The greedy method is retained for comparison and remains the default. The held-grant policy can make either strategy's decisions stale between allocation events; the request objective also omits downstream physiological consequences, changing needs within the hold, and uncertainty.

### Deterministic Milestone 4 study

The 900-second matched report is [`results/browser_v2.1_milestone4_resource_optimization_v2.json`](../results/browser_v2.1_milestone4_resource_optimization_v2.json). It contains all 24 runs, per-variable IAE/recovery values, decision records, request/grant/objective metrics and final state. All pairs use the same 1-second step, original topology, initial state, policies, delays/TTL, temperate environment and schedule; only strategy differs. The table gives greedy/optimal outcomes (`G/O`). Mean IAE remains the fixed-resting-reference score.

| Scenario, capacity | Mean IAE G/O | Binding decisions G/O | Binding seconds G/O | Sum of decision optimality gap G/O |
|---|---:|---:|---:|---:|
| Neutral, 1.0 / 0.5 / 0.3 | 0 / 0 | 0 / 0 | 0 / 0 | 0 / 0 |
| Exercise, 1.0 | 81.200 / 81.200 | 0 / 0 | 0 / 0 | 0 / 0 |
| Exercise, 0.5 | 81.200 / 81.200 | 0 / 0 | 0 / 0 | 0 / 0 |
| Exercise, 0.3 | 79.903 / 80.635 | 35 / 36 | 175 / 180 | 0.05238 / 0 |
| Heat, 1.0 | 22.003 / 22.003 | 0 / 0 | 0 / 0 | 0 / 0 |
| Heat, 0.5 | 22.003 / 22.003 | 0 / 0 | 0 / 0 | 0 / 0 |
| Heat, 0.3 | 24.266 / 23.925 | 47 / 46 | 235 / 230 | 0.04355 / 0 |
| Exercise + heat, 1.0 | 111.790 / 111.790 | 0 / 0 | 0 / 0 | 0 / 0 |
| Exercise + heat, 0.5 | 108.769 / 109.262 | 59 / 58 | 295 / 290 | 0.13087 / 0 |
| Exercise + heat, 0.3 | 114.035 / 114.177 | 95 / 95 | 475 / 475 | 0.02445 / 0 |

Optimal allocation has zero measured gap at its own decisions, while greedy's same-request gap is nonnegative. Across runs, requests and priorities can diverge because different grants alter physiology; therefore cumulative selected `J` across greedy and optimal runs is not itself a same-input objective comparison. In this specific model, optimal allocation lowered fixed-reference IAE for heat at K=0.3, but raised it slightly for exercise and combined exercise/heat at K=0.3; it also raised IAE in the combined K=0.5 run. This is consistent with optimizing weighted unmet control requests rather than physiological error. Above K=0.3 most individual schedules had no binding demand, so those pairs were numerically identical.

## Network topology and graph metrics

The browser communication network is a directed graph `G=(V,E)`. `V` contains all five agents in the stable order Respiratory, Cardiovascular, Metabolic, Renal, Nervous. An edge `(i,j)` means agent `i` may publish its local urgency/observation summary to `j`; rows are senders and columns are receivers in the adjacency matrix `A`, where `A[i,j]=1` iff `(i,j)∈E`. Self-loops are unsupported. See [`web/communication/topology.js`](../web/communication/topology.js) for deterministic graph validation and metrics, and [`web/simulation/engine.js`](../web/simulation/engine.js) for message publication.

The default original topology preserves the v2.1 three directed edges. The UI and engine also support no communication, a bidirectional ring, full directed connectivity without self-loops, and a custom edge list. Custom UI input uses one `sender -> receiver` pair per line. All topologies retain the five nodes, including isolated nodes.

The Network page draws the selected topology as a directed graph. The Body & interactions schematic, accessible from the workspace navigation, draws the same configured edges over schematic agent locations. Dashed paths are configured links; highlighted paths mark messages delivered within the preceding five simulated seconds. Neither figure represents physical coupling through the shared environment.

```text
Node order: Respiratory, Cardiovascular, Metabolic, Renal, Nervous

Original / default (3 edges; density .15):
       Resp Card Meta Ren Nerv
Resp     0    1    0    0    0
Card     1    0    0    0    0
Meta     0    0    0    0    0
Ren      0    0    0    0    1
Nerv     0    0    0    0    0

No communication (0 edges; density 0):
       Resp Card Meta Ren Nerv
Resp     0    0    0    0    0
Card     0    0    0    0    0
Meta     0    0    0    0    0
Ren      0    0    0    0    0
Nerv     0    0    0    0    0

Bidirectional ring (10 edges; density .5):
       Resp Card Meta Ren Nerv
Resp     0    1    0    0    1
Card     1    0    1    0    0
Meta     0    1    0    1    0
Ren      0    0    1    0    1
Nerv     1    0    0    1    0

Fully connected, no self-loops (20 edges; density 1):
       Resp Card Meta Ren Nerv
Resp     0    1    1    1    1
Card     1    0    1    1    1
Meta     1    1    0    1    1
Ren      1    1    1    0    1
Nerv     1    1    1    1    0
```

In-degree is the number of incoming edges; out-degree is the number of outgoing edges. Directed reachability lists nodes accessible along a directed path and includes the source itself. Weak components treat each directed edge as undirected; strongly connected components require mutual directed paths. Density is `|E|/(|V|(|V|-1))`, and an isolated node has both in-degree and out-degree zero.

| Topology | In-degree / out-degree | Weak components | Strong components | Isolated agents |
|---|---|---:|---:|---:|
| Original / default | Resp 1/1; Card 1/1; Meta 0/0; Ren 0/1; Nerv 1/0 | 3 | 4 | Metabolic |
| No communication | All 0/0 | 5 | 5 | All five |
| Bidirectional ring | All 2/2 | 1 | 1 | None |
| Fully connected | All 4/4 | 1 | 1 | None |

Graph reachability is not the same as policy use. Existing policies only read respiratory urgency in the cardiovascular policy, cardiovascular urgency in the respiratory policy, and renal urgency in the nervous policy. Metabolic and renal policies interpret no peer summaries; other senders newly connected by ring/full/custom topologies are delivered and recorded but ignored by those policies. The agent observation interface remains restricted to the fields in `AGENT_SPECS`; a message carries only its sender's local fields. Physical coupling through shared physiological equations is separate: for example, a local action can change environment state and thereby affect another agent's later observation even when no direct message edge connects them.

Communication run metrics use message-bus lifecycle events: sent, delivered, and expired counts are counted once when logged; pending is the number still in the bus queue at the queried time. Pending messages are not dropped. Average delivery latency is the arithmetic mean of `delivery time - send time` for delivered messages; it is null when no message was delivered. No packet-loss metric is reported because packet loss is not modeled. Graph metrics are static for a run; message counts and latency evolve with simulation time.

### Controlled topology experiment

`compareTopologies(...)` in [`web/experiments/runner.js`](../web/experiments/runner.js) holds mode (`communicating`), initial state, environment, `dt`, capacity, memory setting, delay/TTL, and policies constant while changing topology. The browser study runs 900 simulated seconds by default, with temperate environment and default capacity/time step. Schedules are: neutral baseline (none), exercise (.7 from 60–360 s), heat (.8 over 60–360 s), and combined exercise (.8) plus heat (1.0) over 60–360 s. Each result includes all per-variable IAE, peak/residual/outside-band/settling metrics, communication lifecycle counts, graph metrics, and allocator counters. Mean IAE is the existing fixed-resting-reference mean across all 11 states; it is not a clinical or context-aware score.

Observed deterministic v2.1 / Milestone 3 results at 900 seconds:

The full report, including each run's effective config, graph metrics, per-variable outcomes, recovery data and communication/allocation events, is saved as [`results/browser_v2.1_milestone3_topology_study.json`](../results/browser_v2.1_milestone3_topology_study.json). Existing v2.0 and Python exports were not overwritten.

| Scenario | Original | No communication | Bidirectional ring | Fully connected |
|---|---:|---:|---:|---:|
| Neutral baseline | 0.000 | 0.000 | 0.000 | 0.000 |
| Exercise | 81.199 | 72.943 | 81.199 | 81.199 |
| Heat exposure | 21.997 | 19.894 | 21.997 | 21.997 |
| Exercise + heat | 111.764 | 105.359 | 111.764 | 111.764 |

At zero delay, sent/delivered totals in each 900-second condition were 540/540 for original, 0/0 for no communication, 1,800/1,800 for ring, and 3,600/3,600 for full connectivity; expiry and pending counts were zero, and mean latency was 0 seconds (null when no message was delivered). Ring/full final states matched the original topology exactly because those graphs preserve every policy-used edge and their extra messages are ignored. No communication changed exercise and heat trajectories, but not in a uniformly beneficial direction across variables: for exercise it reduced heart-rate IAE by 25.475 and perfusion IAE by 80.335 while increasing lactate IAE by 17.165 and hydration IAE by 0.643. Combined exercise/heat showed the same broad trade-off. These are deterministic model outputs under the current fixed-reference metric, not evidence that fewer edges are generally better. More edges do not automatically improve coordination.

## Evaluation definitions

Every physics step contributes to metrics using the post-transition sample (right Riemann sum):

- Normalized error `e=(x-target)/scale`; IAE `sum(abs(e)*dt)` in seconds; peak absolute normalized error; signed final residual.
- Time outside tolerance in seconds; maximum above/below target in state units; transitions between opposite out-of-band sides (not a spectral oscillation analysis).
- Settling: after the final scheduled end, require at least 30 continuous simulated seconds inside the tolerance. Report the start of the latest uninterrupted in-band interval minus final end, once confirmed. Later exits revoke an earlier confirmation. Null = unrecovered or insufficient confirmation time. Baseline can settle at zero after confirmation. These per-variable values can differ.
- Effort `sum(control*dt)` across all applied controls; variation `sum(abs(u_t-u_previous))`; saturation counts actuator-seconds with control near 1, not seconds when the total shared capacity binds.
- Sent/delivered/expired counts, mean delivery age; accepted/partial/rejected requests; fulfilled grant intervals; clipping count.
- Mean IAE is a convenience mean across all 11 states, not a clinical health score. Hb is an externally forced variable and insulin effect is a mediator, so always inspect per-variable metrics before ranking conditions.

Matched conditions use the same engine/configuration except named mode/ablation. No randomness is used. Repeating identical runs tests determinism, not independent sampling; no confidence intervals or statistical significance are implied. Default traces every 30s are for comparison plots only; metric integration remains at dt. Reports include every effective configuration and model version. Python results must not be mixed with these outputs.

## Milestone 5: Signal Temporal Logic monitoring

The reusable, structured monitor is in [`web/verification/stl.js`](../web/verification/stl.js); the named physiological properties are in [`web/verification/properties.js`](../web/verification/properties.js). Formula objects are constructed through `predicate`, `not`, `and`, `or`, `always`, `eventually`, and `until`; arbitrary text is never parsed or executed. Predicate comparisons support `>=`, `<=`, `>`, and `<`.

For an atomic predicate, robustness is the signed distance in the signal's own units: `rho(x >= c,t)=x(t)-c`, `rho(x <= c,t)=c-x(t)`. Strict comparisons use the same signed distance; at equality the result is boundary and its Boolean predicate is false. Negation negates robustness, conjunction takes `min`, disjunction takes `max`, Always takes the minimum in its interval, Eventually takes the maximum, and bounded Until takes the maximum over witnesses of the minimum of the right predicate at the witness and the left predicate over the prefix. The Until prefix is closed: the left formula must hold at every sample from the evaluation time through and including the witness. A non-strict predicate is Boolean-satisfied at robustness zero. Outputs preserve both the sign-class status (`satisfied`, `violated`, `boundary`, `unknown`) and a Boolean `satisfied` field; a strict predicate exactly on its threshold has boundary status and Boolean false.

The monitor evaluates recorded samples in simulated seconds. Temporal windows use actual timestamps, include both bounds when a sample lies on them, and do not interpolate between samples. Nonuniform spacing is supported. An evaluation timestamp must match a recorded sample (within a small floating-point timestamp tolerance); a window with no samples, a missing/nonfinite signal, an unsupported timestamp, or a required horizon beyond the final observation returns `unknown` with no numeric robustness. It never clips an incomplete window or turns it into a pass/fail result. Nested formulas require the full summed future horizon. Critical timestamps identify the sample limiting the robustness; Eventually and Until also report their maximizing witness where available.

### Named educational properties

| ID | Formula | Meaning / anchor |
|---|---|---|
| `oxygen_safety` | `G_[0,T](spo2 >= 94)` | SpO2 remains at least 94% over the complete recorded run. `T` is the actual recorded span. |
| `temperature_safety` | `G_[0,T]((temperature >= 35) AND (temperature <= 39))` | Temperature remains in the illustrative 35–39 °C envelope. |
| `heart_rate_safety` | `G_[0,T]((heartRate >= 45) AND (heartRate <= 130))` | Heart rate remains in the illustrative 45–130 bpm envelope. |
| `temperature_recovery` | `F_[0,180]((temperature >= 36.5) AND (temperature <= 37.5))` | Temperature reaches the target band within 180 seconds after its recovery anchor. |
| `oxygen_recovery` | `F_[0,180](spo2 >= 95)` | SpO2 reaches 95% within 180 seconds after its recovery anchor. |
| `temperature_until_recovery` | `(temperature <= 39) U_[0,180] (temperature <= 37.5)` | Upper temperature condition holds through a witness at or below 37.5 °C. |

These numerical thresholds and robustness margins are illustrative educational monitor parameters, not universal clinical thresholds or a health score. SpO2 robustness is in percentage points, temperature in °C, and heart rate in bpm. Do not combine them into a dimensionless score without an explicit normalization model.

Recovery anchors use the end of the latest scheduled disturbance relevant to that signal. Temperature relevance includes exercise, heat, fluid loss and an environment event that changes ambient temperature, humidity, or wind from the base environment. Oxygen relevance includes exercise, oxygen fault, hemoglobin loss and an environment event that changes oxygen availability from the base environment. When relevant events overlap, the latest end is used, so recovery time begins only after all such scheduled inputs have ended. A missing relevant event produces `unknown`; so does an anchor with fewer than 180 observed seconds remaining. Recovery is never evaluated from t=0 merely because that is the beginning of the run. Until is evaluated from the temperature recovery anchor and only expresses the stated bounded relationship. Eventually establishes that the target was reached at least once; it does not establish sustained recovery. These properties remain separate from the existing recovery-time metric.

### Worked robustness example

Take samples `(t=0, temperature=37.2 °C)` and `(t=5, temperature=38.4 °C)`. For `G_[0,5](temperature <= 38)`, the atomic margins are `38-37.2=+0.8 °C` and `38-38.4=-0.4 °C`. The Always robustness is their minimum, `-0.4 °C`, determined at t=5; the formula is violated. For `F_[0,5](temperature <= 38)` on the same data, robustness is the maximum, `+0.8 °C`, determined at t=0; it is satisfied because the predicate held at least once.

### Reproducible five-scenario study

`compareSTLStudy(900)` uses the same cooperative v2.1 baseline in each condition: `dt=1s`, temperate base environment, original communication graph, message delay 0, TTL 30s, memory/messages/coordination enabled, greedy allocation, capacity 1. Disturbances use the existing presets: exercise magnitude 0.7, heat magnitude 0.8, and combined exercise 0.8 plus heat 1.0, each from 60–360s. The low-oxygen scenario switches categorically to the existing `low_oxygen` environment from 60–360s. The runner captures the initial state and each physics-step state from the same simulation execution; evaluating STL does not rerun or alter the physiological trajectory. Results are saved at [`results/browser_v2.1_milestone5_stl_robustness.json`](../results/browser_v2.1_milestone5_stl_robustness.json).

| Scenario | Mean IAE (fixed resting reference) | Oxygen safety rho | Temperature safety rho | Heart-rate safety rho | Recovery observations |
|---|---:|---:|---:|---:|---|
| Neutral baseline | 0.000 | +2.822 % points | +2.000 °C | +27 bpm | Recovery and Until unknown: no disturbance anchor. |
| Exercise | 81.200 | +2.708 % points | +1.650 °C | +27 bpm | Temp F +0.425 °C at 540s; O2 F +2.049 % points at 449s; Until +0.425 °C with witness 540s. |
| Heat | 22.003 | +2.822 % points | +1.447 °C | +27 bpm | Temp F +0.384 °C and Until +0.384 °C at witness 540s; O2 recovery unknown (no O2-relevant event). |
| Low-oxygen environment | 34.572 | +2.278 % points | +2.000 °C | +27 bpm | O2 F +1.797 % points at witness 540s; temperature recovery/Until unknown (no temperature-relevant event). |
| Exercise + heat | 111.790 | +2.691 % points | +0.880 °C | +27 bpm | Temp F +0.239 °C and Until +0.239 °C at witness 540s; O2 F +2.079 % points at 449s. |

All safety properties that had complete traces were satisfied in this run; no dynamics or thresholds were tuned to force a violation. Violated behavior is covered with independent synthetic test traces. Mean IAE remains the pre-existing fixed-reference metric and is not derived from STL robustness. The monitor is a post-run verification layer, not an STL-based controller, model predictive controller, clinical monitor, or continuous-time proof. The results are only as complete as the sampled trace; browser playback history is normally recorded every five seconds, while the reproducible study captures each physics tick.

## Provenance and evidence limits

- [Bergman, 2021, *Origins and History of the Minimal Model of Glucose Regulation*](https://pmc.ncbi.nlm.nih.gov/articles/PMC7917251/) explains the importance of delayed insulin action and empirical model validation. V2's first-order insulin-effect proxy is qualitatively inspired by delay, **not an implementation of the fitted Bergman model**. None of its numerical coefficients were imported as validated human parameters.
- [NCBI/StatPearls: oxygen transport](https://www.ncbi.nlm.nih.gov/books/NBK525974/) is background for oxygen-content relationships, not validation of the coupled system. The browser source may require an access check. Hill parameters and relative perfusion coupling remain simplifications.
- All remaining controller gains, restoration rates, environmental coefficients, resource rules and tolerances are explicit project assumptions. They have software/regression checks, not clinical calibration. No forum assertion is treated as validation.

See [demo instructions](REALTIME_WEB_DEMO.md) for tests, launching, demo sequence and limitations. The new contract is deliberately reviewable before an academic submission or expansion into another development phase.

## Milestone 6: Epistemic logic and agent knowledge

The browser adds an offline finite possible-world monitor in `web/verification/epistemic.js`. It does not change the physiology, policy, message bus, topology, allocator or STL monitor. Its model is

`M = (W, {~i}, V)`

where `W` is a finite set of identified worlds, `V` gives every supported proposition a Boolean value in every world, and worlds `w ~i v` exactly when agent `i` has the same permitted local information in both. Equality of signatures makes each relation reflexive, symmetric and transitive (S5). `K_i(phi)` holds at `w` only if `phi` holds in every world in `i`'s equivalence class. A proposition true in the actual world can still be unknown to an agent.

### World abstraction and observation signatures

The default builder enumerates 16 combinations of four binary status propositions:

| Proposition | Educational abstraction |
| --- | --- |
| `oxygen_unsafe` | Derived SpO2 `< 94%`, aligned with the STL oxygen-safety threshold. Respiratory directly observes PaO2, and the model derives SpO2 from it. |
| `temperature_high` | Core temperature `> 39 °C`, aligned with the upper temperature safety boundary. |
| `hydration_low` | Hydration `< 0.96`, the browser model's hydration target (1.0) minus tolerance (0.04). |
| `perfusion_low` | Perfusion `< 0.9`, the model target (1.0) minus tolerance (0.1). |

These are status abstractions, not claims about clinical limits. For a proposition matching the selected actual status, the builder preserves the exact actual numeric observation. It changes only the corresponding signal for counterfactual status values. To avoid making cardiovascular oxygen delivery an unjustified oxygen sensor, hidden hemoglobin is adjusted in counterfactual worlds to keep its observed oxygen-delivery value fixed across oxygen-status alternatives (while perfusion is varied consistently). That adjustment constructs an educational information-confounding example; it is not a physiological equation or new model assumption. World IDs are deterministic status tuples (`o…-t…-h…-p…`).

The signature is projected from the real `AGENT_SPECS` fields and rounded to six decimal places for stable comparisons:

| Agent | Permitted state observations |
| --- | --- |
| Respiratory | `paO2`, `co2` |
| Cardiovascular | `perfusion`, `oxygenDelivery` |
| Metabolic | `glucose`, `lactate` |
| Renal | `hydration` |
| Nervous / autonomic | `temperature`, `heartRate` |

The engine may know global state; the offline monitor uses that state only to identify the actual abstract world. No global state is inserted into an agent or its policy. In the worked status construction, worlds with the same permitted numeric observations remain indistinguishable even when hidden temperature, oxygen, hydration or perfusion status differs. For example, two worlds with identical respiratory `paO2` and `co2` but different `temperature_high` values both remain in Respiratory's information class. Conversely, worlds differing in directly observed temperature are distinguishable to Nervous.

### Formula language and message semantics

Structured formula objects support atoms (`proposition`), `not`, `and`, `or`, individual knowledge (`knows` / `K_i`), everyone-knows (`everyone` / `E_G`) and distributed knowledge (`distributed` / `D_G`). There is no text parser, `eval`, or common-knowledge operator. `E_G(phi)` means each group member individually knows `phi`. `D_G(phi)` evaluates `phi` over the intersection of the members' information classes; it can hold even when no member individually knows `phi`.

The message bus payload is `{ urgency, observation }`. `Agent.summary()` sends the sender's declared local observation and filtered urgency. A signature includes only messages actually delivered to that recipient which are available at the evaluation time (`deliveredAt <= time <= expiresAt`), keeping the latest fresh message per sender as the bus inbox does. Queued messages and expired or stale messages are excluded. The monitor treats sender observation fields as truthful reports of the sender's observation at message time. It includes urgency as available information but assigns it no proposition semantics: a high heuristic score does not prove a physiological threshold. A zero-delay report sent at the evaluation timestamp is varied across counterfactual worlds according to that sender's permitted observation and can establish current-time knowledge. Older or delayed reports are preserved as historical content but held constant across counterfactual current worlds; without a temporal transition model they do not establish current-state thresholds. The topology comparison uses zero-delay messages and a matching state timestamp, so the sender report and evaluated abstract state refer to the same decision time.

Recipients currently receive the full payload, but policies use only selected peers' urgency values. They do not use the payload observation to change actions or store it in a separate message memory. The epistemic module models what delivered content is available for analysis, not what a policy has inferred or acted upon. Agent urgency/belief fields remain heuristic filtered errors, distinct from S5 knowledge. The MessageBus retains delivered inbox entries until TTL filtering makes them unavailable; there is no additional recipient-forgetting model.

### Named examples and metrics

The property library includes Respiratory oxygen-status knowledge, Respiratory temperature ignorance, Nervous temperature-status knowledge, Renal hydration-status knowledge, Cardiovascular perfusion-status knowledge, Nervous hydration knowledge from a Renal report, and Nervous oxygen ignorance. “Knows whether” is represented as `K_i(p) OR K_i(NOT p)`, so it is true when the agent knows either the proposition or its negation. “Cannot determine” requires that neither side is known.

Worked two-world example: let `w1` have `oxygen_unsafe=true, temperature_high=true` and `w2` have `oxygen_unsafe=true, temperature_high=false`. Suppose both worlds give Respiratory the same `(paO2, co2)` values. Then `w1 ~respiratory w2`, so `K_respiratory(temperature_high)` is false at `w1`, even though `temperature_high` is actually true there. If Nervous observes different temperature values in `w1` and `w2`, they are not indistinguishable to Nervous, which can know the temperature proposition. This is why actual truth alone is not evidence of agent knowledge.

The monitor reports actual world ID and monitor-only truth, each agent's permitted observation signature, active delivered messages, compatible world identifiers/count, per-proposition status (`known_true`, `known_false`, `unknown`), and named formula truth. `unknown` means the proposition varies across compatible worlds; malformed worlds, missing required fields and invalid formulas are rejected with explicit errors rather than silently mapped to unknown. Metrics include the finite world count, per-agent class size, number of worlds eliminated by fresh delivered-message information (`class size without messages - class size with messages`), and count of agent/proposition pairs known true or known false. Class size is a count, not Shannon entropy; no probability distribution is defined. These measures do not replace IAE, recovery, STL robustness or resource allocation cost.

### Reproducible M6 study

`compareEpistemicStudy()` runs a neutral baseline, combined exercise/heat, oxygen-fault and fluid-loss scenarios at documented points, then compares the original, no-communication, bidirectional-ring and fully connected graphs at t=5 seconds in the same neutral actual world. Disturbed scenarios use neutral mode to isolate scheduled inputs from agent control; they use the same model configuration, with only the schedule and analysis time varying. The topology conditions use communicating mode, zero delay, TTL 30 seconds and the same starting physiology. Study output is saved to [`results/browser_v2.1_milestone6_epistemic_study_v2.json`](../results/browser_v2.1_milestone6_epistemic_study_v2.json); rerunning the study produces the same report.

In the matched topology case, Cardiovascular changes from `unknown` to `known_false` for `oxygen_unsafe` when a Respiratory observation is actually delivered. Nervous changes from `unknown` to `known_false` for `hydration_low` when the Renal summary is actually delivered. Nervous also learns oxygen status in the ring and fully connected runs because a Respiratory report is delivered there. The no-communication graph does not create these message-derived results. All compared topology runs have identical monitor-visible actual state and status at t=5.

The disturbance examples use neutral mode so the observed change comes from the scheduled input rather than a control response. At t=600 in combined exercise/heat, temperature is 39.675 °C and Nervous knows `temperature_high`. At t=300 under oxygen fault, SpO2 is 93.831% and Respiratory knows `oxygen_unsafe`. At t=180 under fluid loss, hydration is 0.954 and Renal knows `hydration_low`. These are model run values, not clinical thresholds or outcome claims.

| Topology | Active delivered inbox messages at t=5 | Cardiovascular class size / oxygen status | Nervous class size / hydration status | Nervous oxygen status |
| --- | ---: | --- | --- | --- |
| Original | 3 | 4 / known false | 4 / known false | unknown |
| No communication | 0 | 8 / unknown | 8 / unknown | unknown |
| Bidirectional ring | 10 | 4 / known false | 2 / known false | known false |
| Fully connected | 20 | 1 / known false | 1 / known false | known false |

Additional messages can refine classes without changing physiology; many topologies produce the same result for a recipient because its existing policy ignores those senders, and urgency alone proves no status proposition. The study does not claim communication improves physiological performance.

This is an educational finite abstraction, not a complete theory of human medical knowledge, a model of real clinicians or a proof that agents reason internally using epistemic logic. Its conclusions depend on selected thresholds, finite signal alternatives, exact observation projection and the explicitly stated truthful-report assumption. It has no probability model, no uncertain sensor-noise model and no message-forgetting semantics beyond existing TTL.
