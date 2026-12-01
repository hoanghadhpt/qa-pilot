import {
  KnowledgeGraphData,
  KnowledgeNode,
  KnowledgeQueryOptions,
  KnowledgeRecallResult,
  LinkedContextItem,
  RankedKnowledgeHit,
} from './types.js';
import { KnowledgeStore, knowledgeStore } from './store.js';
import { knowledgeClassifier } from './classifier.js';
import { weightEngine } from './weightEngine.js';

export function tokenizeText(text: string): string[] {
  return text
    .toLowerCase()
    .normalize('NFC')
    .replace(/[^\p{L}\p{N}_/-]+/gu, ' ')
    .split(/\s+/)
    .filter((t) => t.length >= 2);
}

export function computeTokenJaccard(a: string, b: string): number {
  const setA = new Set(tokenizeText(a));
  const setB = new Set(tokenizeText(b));
  if (setA.size === 0 && setB.size === 0) return 1.0;
  if (setA.size === 0 || setB.size === 0) return 0.0;

  let intersection = 0;
  for (const token of setA) {
    if (setB.has(token)) intersection++;
  }
  const union = setA.size + setB.size - intersection;
  return union === 0 ? 0 : intersection / union;
}

export class KnowledgeRetriever {
  private store: KnowledgeStore;

  constructor(store: KnowledgeStore = knowledgeStore) {
    this.store = store;
  }

  public query(options: KnowledgeQueryOptions = {}): KnowledgeRecallResult {
    const graph = this.store.loadGraph();
    const config = this.store.loadConfig();
    const nowMs = Date.now();

    const targetApp = options.appId
      ? knowledgeClassifier.inferAppId(undefined, options.appId, config.appAliases, this.store.getWorkspaceRoot())
      : options.url
      ? knowledgeClassifier.inferAppId(options.url, undefined, config.appAliases, this.store.getWorkspaceRoot())
      : undefined;

    const targetEnv = options.environment
      ? knowledgeClassifier.inferEnvironment(undefined, options.environment)
      : options.url
      ? knowledgeClassifier.inferEnvironment(options.url)
      : undefined;

    const targetUrlPattern = options.url ? knowledgeClassifier.extractUrlPattern(options.url) : undefined;
    const minWeight = options.minWeight ?? 0.15;
    const limit = options.limit ?? 8;

    // 1. Filter candidate knowledge nodes
    const allKnowledge = this.store.getKnowledgeNodes(graph);
    const candidates: KnowledgeNode[] = [];

    for (const node of allKnowledge) {
      weightEngine.refreshNodeWeight(node, nowMs);

      if (node.status === 'superseded') continue;
      if (node.status === 'archived' && !options.includeArchived) continue;
      if (node.status === 'stale' && options.includeStale === false) continue;
      if (node.metrics.effectiveWeight < minWeight) continue;

      if (options.category && node.category !== options.category) continue;

      if (targetApp && node.appId !== targetApp && node.appId !== 'global') continue;
      if (targetEnv && node.environment !== targetEnv && node.environment !== 'global') continue;

      if (options.tags && options.tags.length > 0) {
        const lowerTags = options.tags.map((t) => t.toLowerCase());
        const hasAny = lowerTags.some((t) => node.tags.includes(t));
        if (!hasAny) continue;
      }

      candidates.push(node);
    }

    if (candidates.length === 0) {
      return {
        hits: [],
        totalCandidates: 0,
        recalledIds: [],
        summaryText: 'Chưa có kiến thức phù hợp trong Knowledge Graph.',
      };
    }

    // 2. Compute BM25 scores if query text is provided
    const queryTokens = options.query ? tokenizeText(options.query) : [];
    const bm25Scores = this.computeBm25(candidates, queryTokens);

    // 3. Score each candidate combining Scope + BM25 + EffectiveWeight
    const ranked: RankedKnowledgeHit[] = candidates.map((node, idx) => {
      const scopeScore = this.computeScopeScore(node, targetApp, targetEnv, targetUrlPattern);
      const textScore = bm25Scores[idx];
      const weightScore = node.metrics.effectiveWeight;

      const combinedScore =
        queryTokens.length > 0
          ? 0.45 * weightScore + 0.35 * textScore + 0.20 * scopeScore
          : 0.65 * weightScore + 0.35 * scopeScore;

      const links = this.collectLinks(graph, node.id, options.expandHops ?? 1);

      return {
        node,
        score: Number(combinedScore.toFixed(4)),
        scopeScore: Number(scopeScore.toFixed(4)),
        textScore: Number(textScore.toFixed(4)),
        links,
      };
    });

    ranked.sort((a, b) => b.score - a.score);
    const topHits = ranked.slice(0, limit);
    const recalledIds = topHits.map((h) => h.node.id);

    const summaryText = topHits
      .map((h, i) => {
        const n = h.node;
        const linkCount = h.links.length;
        const badge = n.pinned ? ' [PINNED]' : n.status === 'needs_review' ? ' [NEEDS_REVIEW]' : '';
        return `${i + 1}. [${n.category}] ${n.title}${badge} (w=${n.metrics.effectiveWeight}, app=${n.appId}, env=${n.environment}, links=${linkCount})\n   ${n.content}`;
      })
      .join('\n');

    return {
      hits: topHits,
      totalCandidates: candidates.length,
      recalledIds,
      summaryText,
    };
  }

