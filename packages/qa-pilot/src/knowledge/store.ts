import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import {
  EdgeRelationType,
  GraphNode,
  KnowledgeConfig,
  KnowledgeEdge,
  KnowledgeGraphData,
  KnowledgeNode,
  KnowledgeStats,
  StructuralNode,
  StructuralNodeType,
} from './types.js';
import { weightEngine } from './weightEngine.js';
import { globalRedactor } from '../security/redactor.js';

function findWorkspaceRoot(startDir: string): string {
  let cur = startDir;
  while (cur !== path.dirname(cur)) {
    if (
      fs.existsSync(path.join(cur, 'specs')) ||
      fs.existsSync(path.join(cur, '.agents')) ||
      fs.existsSync(path.join(cur, 'package.json'))
    ) {
      return cur;
    }
    cur = path.dirname(cur);
  }
  return startDir;
}

const DEFAULT_CONFIG: KnowledgeConfig = {
  appAliases: {},
  syncMarkdownNotes: true,
};

export class KnowledgeStore {
  private workspaceRoot: string;
  private knowledgeDir: string;
  private graphFile: string;
  private configFile: string;
  private notesDir: string;
  private cache: KnowledgeGraphData | null = null;

  constructor(workspaceRoot?: string) {
    this.workspaceRoot = workspaceRoot ? path.resolve(workspaceRoot) : findWorkspaceRoot(process.cwd());
    this.knowledgeDir = path.join(this.workspaceRoot, 'tests', 'knowledge');
    this.graphFile = path.join(this.knowledgeDir, 'graph.json');
    this.configFile = path.join(this.knowledgeDir, 'config.json');
    this.notesDir = path.join(this.knowledgeDir, 'notes');
  }

  public getWorkspaceRoot(): string {
    return this.workspaceRoot;
  }

  public getKnowledgeDir(): string {
    return this.knowledgeDir;
  }

  public getGraphFilePath(): string {
    return this.graphFile;
  }

  public ensureDirs(): void {
    if (!fs.existsSync(this.knowledgeDir)) {
      fs.mkdirSync(this.knowledgeDir, { recursive: true });
    }
  }

  public loadConfig(): KnowledgeConfig {
    if (!fs.existsSync(this.configFile)) {
      return { ...DEFAULT_CONFIG };
    }
    try {
      const parsed = JSON.parse(fs.readFileSync(this.configFile, 'utf8'));
      return {
        appAliases: parsed.appAliases || {},
        syncMarkdownNotes:
          typeof parsed.syncMarkdownNotes === 'boolean'
            ? parsed.syncMarkdownNotes
            : DEFAULT_CONFIG.syncMarkdownNotes,
      };
    } catch {
      return { ...DEFAULT_CONFIG };
    }
  }

  public loadGraph(forceReload = false): KnowledgeGraphData {
    if (this.cache && !forceReload) {
      return this.cache;
    }

    if (!fs.existsSync(this.graphFile)) {
      const empty: KnowledgeGraphData = {
        version: '1.0.0',
        updatedAt: new Date().toISOString(),
        nodes: {},
        edges: {},
      };
      this.cache = empty;
      return empty;
    }

    try {
      const raw = fs.readFileSync(this.graphFile, 'utf8');
      const parsed = JSON.parse(raw) as KnowledgeGraphData;
      if (!parsed.nodes) parsed.nodes = {};
      if (!parsed.edges) parsed.edges = {};
      this.cache = parsed;
      return parsed;
    } catch {
      const fallback: KnowledgeGraphData = {
        version: '1.0.0',
        updatedAt: new Date().toISOString(),
        nodes: {},
        edges: {},
      };
      this.cache = fallback;
      return fallback;
    }
  }

  public saveGraph(graph: KnowledgeGraphData): void {
    this.ensureDirs();
    graph.updatedAt = new Date().toISOString();
    this.cache = graph;

    const tmpPath = `${this.graphFile}.tmp`;
    fs.writeFileSync(tmpPath, JSON.stringify(graph, null, 2), 'utf8');
    fs.renameSync(tmpPath, this.graphFile);
  }

