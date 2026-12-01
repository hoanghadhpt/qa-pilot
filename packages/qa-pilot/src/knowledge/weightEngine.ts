import {
  KnowledgeCategory,
  KnowledgeEdge,
  KnowledgeNode,
  KnowledgeSource,
  KnowledgeStatus,
} from './types.js';

/**
 * Half-life (in days) per QA knowledge category for Ebbinghaus temporal decay.
 */
export const CATEGORY_HALF_LIFE_DAYS: Record<KnowledgeCategory, number> = {
  business_rule: 90,
  heuristic: 90,
  auth_flow: 45,
  api_contract: 45,
  ui_pattern: 30,
  test_data: 30,
  known_defect: 21,
  flaky_workaround: 14,
};

/**
 * Initial base weight by source reliability.
 */
export const SOURCE_BASE_WEIGHT: Record<KnowledgeSource, number> = {
  manual: 0.9,
  seed: 0.85,
  oracle: 0.75,
  auto_run: 0.65,
  auto_inspect: 0.55,
};

export interface WeightBreakdown {
  baseWeight: number;
  bayesianSuccess: number;
  decayFactor: number;
  frequencyBoost: number;
  ageDays: number;
  halfLifeDays: number;
  effectiveWeight: number;
}

export class WeightEngine {
  public getInitialBaseWeight(source: KnowledgeSource): number {
    return SOURCE_BASE_WEIGHT[source] ?? 0.65;
  }

  public getHalfLifeDays(category: KnowledgeCategory): number {
    return CATEGORY_HALF_LIFE_DAYS[category] ?? 30;
  }

  public computeBreakdown(node: KnowledgeNode, nowMs: number = Date.now()): WeightBreakdown {
    const { baseWeight, successCount, failCount, hitCount, lastUsedAt } = node.metrics;
    const lastUsedMs = Date.parse(lastUsedAt) || nowMs;
    const ageDays = Math.max(0, (nowMs - lastUsedMs) / (1000 * 60 * 60 * 24));
    const halfLifeDays = this.getHalfLifeDays(node.category);

    // Laplace-smoothed Bayesian reliability: new node (0/0) starts at 2/3 = 0.667
    const bayesianSuccess = (successCount + 2) / (successCount + failCount + 3);

    // Ebbinghaus exponential forgetting curve (pinned nodes do not decay)
    const decayFactor = node.pinned ? 1.0 : Math.pow(0.5, ageDays / halfLifeDays);

    // Hebbian frequency boost (logarithmic saturation capped at 0.15)
    const frequencyBoost = Math.min(0.15, 0.04 * Math.log(1 + Math.max(0, hitCount)));

    const raw = baseWeight * bayesianSuccess * decayFactor + frequencyBoost;
    const effectiveWeight = Number(Math.max(0.05, Math.min(1.0, raw)).toFixed(4));

    return {
      baseWeight: Number(baseWeight.toFixed(4)),
      bayesianSuccess: Number(bayesianSuccess.toFixed(4)),
      decayFactor: Number(decayFactor.toFixed(4)),
      frequencyBoost: Number(frequencyBoost.toFixed(4)),
      ageDays: Number(ageDays.toFixed(2)),
      halfLifeDays,
      effectiveWeight,
    };
  }

  public calculateEffectiveWeight(node: KnowledgeNode, nowMs: number = Date.now()): number {
    return this.computeBreakdown(node, nowMs).effectiveWeight;
  }

  public deriveStatus(node: KnowledgeNode, effectiveWeight: number): KnowledgeStatus {
    if (node.status === 'superseded' || node.status === 'archived') {
      return node.status;
    }

    const totalOutcomes = node.metrics.successCount + node.metrics.failCount;
    if (
      !node.pinned &&
      node.metrics.failCount >= 3 &&
      totalOutcomes > 0 &&
      node.metrics.failCount / totalOutcomes > 0.5
    ) {
      return 'needs_review';
    }

    if (node.pinned || effectiveWeight >= 0.35) {
      return 'active';
    }
    if (effectiveWeight >= 0.15) {
      return 'stale';
    }
    return 'archived';
  }

  public refreshNodeWeight(node: KnowledgeNode, nowMs: number = Date.now()): KnowledgeNode {
    const effectiveWeight = this.calculateEffectiveWeight(node, nowMs);
    node.metrics.effectiveWeight = effectiveWeight;
    node.status = this.deriveStatus(node, effectiveWeight);
    return node;
  }

  public applyUsageOutcome(
    node: KnowledgeNode,
    outcome: 'recall' | 'success' | 'fail',
    nowIso: string = new Date().toISOString()
  ): KnowledgeNode {
    node.metrics.hitCount += 1;
    node.metrics.lastUsedAt = nowIso;
    node.metrics.updatedAt = nowIso;

    if (outcome === 'success') {
      node.metrics.successCount += 1;
      node.metrics.confidence = Number(
        Math.min(1.0, node.metrics.confidence + 0.03).toFixed(4)
      );
      if (node.status === 'stale' || node.status === 'needs_review') {
        node.status = 'active';
      }
    } else if (outcome === 'fail') {
      node.metrics.failCount += 1;
      node.metrics.confidence = Number(
        Math.max(0.1, node.metrics.confidence - 0.08).toFixed(4)
      );
    }

    return this.refreshNodeWeight(node, Date.parse(nowIso));
  }

  public reinforceEdge(edge: KnowledgeEdge, delta = 0.05, nowIso: string = new Date().toISOString()): KnowledgeEdge {
    edge.coOccurrenceCount += 1;
    edge.weight = Number(Math.max(0.1, Math.min(1.0, edge.weight + delta)).toFixed(4));
    edge.lastReinforcedAt = nowIso;
    return edge;
  }
}

export const weightEngine = new WeightEngine();
