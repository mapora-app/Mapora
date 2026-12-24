/**
 * @mapora/agent - the toolset an agent reads and edits a map through,
 * under the contract of ADR-0012, over a map other writers save too
 * (ADR-0021). Environment-free; the MCP server around it is `apps/cli`.
 *
 * Apache-2.0: the interop surface. See docs/06-licensing.md.
 */
export {
  changesBetween,
  describeChange,
  describeChanges,
  describeProposals,
  type Changes,
  type SettledPart,
  type TopicChange,
} from './changes.ts';
export { envelope, freshNonce, inert } from './envelope.ts';
export { escapeText, outlineOf, type Outline, type OutlineOptions } from './outline.ts';
export {
  TOOLS,
  TOOLS_VERSION,
  callTool,
  toolsFor,
  type ToolDefinition,
  type ToolResult,
} from './tools.ts';
export {
  checkSources,
  type FileState,
  type OutdatedSource,
  type ProjectFiles,
  type SourceCheck,
} from './sources.ts';
export {
  MAX_LINKED_MAPS,
  walkLinked,
  type ClosedLink,
  type Followed,
  type Linked,
  type LinkedMap,
  type MapReader,
} from './linked.ts';
export type { KnownMap, MapList } from './known.ts';
export { SharedMap } from './shared-map.ts';
export {
  AgentWorkspace,
  DIRECT_NOT_ALLOWED,
  type AgentIdentity,
  type AgentLevel,
  type WriteResult,
} from './workspace.ts';
