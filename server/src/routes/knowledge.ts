import { Router, Request, Response } from 'express';
import path from 'path';
import { pathToFileURL } from 'url';
import { config } from '../config/env';

const router = Router();

interface KnowledgeModule {
  KnowledgeStore: new (workspaceRoot?: string) => any;
  KnowledgeRetriever: new (store?: any) => any;
  KnowledgeFeedbackLoop: new (store?: any, retriever?: any) => any;
  KnowledgeVisualizer: new (store?: any) => any;
  weightEngine: {
    computeBreakdown: (node: any, nowMs?: number) => any;
  };
}

let cachedModule: KnowledgeModule | null = null;

async function getKnowledgeEngine() {
  if (!cachedModule) {
    const distPath = path.join(config.repoRoot, 'packages', 'qa-pilot', 'dist', 'knowledge', 'index.js');
    // Use Function wrapper so TypeScript CJS compiler preserves native dynamic import() for ESM dist
    const dynamicImport = new Function('specifier', 'return import(specifier)') as (
      specifier: string
    ) => Promise<KnowledgeModule>;
    cachedModule = await dynamicImport(pathToFileURL(distPath).href);
  }
  const store = new cachedModule.KnowledgeStore(config.repoRoot);
  const retriever = new cachedModule.KnowledgeRetriever(store);
  const feedbackLoop = new cachedModule.KnowledgeFeedbackLoop(store, retriever);
  const visualizer = new cachedModule.KnowledgeVisualizer(store);
  return {
    store,
    retriever,
    feedbackLoop,
    visualizer,
    weightEngine: cachedModule.weightEngine,
  };
}

/**
 * GET /api/knowledge/graph
 * Returns full graph nodes (with weight breakdown), edges, and aggregate stats.
 */
router.get('/graph', async (_req: Request, res: Response) => {
  try {
    const { store, weightEngine } = await getKnowledgeEngine();
    const graph = store.loadGraph(true);
    const nowMs = Date.now();

    const nodes = Object.values(graph.nodes).map((n: any) => {
      if (n.nodeType === 'knowledge') {
        const breakdown = weightEngine.computeBreakdown(n, nowMs);
        return {
          ...n,
          metrics: {
            ...n.metrics,
            effectiveWeight: breakdown.effectiveWeight,
          },
          breakdown,
        };
      }
      return n;
    });

    const edges = Object.values(graph.edges);
    const stats = store.computeStats(nowMs);

    res.json({
      updatedAt: graph.updatedAt,
      nodes,
      edges,
      stats,
    });
  } catch (err: any) {
    res.status(500).json({ error: err.message || 'Không thể tải Adaptive Knowledge Graph' });
  }
});

/**
 * POST /api/knowledge/query
 * Runs BM25 + Scope + Weight + 1-2 hop retrieval.
 */
router.post('/query', async (req: Request, res: Response) => {
  try {
    const { retriever } = await getKnowledgeEngine();
    const result = retriever.query(req.body || {});
    res.json(result);
  } catch (err: any) {
    res.status(500).json({ error: err.message || 'Lỗi truy vấn Knowledge Graph' });
  }
});

/**
 * POST /api/knowledge/upsert
 * Adds or updates a knowledge node with 3-axis auto-classification & strict App isolation.
 */
router.post('/upsert', async (req: Request, res: Response) => {
  try {
    const { title, content } = req.body || {};
    if (!title || !content) {
      res.status(400).json({ error: 'Thiếu trường bắt buộc: title và content' });
      return;
    }
    const { feedbackLoop, visualizer } = await getKnowledgeEngine();
    const result = feedbackLoop.upsertKnowledge({
      ...req.body,
      source: req.body.source || 'manual',
    });
    // Keep offline HTML graph in sync
    visualizer.generateHtml();
    res.json(result);
  } catch (err: any) {
    res.status(500).json({ error: err.message || 'Lỗi lưu kiến thức' });
  }
});

/**
 * POST /api/knowledge/feedback
 * Applies helpful / outdated / wrong / pin / unpin / archive / supersede feedback.
 */
router.post('/feedback', async (req: Request, res: Response) => {
  try {
    const { nodeId, outcome } = req.body || {};
    if (!nodeId || !outcome) {
      res.status(400).json({ error: 'Thiếu trường bắt buộc: nodeId và outcome' });
      return;
    }
    const { feedbackLoop, visualizer } = await getKnowledgeEngine();
    const updated = feedbackLoop.applyFeedback(req.body);
    visualizer.generateHtml();
    res.json({ node: updated });
  } catch (err: any) {
    res.status(500).json({ error: err.message || 'Lỗi cập nhật phản hồi kiến thức' });
  }
});

export default router;