  public generateKnowledgeId(category: string): string {
    const shortCat = category.split('_')[0].slice(0, 4);
    const hash = crypto.randomBytes(4).toString('hex');
    return `kn_${shortCat}_${hash}`;
  }

  public structuralId(type: StructuralNodeType, key: string): string {
    const normalized = key
      .toLowerCase()
      .replace(/[^a-z0-9:/_-]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 80);
    return `${type}:${normalized || 'unknown'}`;
  }

  public edgeId(source: string, relation: EdgeRelationType, target: string): string {
    return `${source}__${relation}__${target}`;
  }

  public upsertStructuralNode(
    graph: KnowledgeGraphData,
    type: StructuralNodeType,
    key: string,
    label?: string,
    metadata?: Record<string, string | number | boolean>
  ): StructuralNode {
    const id = this.structuralId(type, key);
    const now = new Date().toISOString();
    const existing = graph.nodes[id] as StructuralNode | undefined;

    if (existing && existing.nodeType === type) {
      existing.label = globalRedactor.redact(label || existing.label);
      if (metadata) {
        existing.metadata = { ...(existing.metadata || {}), ...metadata };
      }
      existing.updatedAt = now;
      return existing;
    }

    const node: StructuralNode = {
      id,
      nodeType: type,
      label: globalRedactor.redact(label || key),
      metadata,
      createdAt: now,
      updatedAt: now,
    };
    graph.nodes[id] = node;
    return node;
  }

  public upsertEdge(
    graph: KnowledgeGraphData,
    source: string,
    relation: EdgeRelationType,
    target: string,
    initialWeight = 0.6
  ): KnowledgeEdge {
    const id = this.edgeId(source, relation, target);
    const now = new Date().toISOString();
    const existing = graph.edges[id];
    if (existing) {
      return weightEngine.reinforceEdge(existing, 0.04, now);
    }

    const edge: KnowledgeEdge = {
      id,
      source,
      target,
      relation,
      weight: Number(Math.max(0.1, Math.min(1.0, initialWeight)).toFixed(4)),
      coOccurrenceCount: 1,
      createdAt: now,
      lastReinforcedAt: now,
    };
    graph.edges[id] = edge;
    return edge;
  }

  public saveKnowledgeNode(graph: KnowledgeGraphData, node: KnowledgeNode): void {
    // Redact sensitive strings before persisting
    node.title = globalRedactor.redact(node.title);
    node.content = globalRedactor.redact(node.content);
    node.tags = Array.from(new Set(node.tags.map((t) => globalRedactor.redact(t.trim().toLowerCase())).filter(Boolean)));

    weightEngine.refreshNodeWeight(node);
    graph.nodes[node.id] = node;

    const config = this.loadConfig();
    if (config.syncMarkdownNotes) {
      this.syncMarkdownNote(graph, node);
    }
  }

  public syncMarkdownNote(graph: KnowledgeGraphData, node: KnowledgeNode): void {
    try {
      const appDir = path.join(this.notesDir, node.appId || 'global');
      if (!fs.existsSync(appDir)) {
        fs.mkdirSync(appDir, { recursive: true });
      }

      const linkedEdges = Object.values(graph.edges).filter(
        (e) => e.source === node.id || e.target === node.id
      );

      const linksSection =
        linkedEdges.length > 0
          ? linkedEdges
              .map((e) => {
                const otherId = e.source === node.id ? e.target : e.source;
                const other = graph.nodes[otherId];
                const otherLabel = other
                  ? other.nodeType === 'knowledge'
                    ? other.title
                    : other.label
                  : otherId;
                const dir = e.source === node.id ? '->' : '<-';
                return `- \`${dir} ${e.relation}\` **${otherLabel}** (\`${otherId}\`, weight: ${e.weight})`;
              })
              .join('\n')
          : '- *(Chưa có liên kết)*';

      const md = [
        '---',
        `id: ${node.id}`,
        `app: ${node.appId}`,
        `environment: ${node.environment}`,
        `category: ${node.category}`,
        `status: ${node.status}`,
        `pinned: ${node.pinned}`,
        `effective_weight: ${node.metrics.effectiveWeight}`,
        `confidence: ${node.metrics.confidence}`,
        `hits: ${node.metrics.hitCount}`,
        `success_fail: "${node.metrics.successCount}/${node.metrics.failCount}"`,
        `url_pattern: "${node.urlPattern || ''}"`,
        `tags: [${node.tags.join(', ')}]`,
        `last_used_at: "${node.metrics.lastUsedAt}"`,
        '---',
        '',
        `# ${node.title}`,
        '',
        node.content,
        '',
        '## Liên kết Đồ thị (Graph Links)',
        '',
        linksSection,
        '',
      ].join('\n');

      fs.writeFileSync(path.join(appDir, `${node.id}.md`), md, 'utf8');
    } catch {
      // Non-fatal: markdown sync should never break core JSON storage
    }
  }

