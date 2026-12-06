// Undirected communication graphs for v3 consensus (contract §6). Works for an arbitrary node list; the v3
// default is the five agents in contract order. v2.1 communication/topology.js is not used: it is fixed to the
// v2.1 node set (M0 decision 2).
//   Laplacian L = D − A. Metropolis–Hastings mixing W_ij = 1/(1 + max(d_i, d_j)) for each edge {i,j},
//   W_ii = 1 − Σ_j W_ij. W is symmetric, nonnegative and doubly stochastic for any undirected graph.
//   λ2(L): algebraic connectivity (0 iff disconnected). Spectral gap of W: 1 − max_{k≥2} |λ_k(W)|
//   (eigenvalues sorted by magnitude-relevant order; 0 iff disconnected because λ = 1 then repeats).
import {AGENT_IDS} from '../core/contract.js';
import {symmetricEigenvalues} from '../environment/linearize.js';

const [RESP, CARDIO, META, RENAL, NERV] = AGENT_IDS;
export const TOPOLOGY_EDGES = Object.freeze({
  original_sym: [[RESP, CARDIO], [RENAL, NERV]],
  ring: [[RESP, CARDIO], [CARDIO, META], [META, RENAL], [RENAL, NERV], [NERV, RESP]],
  full: AGENT_IDS.flatMap((a, i) => AGENT_IDS.slice(i + 1).map(b => [a, b])),
  // Sparse connected graph used only in tests and the M3 rate comparison (not a contract topology).
  path: [[RESP, CARDIO], [CARDIO, META], [META, RENAL], [RENAL, NERV]],
});
export const TOPOLOGY_NAMES_V3 = Object.freeze(['original_sym', 'ring', 'full']);

// Build a validated undirected graph. `spec` is a topology name or an edge list [[a,b],...].
export function createGraph(spec, nodes = AGENT_IDS) {
  const name = typeof spec === 'string' ? spec : 'custom';
  const edgeList = typeof spec === 'string' ? TOPOLOGY_EDGES[spec] : spec;
  if (!Array.isArray(edgeList)) throw new Error(`Unknown topology ${spec}`);
  if (new Set(nodes).size !== nodes.length || nodes.length === 0) throw new Error('Nodes must be distinct and non-empty');
  const index = new Map(nodes.map((id, i) => [id, i]));
  const n = nodes.length, adjacency = nodes.map(() => Array(n).fill(0)), seen = new Set(), edges = [];
  for (const e of edgeList) {
    if (!Array.isArray(e) || e.length !== 2) throw new Error('Each edge must be a pair');
    const [a, b] = e;
    if (!index.has(a) || !index.has(b)) throw new Error(`Unknown node in edge ${a}–${b}`);
    if (a === b) throw new Error('Self-loops are not allowed');
    const [i, j] = [index.get(a), index.get(b)].sort((x, y) => x - y), key = `${i},${j}`;
    if (seen.has(key)) throw new Error(`Duplicate undirected edge ${a}–${b}`);
    seen.add(key); edges.push([nodes[i], nodes[j]]); adjacency[i][j] = adjacency[j][i] = 1;
  }
  edges.sort((x, y) => index.get(x[0]) - index.get(y[0]) || index.get(x[1]) - index.get(y[1]));
  const neighbors = Object.fromEntries(nodes.map((id, i) => [id, nodes.filter((_, j) => adjacency[i][j])]));
  return Object.freeze({name, nodes: [...nodes], edges, adjacency, neighbors, degree: adjacency.map(r => r.reduce((s, v) => s + v, 0))});
}

export function laplacian(g) {
  return g.adjacency.map((row, i) => row.map((a, j) => (i === j ? g.degree[i] : -a)));
}

export function metropolisWeights(g) {
  const n = g.nodes.length, W = g.adjacency.map(() => Array(n).fill(0));
  for (let i = 0; i < n; i++) {
    for (let j = 0; j < n; j++) if (g.adjacency[i][j]) W[i][j] = 1 / (1 + Math.max(g.degree[i], g.degree[j]));
    W[i][i] = 1 - W[i].reduce((s, v) => s + v, 0);
  }
  return W;
}

// Connected components (node ids, contract order within and across components).
export function components(g) {
  const n = g.nodes.length, seen = Array(n).fill(false), out = [];
  for (let s = 0; s < n; s++) if (!seen[s]) {
    const queue = [s], comp = []; seen[s] = true;
    for (let q = 0; q < queue.length; q++) { const i = queue[q]; comp.push(i); for (let j = 0; j < n; j++) if (g.adjacency[i][j] && !seen[j]) { seen[j] = true; queue.push(j); } }
    out.push(comp.sort((a, b) => a - b).map(i => g.nodes[i]));
  }
  return out;
}
export const isConnected = g => components(g).length === 1;

// Algebraic connectivity λ2(L) (second-smallest Laplacian eigenvalue; Jacobi solver from M2).
export function lambda2(g) {
  const ev = symmetricEigenvalues(laplacian(g));
  return ev.length < 2 ? 0 : Math.max(0, ev[1]); // tiny negative round-off → 0
}

// Spectral gap of W: 1 − second-largest eigenvalue magnitude (SLEM). Pure consensus error contracts by SLEM per round.
export function spectralGap(W) {
  const mags = symmetricEigenvalues(W).map(Math.abs).sort((a, b) => b - a);
  return mags.length < 2 ? 1 : 1 - mags[1];
}

export function graphReport(spec) {
  const g = createGraph(spec), W = metropolisWeights(g);
  return {topology: g.name === 'custom' ? 'custom' : spec, edges: g.edges, components: components(g), connected: isConnected(g),
    lambda2L: lambda2(g), spectralGapW: spectralGap(W), edgeCount: g.edges.length};
}
