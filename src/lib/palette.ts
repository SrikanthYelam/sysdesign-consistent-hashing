/**
 * Categorical hues in a fixed order, chosen so neighbours stay distinct under
 * colour-vision deficiency on slate-950. Colour follows the node's letter, so
 * a node never changes colour when others come and go.
 */
const NODE_COLORS = ['#338ced', '#e76624', '#00a888', '#d28e05', '#e24d8b', '#0aac23', '#9887ef', '#eb6263'];

export const nodeLetter = (nodeId: string) => nodeId.slice(-1);

export const nodeColor = (nodeId: string) =>
  NODE_COLORS[(nodeId.charCodeAt(nodeId.length - 1) - 65) % NODE_COLORS.length] ?? '#94a3b8';