  public getKnowledgeNodes(graph?: KnowledgeGraphData): KnowledgeNode[] {
    const g = graph || this.loadGraph();
    return Object.values(g.nodes).filter((n): n is KnowledgeNode => n.nodeType === 'knowledge');
  }

  public refreshAllWeights(nowMs: number = Date.now()): KnowledgeGraphData {
    const graph = this.loadGraph();
    for (const node of Object.values(graph.nodes)) {
      if (node.nodeType === 'knowledge') {
        weightEngine.refreshNodeWeight(node, nowMs);
      }
    }
    this.saveGraph(graph);
    return graph;
  }

  public computeStats(nowMs: number = Date.now()): KnowledgeStats {
    const graph = this.loadGraph();
    const allNodes = Object.values(graph.nodes);
    const knowledgeNodes = allNodes.filter((n): n is KnowledgeNode => n.nodeType === 'knowledge');

    const byApp: Record<string, number> = {};
    const byEnvironment: Record<string, number> = {};
    const byCategory: Record<string, number> = {};
    const byStatus: Record<string, number> = {};

    for (const kn of knowledgeNodes) {
      weightEngine.refreshNodeWeight(kn, nowMs);
      byApp[kn.appId] = (byApp[kn.appId] || 0) + 1;
      byEnvironment[kn.environment] = (byEnvironment[kn.environment] || 0) + 1;
      byCategory[kn.category] = (byCategory[kn.category] || 0) + 1;
      byStatus[kn.status] = (byStatus[kn.status] || 0) + 1;
    }

    const sortedByWeight = [...knowledgeNodes].sort(
      (a, b) => b.metrics.effectiveWeight - a.metrics.effectiveWeight
    );

    const topWeighted = sortedByWeight.slice(0, 10).map((kn) => ({
      id: kn.id,
      title: kn.title,
      appId: kn.appId,
      environment: kn.environment,
      category: kn.category,
      effectiveWeight: kn.metrics.effectiveWeight,
      hitCount: kn.metrics.hitCount,
      status: kn.status,
    }));

    const needsReview = knowledgeNodes
      .filter((kn) => kn.status === 'needs_review' || kn.status === 'stale')
      .sort((a, b) => b.metrics.failCount - a.metrics.failCount)
      .slice(0, 10)
      .map((kn) => ({
        id: kn.id,
        title: kn.title,
        appId: kn.appId,
        environment: kn.environment,
        failCount: kn.metrics.failCount,
        effectiveWeight: kn.metrics.effectiveWeight,
        status: kn.status,
      }));

    return {
      totalNodes: allNodes.length,
      knowledgeCount: knowledgeNodes.length,
      structuralCount: allNodes.length - knowledgeNodes.length,
      totalEdges: Object.keys(graph.edges).length,
      byApp,
      byEnvironment,
      byCategory,
      byStatus,
      topWeighted,
      needsReview,
    };
  }
}

export const knowledgeStore = new KnowledgeStore();