  private computeScopeScore(
    node: KnowledgeNode,
    targetApp?: string,
    targetEnv?: string,
    targetUrlPattern?: string
  ): number {
    let score = 0.4;

    if (targetApp) {
      if (node.appId === targetApp) score += 0.25;
      else if (node.appId === 'global') score += 0.1;
    }

    if (targetEnv) {
      if (node.environment === targetEnv) score += 0.2;
      else if (node.environment === 'global') score += 0.1;
    }

    if (targetUrlPattern && node.urlPattern) {
      if (node.urlPattern === targetUrlPattern) {
        score += 0.15;
      } else if (
        targetUrlPattern.startsWith(node.urlPattern) ||
        node.urlPattern.startsWith(targetUrlPattern)
      ) {
        score += 0.08;
      }
    }

    return Math.min(1.0, score);
  }

  private computeBm25(docs: KnowledgeNode[], queryTokens: string[]): number[] {
    if (queryTokens.length === 0) {
      return docs.map(() => 0);
    }

    const k1 = 1.5;
    const b = 0.75;
    const tokenizedDocs = docs.map((d) =>
      tokenizeText(`${d.title} ${d.content} ${d.tags.join(' ')} ${d.urlPattern || ''}`)
    );

    const N = docs.length;
    const avgdl =
      tokenizedDocs.reduce((acc, tokens) => acc + tokens.length, 0) / Math.max(1, N);

    // Document frequency per query token
    const df = new Map<string, number>();
    for (const qt of new Set(queryTokens)) {
      let count = 0;
      for (const tokens of tokenizedDocs) {
        if (tokens.includes(qt)) count++;
      }
      df.set(qt, count);
    }

    const rawScores = tokenizedDocs.map((tokens) => {
      const dl = tokens.length || 1;
      const tfMap = new Map<string, number>();
      for (const t of tokens) {
        tfMap.set(t, (tfMap.get(t) || 0) + 1);
      }

      let score = 0;
      for (const qt of queryTokens) {
        const tf = tfMap.get(qt) || 0;
        if (tf === 0) continue;
        const docFreq = df.get(qt) || 0;
        const idf = Math.log(1 + (N - docFreq + 0.5) / (docFreq + 0.5));
        score += (idf * tf * (k1 + 1)) / (tf + k1 * (1 - b + b * (dl / avgdl)));
      }
      return score;
    });

    const maxScore = Math.max(...rawScores, 0);
    if (maxScore === 0) return rawScores;
    return rawScores.map((s) => s / maxScore);
  }

  private collectLinks(
    graph: KnowledgeGraphData,
    nodeId: string,
    maxHops: number
  ): LinkedContextItem[] {
    const visited = new Set<string>([nodeId]);
    let frontier = [nodeId];
    const items: LinkedContextItem[] = [];

    for (let hop = 0; hop < Math.min(2, Math.max(1, maxHops)); hop++) {
      const nextFrontier: string[] = [];
      for (const currentId of frontier) {
        for (const edge of Object.values(graph.edges)) {
          let neighborId: string | null = null;
          if (edge.source === currentId) neighborId = edge.target;
          else if (edge.target === currentId) neighborId = edge.source;

          if (!neighborId || visited.has(neighborId)) continue;
          visited.add(neighborId);
          nextFrontier.push(neighborId);

          const neighbor = graph.nodes[neighborId];
          if (!neighbor) continue;

          items.push({
            nodeId: neighbor.id,
            nodeType: neighbor.nodeType,
            label: neighbor.nodeType === 'knowledge' ? neighbor.title : neighbor.label,
            relation: edge.relation,
            edgeWeight: edge.weight,
          });
        }
      }
      frontier = nextFrontier;
      if (frontier.length === 0) break;
    }

    return items.sort((a, b) => b.edgeWeight - a.edgeWeight).slice(0, 15);
  }
}

export const knowledgeRetriever = new KnowledgeRetriever();
