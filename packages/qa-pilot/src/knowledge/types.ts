export type KnowledgeCategory =
  | 'ui_pattern'
  | 'business_rule'
  | 'auth_flow'
  | 'api_contract'
  | 'known_defect'
  | 'flaky_workaround'
  | 'test_data'
  | 'heuristic';

export type KnowledgeSource =
  | 'auto_run'
  | 'auto_inspect'
  | 'oracle'
  | 'manual'
  | 'seed';

export type KnowledgeStatus =
  | 'active'
  | 'stale'
  | 'needs_review'
  | 'superseded'
  | 'archived';

export type StructuralNodeType =
  | 'app'
  | 'env'
  | 'page'
  | 'suite'
  | 'case'
  | 'role';

export type GraphNodeType = StructuralNodeType | 'knowledge';

export type EdgeRelationType =
  | 'BELONGS_TO_APP'
  | 'SCOPED_TO_ENV'
  | 'APPLIES_TO_PAGE'
  | 'USED_IN_SUITE'
  | 'VERIFIED_BY_CASE'
  | 'REQUIRES_ROLE'
  | 'RELATES_TO'
  | 'MITIGATES'
  | 'CAUSED_BY'
  | 'SUPERSEDES';

export interface KnowledgeMetrics {
  baseWeight: number;
  effectiveWeight: number;
  confidence: number;
  hitCount: number;
  successCount: number;
  failCount: number;
  lastUsedAt: string;
  createdAt: string;
  updatedAt: string;
}

export interface KnowledgeNode {
  id: string;
  nodeType: 'knowledge';
  title: string;
  content: string;
  appId: string;
  environment: string;
  category: KnowledgeCategory;
  tags: string[];
  urlPattern?: string;
  source: KnowledgeSource;
  status: KnowledgeStatus;
  pinned: boolean;
  metrics: KnowledgeMetrics;
}

export interface StructuralNode {
  id: string;
  nodeType: StructuralNodeType;
  label: string;
  metadata?: Record<string, string | number | boolean>;
  createdAt: string;
  updatedAt: string;
}

export type GraphNode = KnowledgeNode | StructuralNode;

export interface KnowledgeEdge {
  id: string;
  source: string;
  target: string;
  relation: EdgeRelationType;
  weight: number;
  coOccurrenceCount: number;
  createdAt: string;
  lastReinforcedAt: string;
}

export interface KnowledgeConfig {
  appAliases: Record<string, string>;
  syncMarkdownNotes: boolean;
}

export interface KnowledgeGraphData {
  version: string;
  updatedAt: string;
  nodes: Record<string, GraphNode>;
  edges: Record<string, KnowledgeEdge>;
}

export interface KnowledgeUpsertInput {
  id?: string;
  title: string;
  content: string;
  appId?: string;
  environment?: string;
  category?: KnowledgeCategory;
  tags?: string[];
  url?: string;
  urlPattern?: string;
  source?: KnowledgeSource;
  pinned?: boolean;
  suiteId?: string;
  caseId?: string;
  role?: string;
  relatedNodeIds?: string[];
  /**
   * Default false: prevents linking knowledge across independent apps.
   * Set true ONLY when the user explicitly requests cross-app linkage in the chat session.
   */
  allowCrossAppLinks?: boolean;
  crossAppReason?: string;
  supersedesId?: string;
}

export interface KnowledgeQueryOptions {
  query?: string;
  appId?: string;
  environment?: string;
  category?: KnowledgeCategory;
  url?: string;
  tags?: string[];
  includeStale?: boolean;
  includeArchived?: boolean;
  minWeight?: number;
  limit?: number;
  expandHops?: number;
}

export interface LinkedContextItem {
  nodeId: string;
  nodeType: GraphNodeType;
  label: string;
  relation: EdgeRelationType;
  edgeWeight: number;
}

export interface RankedKnowledgeHit {
  node: KnowledgeNode;
  score: number;
  scopeScore: number;
  textScore: number;
  links: LinkedContextItem[];
}

export interface KnowledgeRecallResult {
  hits: RankedKnowledgeHit[];
  totalCandidates: number;
  recalledIds: string[];
  summaryText: string;
}

export interface KnowledgeFeedbackInput {
  nodeId: string;
  outcome: 'helpful' | 'outdated' | 'wrong' | 'pin' | 'unpin' | 'archive' | 'supersede';
  note?: string;
  supersededById?: string;
}

export interface KnowledgeStats {
  totalNodes: number;
  knowledgeCount: number;
  structuralCount: number;
  totalEdges: number;
  byApp: Record<string, number>;
  byEnvironment: Record<string, number>;
  byCategory: Record<string, number>;
  byStatus: Record<string, number>;
  topWeighted: Array<{
    id: string;
    title: string;
    appId: string;
    environment: string;
    category: KnowledgeCategory;
    effectiveWeight: number;
    hitCount: number;
    status: KnowledgeStatus;
  }>;
  needsReview: Array<{
    id: string;
    title: string;
    appId: string;
    environment: string;
    failCount: number;
    effectiveWeight: number;
    status: KnowledgeStatus;
  }>;
}
