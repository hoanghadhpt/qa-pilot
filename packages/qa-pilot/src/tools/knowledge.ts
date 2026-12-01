import {
  KnowledgeCategory,
  KnowledgeFeedbackInput,
  KnowledgeQueryOptions,
  KnowledgeUpsertInput,
  knowledgeFeedbackLoop,
  knowledgeRetriever,
  knowledgeStore,
  knowledgeVisualizer,
} from '../knowledge/index.js';

export async function handleKnowledgeQuery(args: {
  query?: string;
  appId?: string;
  environment?: string;
  category?: KnowledgeCategory;
  url?: string;
  tags?: string[];
  minWeight?: number;
  limit?: number;
  includeStale?: boolean;
}) {
  const options: KnowledgeQueryOptions = {
    query: args.query,
    appId: args.appId,
    environment: args.environment,
    category: args.category,
    url: args.url,
    tags: args.tags,
    minWeight: args.minWeight,
    limit: args.limit ?? 8,
    includeStale: args.includeStale ?? true,
    expandHops: 1,
  };

  const result = knowledgeRetriever.query(options);

  if (result.hits.length === 0) {
    return {
      content: [
        {
          type: 'text',
          text: 'Chưa tìm thấy kiến thức phù hợp trong Adaptive Knowledge Graph.',
        },
      ],
    };
  }

  const formatted = result.hits
    .map((hit, idx) => {
      const n = hit.node;
      const linksText =
        hit.links.length > 0
          ? hit.links
              .slice(0, 6)
              .map((l) => `    - [${l.relation}] ${l.label} (${l.nodeType}, w=${l.edgeWeight})`)
              .join('\n')
          : '    - (Chưa có liên kết)';
      return [
        `${idx + 1}. [${n.category}] ${n.title} (id=${n.id})`,
        `   App: ${n.appId} | Env: ${n.environment} | Weight: ${n.metrics.effectiveWeight} | Status: ${n.status}${n.pinned ? ' | PINNED' : ''} | Hits: ${n.metrics.hitCount} (${n.metrics.successCount}✓/${n.metrics.failCount}✕)`,
        `   Nội dung: ${n.content}`,
        `   Liên kết (${hit.links.length}):`,
        linksText,
      ].join('\n');
    })
    .join('\n\n');

  return {
    content: [
      {
        type: 'text',
        text: `Tìm thấy ${result.hits.length}/${result.totalCandidates} kiến thức liên quan:\n\n${formatted}`,
      },
    ],
  };
}

export async function handleKnowledgeUpsert(args: KnowledgeUpsertInput) {
  if (!args.title || !args.content) {
    throw new Error('Tham số title và content là bắt buộc khi lưu kiến thức.');
  }

  const res = knowledgeFeedbackLoop.upsertKnowledge({
    ...args,
    source: args.source || 'manual',
  });

  const n = res.node;
  const actionLabel =
    res.action === 'added'
      ? 'Đã thêm mới'
      : res.action === 'updated'
      ? 'Đã cập nhật/gộp trùng (AUDN)'
      : 'Đã thay thế kiến thức cũ (SUPERSEDES)';

  return {
    content: [
      {
        type: 'text',
        text: `${actionLabel} kiến thức [${n.id}]: "${n.title}"
- Tự động phân loại: App='${n.appId}' | Env='${n.environment}' | Category='${n.category}'
- Trọng số hiệu dụng: ${n.metrics.effectiveWeight} | Trạng thái: ${n.status}${n.pinned ? ' (PINNED)' : ''}
- Tags: [${n.tags.join(', ')}]
- File đồ thị: ${knowledgeStore.getGraphFilePath()}`,
      },
    ],
  };
}

export async function handleKnowledgeFeedback(args: KnowledgeFeedbackInput) {
  if (!args.nodeId || !args.outcome) {
    throw new Error('Tham số nodeId và outcome là bắt buộc.');
  }

  const updated = knowledgeFeedbackLoop.applyFeedback(args);
  return {
    content: [
      {
        type: 'text',
        text: `Đã cập nhật phản hồi '${args.outcome}' cho kiến thức [${updated.id}]: "${updated.title}"
- Trọng số mới: ${updated.metrics.effectiveWeight} | Trạng thái: ${updated.status}${updated.pinned ? ' (PINNED)' : ''}
- Thống kê: ${updated.metrics.hitCount} hits (${updated.metrics.successCount}✓ / ${updated.metrics.failCount}✕)`,
      },
    ],
  };
}

export async function handleKnowledgeVisualize(args: {
  appId?: string;
  environment?: string;
  outputPath?: string;
}) {
  const { htmlPath, nodeCount, edgeCount } = knowledgeVisualizer.generateHtml(args);
  return {
    content: [
      {
        type: 'text',
        text: `Đã sinh bản đồ đồ thị kiến thức tương tác (Offline HTML):
- Đường dẫn: ${htmlPath}
- Quy mô đồ thị: ${nodeCount} nodes · ${edgeCount} edges
- Mở trực tiếp tệp trên bằng trình duyệt để lọc theo App/Env/Loại/Trọng số và click từng node xem liên kết 1-2 hop.`,
      },
    ],
  };
}

export async function handleKnowledgeStats() {
  const stats = knowledgeStore.computeStats();
  const formatMap = (m: Record<string, number>) =>
    Object.entries(m)
      .sort((a, b) => b[1] - a[1])
      .map(([k, v]) => `${k}: ${v}`)
      .join(', ') || '(trống)';

  const topLines =
    stats.topWeighted.length > 0
      ? stats.topWeighted
          .slice(0, 5)
          .map(
            (n, i) =>
              `  ${i + 1}. [${n.category}] ${n.title} (w=${n.effectiveWeight}, app=${n.appId}, env=${n.environment}, hits=${n.hitCount})`
          )
          .join('\n')
      : '  (Chưa có kiến thức)';

  const reviewLines =
    stats.needsReview.length > 0
      ? stats.needsReview
          .slice(0, 5)
          .map(
            (n, i) =>
              `  ${i + 1}. [${n.status}] ${n.title} (id=${n.id}, fails=${n.failCount}, w=${n.effectiveWeight})`
          )
          .join('\n')
      : '  (Không có mục nào cần rà soát)';

  return {
    content: [
      {
        type: 'text',
        text: `Tổng quan Adaptive Knowledge Graph:
- Tổng số Node: ${stats.totalNodes} (${stats.knowledgeCount} kiến thức · ${stats.structuralCount} thực thể cấu trúc)
- Tổng số Liên kết (Edges): ${stats.totalEdges}
- Theo App: ${formatMap(stats.byApp)}
- Theo Môi trường: ${formatMap(stats.byEnvironment)}
- Theo Loại kiến thức: ${formatMap(stats.byCategory)}
- Theo Trạng thái: ${formatMap(stats.byStatus)}

Top kiến thức trọng số cao nhất:
${topLines}

Kiến thức cần rà soát (Stale / Needs Review):
${reviewLines}`,
      },
    ],
  };
}
