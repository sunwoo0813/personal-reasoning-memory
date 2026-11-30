export const flowTypes = {
 BRANCH: {label:'경로 분기', tag:'분기'},
 RETURNS: {label:'이전 단계로 돌아감', tag:'되돌아감'}
};

export function compareDecisionNodes(a,b) {
 return Date.parse(a.startedAt)-Date.parse(b.startedAt)||a.sequence-b.sequence||a.position-b.position||a.id.localeCompare(b.id);
}

export function canLinkDecisionFlow(type,from,to) {
 if (!from || !to || from.id===to.id) return false;
 const order = compareDecisionNodes(from,to);
 return type==='BRANCH' ? order<0 : type==='RETURNS' && order>0;
}

export function layoutDecisionFlow(nodes,edges) {
 const parents = new Map(edges.filter(edge=>edge.type==='BRANCH').map(edge=>[edge.to,edge.from]));
 const laneById = new Map(), continued = new Set(), main = [];
 let laneCount = 1;
 for (const node of nodes) {
  const parent = parents.get(node.id);
  const parentLane = laneById.get(parent);
  let lane = 0;
  if (parentLane!==undefined) {
   lane = parentLane>0 && !continued.has(parent) ? parentLane : laneCount++;
   continued.add(parent);
  }
  if (lane===0) main.push(node.id);
  laneById.set(node.id,lane);
 }
 return {laneById,laneCount,main};
}
