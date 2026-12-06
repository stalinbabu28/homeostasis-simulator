import {AGENT_SPECS} from '../core/contracts.js';

export const NODE_ORDER=Object.freeze(AGENT_SPECS.map(agent=>agent.id));
const originalEdges=[['respiratory','cardiovascular'],['cardiovascular','respiratory'],['renal','nervous']];
const ringEdges=NODE_ORDER.flatMap((node,i)=>{
  const next=NODE_ORDER[(i+1)%NODE_ORDER.length];return [[node,next],[next,node]];
});
const completeEdges=NODE_ORDER.flatMap(from=>NODE_ORDER.filter(to=>to!==from).map(to=>[from,to]));
export const TOPOLOGY_NAMES=Object.freeze(['original','no_communication','bidirectional_ring','fully_connected','custom']);
const PRESETS=Object.freeze({original:originalEdges,no_communication:[],bidirectional_ring:ringEdges,fully_connected:completeEdges});

export function validateTopology(definition){
  if(!definition||typeof definition!=='object'||Array.isArray(definition)||!Array.isArray(definition.nodes)||!Array.isArray(definition.edges))throw new Error('Topology must define node and edge arrays');
  if(definition.name!==undefined&&typeof definition.name!=='string')throw new Error('Topology name must be a string');
  if(definition.nodes.length!==NODE_ORDER.length||new Set(definition.nodes).size!==NODE_ORDER.length||NODE_ORDER.some(id=>!definition.nodes.includes(id)))throw new Error('Topology must contain each known agent exactly once');
  const seen=new Set(),edges=[];
  for(const edge of definition.edges){
    if(!Array.isArray(edge)||edge.length!==2)throw new Error('Each topology edge must be a [sender, receiver] pair');
    const [from,to]=edge;
    if(!NODE_ORDER.includes(from)||!NODE_ORDER.includes(to))throw new Error(`Unknown topology agent in edge ${String(from)} -> ${String(to)}`);
    if(from===to)throw new Error('Self-loops are not supported');
    const key=`${from}\u0000${to}`;if(seen.has(key))throw new Error(`Duplicate topology edge ${from} -> ${to}`);
    seen.add(key);edges.push([from,to]);
  }
  const order=new Map(NODE_ORDER.map((id,i)=>[id,i]));
  edges.sort((a,b)=>order.get(a[0])-order.get(b[0])||order.get(a[1])-order.get(b[1]));
  return Object.freeze({name:definition.name||'custom',nodes:NODE_ORDER,edges:Object.freeze(edges.map(edge=>Object.freeze(edge)))});
}

export function createTopology(name='original',customEdges){
  if(!TOPOLOGY_NAMES.includes(name))throw new Error(`Unknown topology: ${name}`);
  if(name==='custom')return validateTopology({name, nodes:NODE_ORDER, edges:customEdges});
  if(customEdges!==undefined)throw new Error('Custom edges may only be supplied for the custom topology');
  return validateTopology({name,nodes:NODE_ORDER,edges:PRESETS[name]});
}

export function adjacencyMatrix(topology){
  const graph=validateTopology(topology),index=new Map(graph.nodes.map((id,i)=>[id,i]));
  const matrix=graph.nodes.map(()=>graph.nodes.map(()=>0));
  for(const [from,to] of graph.edges)matrix[index.get(from)][index.get(to)]=1;
  return matrix;
}

export function degreeMetrics(topology){
  const graph=validateTopology(topology),inDegree=Object.fromEntries(graph.nodes.map(id=>[id,0])),outDegree=Object.fromEntries(graph.nodes.map(id=>[id,0]));
  for(const [from,to] of graph.edges){outDegree[from]++;inDegree[to]++;}
  return {inDegree,outDegree};
}

export function reachableFrom(topology,source){
  const graph=validateTopology(topology);if(!graph.nodes.includes(source))throw new Error(`Unknown reachability source: ${source}`);
  const adjacency=new Map(graph.nodes.map(id=>[id,[]]));for(const [from,to] of graph.edges)adjacency.get(from).push(to);
  const seen=new Set([source]),queue=[source];for(let i=0;i<queue.length;i++)for(const next of adjacency.get(queue[i]))if(!seen.has(next)){seen.add(next);queue.push(next);}
  return graph.nodes.filter(id=>seen.has(id));
}

export function weaklyConnectedComponents(topology){
  const graph=validateTopology(topology),neighbors=new Map(graph.nodes.map(id=>[id,new Set()]));
  for(const [from,to] of graph.edges){neighbors.get(from).add(to);neighbors.get(to).add(from);}
  const seen=new Set(),components=[];
  for(const start of graph.nodes)if(!seen.has(start)){const queue=[start],component=[];seen.add(start);for(let i=0;i<queue.length;i++){const node=queue[i];component.push(node);for(const next of graph.nodes)if(neighbors.get(node).has(next)&&!seen.has(next)){seen.add(next);queue.push(next);}}components.push(component);}
  return components;
}

export function stronglyConnectedComponents(topology){
  const graph=validateTopology(topology),adj=new Map(graph.nodes.map(id=>[id,[]])),rev=new Map(graph.nodes.map(id=>[id,[]]));
  for(const [from,to] of graph.edges){adj.get(from).push(to);rev.get(to).push(from);}
  const seen=new Set(),finish=[];
  const visit=node=>{seen.add(node);for(const next of adj.get(node))if(!seen.has(next))visit(next);finish.push(node);};
  for(const node of graph.nodes)if(!seen.has(node))visit(node);
  seen.clear();const components=[];
  const collect=(node,component)=>{seen.add(node);component.push(node);for(const next of rev.get(node))if(!seen.has(next))collect(next,component);};
  for(const node of finish.reverse())if(!seen.has(node)){const component=[];collect(node,component);component.sort((a,b)=>graph.nodes.indexOf(a)-graph.nodes.indexOf(b));components.push(component);}
  return components;
}

export function graphMetrics(topology){
  const graph=validateTopology(topology),degrees=degreeMetrics(graph),weak=weaklyConnectedComponents(graph),strong=stronglyConnectedComponents(graph);
  const isolated=graph.nodes.filter(id=>degrees.inDegree[id]===0&&degrees.outDegree[id]===0),possible=graph.nodes.length*(graph.nodes.length-1);
  return {nodeOrder:[...graph.nodes],adjacencyMatrix:adjacencyMatrix(graph),edgeCount:graph.edges.length,density:possible?graph.edges.length/possible:0,
    inDegree:degrees.inDegree,outDegree:degrees.outDegree,reachable:Object.fromEntries(graph.nodes.map(id=>[id,reachableFrom(graph,id)])),
    weaklyConnectedComponents:weak,stronglyConnectedComponents:strong,weaklyConnected:weak.length<=1,stronglyConnected:strong.length<=1,
    isolatedNodes:isolated.length,isolatedAgentIds:isolated};
}
