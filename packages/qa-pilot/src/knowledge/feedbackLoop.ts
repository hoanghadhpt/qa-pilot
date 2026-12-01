import {
  KnowledgeCategory,
  KnowledgeFeedbackInput,
  KnowledgeGraphData,
  KnowledgeNode,
  KnowledgeRecallResult,
  KnowledgeUpsertInput,
} from './types.js';
import { KnowledgeStore, knowledgeStore } from './store.js';
import { KnowledgeRetriever, computeTokenJaccard, knowledgeRetriever } from './retriever.js';
import { knowledgeClassifier } from './classifier.js';
import { weightEngine } from './weightEngine.js';
import { SuiteExecutionRun, TestSuite } from '../types.js';

export interface AudnResult {
  action: 'added' | 'updated' | 'superseded' | 'noop';
  node: KnowledgeNode;
  mergedWithId?: string;
}

const THIRD_PARTY_NOISE_DOMAINS = [
  'doubleclick.net',
  'googlesyndication.com',
  'google-analytics.com',
  'googletagmanager.com',
  'criteo.com',
  'fundingchoicesmessages.google.com',
  'google.com/ccm/collect',
  'google.com/ads/measurement',
  'popupsmart.com',
  'connect.facebook.net',
];

export class KnowledgeFeedbackLoop {
  private store: KnowledgeStore;
  private retriever: KnowledgeRetriever;
  /**
   * Scoped by appId so independent apps never cross-contaminate recalled nodes or Hebbian links.
   */
  private activeRecalledByApp: Map<string, Set<string>> = new Map();

  constructor(
    store: KnowledgeStore = knowledgeStore,
    retriever: KnowledgeRetriever = knowledgeRetriever
  ) {
    this.store = store;
    this.retriever = retriever;
  }

  public getActiveRecalledIds(appId?: string): string[] {
    if (appId) {
      return Array.from(this.activeRecalledByApp.get(appId) || []);
    }
    const all = new Set<string>();
    for (const set of this.activeRecalledByApp.values()) {
      for (const id of set) all.add(id);
    }
    return Array.from(all);
  }

  public clearActiveRecalled(appId?: string): void {
    if (appId) {
      this.activeRecalledByApp.delete(appId);
    } else {
      this.activeRecalledByApp.clear();
    }
  }

  private addRecalledForApp(appId: string, ids: string[]): void {
    if (!this.activeRecalledByApp.has(appId)) {
      this.activeRecalledByApp.set(appId, new Set());
    }
    const bucket = this.activeRecalledByApp.get(appId)!;
    for (const id of ids) bucket.add(id);
  }

  /**
   * AUDN Upsert (Add / Update / Deduplicate / Supersede) with strict App isolation.
   */
  public upsertKnowledge(input: KnowledgeUpsertInput): AudnResult {
    const graph = this.store.loadGraph();
    const config = this.store.loadConfig();
    const nowIso = new Date().toISOString();

    const source = input.source || 'manual';
    const classification = knowledgeClassifier.classify({
      title: input.title,
      content: input.content,
      url: input.url,
      explicitAppId: input.appId,
      explicitEnv: input.environment,
      explicitCategory: input.category,
      source,
      appAliases: config.appAliases,
      workspaceRoot: this.store.getWorkspaceRoot(),
    });

    const appId = classification.appId;
    const environment = classification.environment;
    const category = classification.category;
    const urlPattern = input.urlPattern || classification.urlPattern;
    const mergedTags = Array.from(
      new Set([...(input.tags || []), ...classification.inferredTags])
    );

    // 1. Check direct update by ID
    if (input.id && graph.nodes[input.id]?.nodeType === 'knowledge') {
      const existing = graph.nodes[input.id] as KnowledgeNode;
      existing.title = input.title || existing.title;
      existing.content = input.content || existing.content;
      existing.appId = input.appId ? appId : existing.appId;
      existing.environment = input.environment ? environment : existing.environment;
      existing.category = input.category ? category : existing.category;
      if (urlPattern) existing.urlPattern = urlPattern;
      existing.tags = Array.from(new Set([...existing.tags, ...mergedTags]));
      if (typeof input.pinned === 'boolean') existing.pinned = input.pinned;
      existing.metrics.updatedAt = nowIso;
      existing.metrics.lastUsedAt = nowIso;

      this.ensureStructuralLinks(graph, existing, input);
      this.store.saveKnowledgeNode(graph, existing);
      this.store.saveGraph(graph);
      return { action: 'updated', node: existing, mergedWithId: existing.id };
    }

    // 2. AUDN Deduplication: strictly within same (appId, environment, category)
    if (!input.supersedesId) {
      const candidateText = `${input.title} ${input.content}`;
      const existingNodes = this.store.getKnowledgeNodes(graph).filter(
        (n) =>
          n.status !== 'superseded' &&
          n.status !== 'archived' &&
          n.appId === appId &&
          n.environment === environment &&
          n.category === category
      );

      let bestMatch: KnowledgeNode | null = null;
      let bestSim = 0;
      for (const candidate of existingNodes) {
        const titleExact = candidate.title.trim().toLowerCase() === input.title.trim().toLowerCase();
        const sim = titleExact
          ? 1.0
          : computeTokenJaccard(candidateText, `${candidate.title} ${candidate.content}`);
        if (sim > bestSim) {
          bestSim = sim;
          bestMatch = candidate;
        }
      }

      if (bestMatch && bestSim >= 0.78) {
        bestMatch.tags = Array.from(new Set([...bestMatch.tags, ...mergedTags]));
        if (urlPattern && !bestMatch.urlPattern) bestMatch.urlPattern = urlPattern;
        if (typeof input.pinned === 'boolean') bestMatch.pinned = input.pinned;
        weightEngine.applyUsageOutcome(bestMatch, 'success', nowIso);

        this.ensureStructuralLinks(graph, bestMatch, input);
        this.store.saveKnowledgeNode(graph, bestMatch);
        this.store.saveGraph(graph);
        return { action: 'updated', node: bestMatch, mergedWithId: bestMatch.id };
      }
    }

    // 3. Create new KnowledgeNode
    const baseWeight = weightEngine.getInitialBaseWeight(source);
    const id = this.store.generateKnowledgeId(category);
    const newNode: KnowledgeNode = {
      id,
      nodeType: 'knowledge',
      title: input.title,
      content: input.content,
      appId,
      environment,
      category,
      tags: mergedTags,
      urlPattern,
      source,
      status: 'active',
      pinned: Boolean(input.pinned),
      metrics: {
        baseWeight,
        effectiveWeight: baseWeight,
        confidence: source === 'manual' ? 0.9 : 0.65,
        hitCount: 1,
        successCount: source === 'manual' ? 1 : 0,
        failCount: 0,
        lastUsedAt: nowIso,
        createdAt: nowIso,
        updatedAt: nowIso,
      },
    };

    weightEngine.refreshNodeWeight(newNode, Date.parse(nowIso));
    this.ensureStructuralLinks(graph, newNode, input);

    // 4. Non-destructive superseding (Graphiti pattern — strictly same app unless allowCrossAppLinks)
    let action: AudnResult['action'] = 'added';
    if (input.supersedesId && graph.nodes[input.supersedesId]?.nodeType === 'knowledge') {
      const oldNode = graph.nodes[input.supersedesId] as KnowledgeNode;
      if (oldNode.appId === newNode.appId || input.allowCrossAppLinks) {
        oldNode.status = 'superseded';
        oldNode.metrics.updatedAt = nowIso;
        this.store.upsertEdge(graph, newNode.id, 'SUPERSEDES', oldNode.id, 0.9);
        this.store.saveKnowledgeNode(graph, oldNode);
        action = 'superseded';
      }
    }

    this.store.saveKnowledgeNode(graph, newNode);
    this.store.saveGraph(graph);
    return { action, node: newNode };
  }

  /**
   * Apply explicit user/agent feedback to a knowledge node.
   */
  public applyFeedback(input: KnowledgeFeedbackInput): KnowledgeNode {
    const graph = this.store.loadGraph();
    const raw = graph.nodes[input.nodeId];
    if (!raw || raw.nodeType !== 'knowledge') {
      throw new Error(`Không tìm thấy Knowledge Node với id: ${input.nodeId}`);
    }

    const node = raw as KnowledgeNode;
    const nowIso = new Date().toISOString();

    switch (input.outcome) {
      case 'helpful':
        weightEngine.applyUsageOutcome(node, 'success', nowIso);
        break;
      case 'outdated':
      case 'wrong':
        weightEngine.applyUsageOutcome(node, 'fail', nowIso);
        if (input.outcome === 'outdated') {
          node.status = 'stale';
        }
        break;
      case 'pin':
        node.pinned = true;
        node.status = 'active';
        weightEngine.refreshNodeWeight(node, Date.parse(nowIso));
        break;
      case 'unpin':
        node.pinned = false;
        weightEngine.refreshNodeWeight(node, Date.parse(nowIso));
        break;
      case 'archive':
        node.status = 'archived';
        node.pinned = false;
        break;
      case 'supersede':
        node.status = 'superseded';
        if (input.supersededById && graph.nodes[input.supersededById]) {
          this.store.upsertEdge(graph, input.supersededById, 'SUPERSEDES', node.id, 0.9);
        }
        break;
    }

    if (input.note && input.note.trim()) {
      node.content = `${node.content}\n[Feedback ${nowIso.slice(0, 10)}]: ${input.note.trim()}`;
    }

    node.metrics.updatedAt = nowIso;
    this.store.saveKnowledgeNode(graph, node);
    this.store.saveGraph(graph);
    return node;
  }

  /**
   * Reinforce or penalize recalled nodes strictly within the same appId + Hebbian co-occurrence edges.
   */
  public recordOutcomeForRecalled(
    outcome: 'success' | 'fail',
    appId?: string,
    nodeIds?: string[]
  ): number {
    const ids =
      nodeIds && nodeIds.length > 0
        ? nodeIds
        : appId
        ? Array.from(this.activeRecalledByApp.get(appId) || [])
        : [];
    if (ids.length === 0) return 0;

    const graph = this.store.loadGraph();
    const nowIso = new Date().toISOString();
    let updatedCount = 0;

    const validNodes: KnowledgeNode[] = [];
    for (const id of ids) {
      const node = graph.nodes[id];
      if (!node || node.nodeType !== 'knowledge') continue;
      if (appId && node.appId !== appId) continue;
      weightEngine.applyUsageOutcome(node, outcome, nowIso);
      this.store.saveKnowledgeNode(graph, node);
      validNodes.push(node);
      updatedCount++;
    }

    // Hebbian reinforcement: ONLY link nodes belonging to the SAME appId
    if (outcome === 'success' && validNodes.length >= 2) {
      for (let i = 0; i < Math.min(validNodes.length, 5); i++) {
        for (let j = i + 1; j < Math.min(validNodes.length, 5); j++) {
          if (validNodes[i].appId === validNodes[j].appId) {
            this.store.upsertEdge(graph, validNodes[i].id, 'RELATES_TO', validNodes[j].id, 0.55);
          }
        }
      }
    }

    if (updatedCount > 0) {
      this.store.saveGraph(graph);
    }
    return updatedCount;
  }

  /**
   * Hook 1: On browser navigation — register app-isolated env/page structural nodes and recall hints.
   */
  public onNavigate(url: string, activeEnv?: string): KnowledgeRecallResult {
    const graph = this.store.loadGraph();
    const config = this.store.loadConfig();

    const appId = knowledgeClassifier.inferAppId(url, undefined, config.appAliases, this.store.getWorkspaceRoot());
    const env = knowledgeClassifier.inferEnvironment(url, undefined, activeEnv);
    const urlPattern = knowledgeClassifier.extractUrlPattern(url) || '/';

    const appNode = this.store.upsertStructuralNode(graph, 'app', appId, appId);
    const envNode = this.store.upsertStructuralNode(
      graph,
      'env',
      `${appId}:${env}`,
      `${env} (${appId})`,
      { appId, environment: env }
    );
    const pageNode = this.store.upsertStructuralNode(
      graph,
      'page',
      `${appId}${urlPattern}`,
      `${appId}${urlPattern}`,
      { appId, urlPattern }
    );

    this.store.upsertEdge(graph, envNode.id, 'BELONGS_TO_APP', appNode.id, 0.85);
    this.store.upsertEdge(graph, pageNode.id, 'BELONGS_TO_APP', appNode.id, 0.8);
    this.store.upsertEdge(graph, pageNode.id, 'SCOPED_TO_ENV', envNode.id, 0.7);
    this.store.saveGraph(graph);

    const recall = this.retriever.query({
      url,
      appId,
      environment: env,
      limit: 5,
    });

    this.addRecalledForApp(appId, recall.recalledIds);
    return recall;
  }

  /**
   * Hook 2: After qa_act / qa_assert — reinforce recalled knowledge for this app & extract clean Oracle findings.
   */
  public onStepResult(params: {
    stepType: 'act' | 'assert';
    instruction: string;
    success: boolean;
    url?: string;
    activeEnv?: string;
    errorMessage?: string;
    oracleIssues?: string[];
  }): void {
    const config = this.store.loadConfig();
    const appId = knowledgeClassifier.inferAppId(
      params.url,
      undefined,
      config.appAliases,
      this.store.getWorkspaceRoot()
    );

    // 1. Update weights strictly for recalled nodes of this appId
    this.recordOutcomeForRecalled(params.success ? 'success' : 'fail', appId);

    // 2. Auto-extract high-signal Oracle issues (deduplicated & normalized)
    if (params.oracleIssues && params.oracleIssues.length > 0) {
      const seenKeys = new Set<string>();
      for (const rawIssue of params.oracleIssues) {
        const parsed = this.parseOracleIssue(rawIssue, params.instruction);
        if (!parsed) continue; // skip transient navigation-aborted ad/analytics noise
        if (seenKeys.has(parsed.dedupKey)) continue;
        seenKeys.add(parsed.dedupKey);

        this.upsertKnowledge({
          title: parsed.title,
          content: parsed.content,
          url: params.url,
          environment: params.activeEnv,
          category: parsed.category,
          tags: parsed.tags,
          source: 'oracle',
        });

        if (seenKeys.size >= 3) break;
      }
    }

    // 3. Auto-extract failure signal
    if (!params.success && params.errorMessage) {
      const isTimeout = /timeout|wait|flaky|detached|ERR_ABORTED/i.test(params.errorMessage);
      const shortErr = params.errorMessage.split('\n')[0].slice(0, 90);
      this.upsertKnowledge({
        title: isTimeout
          ? `Flaky/Aborted: ${shortErr}`
          : `Step ${params.stepType} failed: ${shortErr}`,
        content: `Bước "${params.instruction}" thất bại: ${params.errorMessage}`,
        url: params.url,
        environment: params.activeEnv,
        category: isTimeout ? 'flaky_workaround' : 'known_defect',
        source: 'auto_run',
      });
    }
  }

  /**
   * Hook 3: On qa_inspect — extract UI structure summary into ui_pattern and return recalled hints.
   */
  public onInspect(params: {
    url: string;
    summary: string;
    activeEnv?: string;
  }): KnowledgeRecallResult {
    const recall = this.onNavigate(params.url, params.activeEnv);
    const urlPattern = knowledgeClassifier.extractUrlPattern(params.url) || '/';

    this.upsertKnowledge({
      title: `Cấu trúc phần tử tương tác tại ${urlPattern}`,
      content: params.summary.slice(0, 800),
      url: params.url,
      environment: params.activeEnv,
      category: 'ui_pattern',
      source: 'auto_inspect',
      tags: ['inspect', 'dom'],
    });

    return recall;
  }

  /**
   * Hook 4: On Auth Save / Load — record auth_flow knowledge scoped to the app.
   */
  public onAuthEvent(params: {
    action: 'save' | 'load';
    role: string;
    domains: string[];
    statusMessage: string;
    activeEnv?: string;
    url?: string;
  }): void {
    const primaryUrl =
      params.url ||
      (params.domains.length > 0 ? `https://${params.domains[0].replace(/^\./, '')}` : undefined);

    this.upsertKnowledge({
      title: `Auth session profile cho role '${params.role}'`,
      content: `Role '${params.role}' (${params.action}) áp dụng cho domains [${params.domains.join(', ')}]. Trạng thái: ${params.statusMessage}`,
      url: primaryUrl,
      environment: params.activeEnv,
      category: 'auth_flow',
      source: 'auto_run',
      role: params.role,
    });
  }

  /**
   * Hook 5: After generating a Test Suite — link suite and store discovered UI patterns.
   */
  public onSuiteGenerated(
    suite: TestSuite,
    discoveredFields: Array<{ name: string; label: string; type: string }>
  ): void {
    if (discoveredFields.length > 0) {
      const fieldSummary = discoveredFields
        .map((f) => `${f.label} (${f.type}, name=${f.name})`)
        .join(', ');

      this.upsertKnowledge({
        title: `Cấu trúc form module '${suite.module}'`,
        content: `Phát hiện ${discoveredFields.length} trường nhập liệu chính trên ${suite.target_url || suite.module}: ${fieldSummary}`,
        url: suite.target_url,
        environment: suite.environment,
        category: 'ui_pattern',
        source: 'auto_inspect',
        suiteId: suite.id,
        tags: [suite.module, ...suite.tags],
      });
    }
  }

  /**
   * Hook 6: After running a Test Suite — link suite & cases within app, reinforce passing knowledge, extract failures.
   */
  public onSuiteRunFinished(run: SuiteExecutionRun, suite: TestSuite): void {
    const graph = this.store.loadGraph();
    const config = this.store.loadConfig();

    const appId = knowledgeClassifier.inferAppId(
      suite.target_url,
      undefined,
      config.appAliases,
      this.store.getWorkspaceRoot()
    );
    const env = knowledgeClassifier.inferEnvironment(suite.target_url, suite.environment);

    const appNode = this.store.upsertStructuralNode(graph, 'app', appId, appId);
    const envNode = this.store.upsertStructuralNode(
      graph,
      'env',
      `${appId}:${env}`,
      `${env} (${appId})`,
      { appId, environment: env }
    );
    const suiteNode = this.store.upsertStructuralNode(graph, 'suite', `${appId}:${suite.id}`, suite.name, {
      appId,
      module: suite.module,
      lastPassRate: run.totalCases > 0 ? Math.round((run.passedCases / run.totalCases) * 100) : 0,
    });

    this.store.upsertEdge(graph, envNode.id, 'BELONGS_TO_APP', appNode.id, 0.85);
    this.store.upsertEdge(graph, suiteNode.id, 'BELONGS_TO_APP', appNode.id, 0.85);
    this.store.upsertEdge(graph, suiteNode.id, 'SCOPED_TO_ENV', envNode.id, 0.8);
    this.store.saveGraph(graph);

    if (run.passedCases > 0 && run.failedCases === 0) {
      this.recordOutcomeForRecalled('success', appId);
    } else if (run.failedCases > 0) {
      this.recordOutcomeForRecalled('fail', appId);
    }

    for (const res of run.results) {
      if (res.status === 'failed' && res.errorMessage) {
        this.upsertKnowledge({
          title: `Case thất bại [${res.caseId}]: ${res.title.slice(0, 70)}`,
          content: `Suite '${suite.id}' - Case '${res.caseId}' (${res.type}) thất bại: ${res.errorMessage}`,
          url: suite.target_url,
          environment: env,
          category: /timeout|flaky/i.test(res.errorMessage) ? 'flaky_workaround' : 'known_defect',
          source: 'auto_run',
          suiteId: suite.id,
          caseId: res.caseId,
          tags: [suite.module, res.type],
        });
      }
    }
  }

  private parseOracleIssue(
    rawIssue: string,
    instruction: string
  ): {
    dedupKey: string;
    title: string;
    content: string;
    category: KnowledgeCategory;
    tags: string[];
  } | null {
    const match = rawIssue.match(/^\[([^\]]+)\]\s*(.+)$/);
    const issueType = match ? match[1].toLowerCase() : 'oracle';
    const message = match ? match[2].trim() : rawIssue.trim();

    // Skip transient ERR_ABORTED noise from ads/analytics/blob during navigation
    if (issueType === 'network_failure' && /net::ERR_ABORTED/i.test(message)) {
      if (/blob:|google-analytics|googletagmanager|doubleclick|googlesyndication|criteo|fundingchoices|time_egg/i.test(message)) {
        return null;
      }
    }

    // Extract URL host if present
    const urlMatch = message.match(/https?:\/\/([^/\s?#]+)/i);
    const host = urlMatch ? urlMatch[1].toLowerCase() : '';
    const isThirdParty = host
      ? THIRD_PARTY_NOISE_DOMAINS.some((d) => host.includes(d) || message.includes(d))
      : false;

    if (issueType === 'js_exception') {
      const cleanErr = message.slice(0, 90);
      return {
        dedupKey: `js:${cleanErr}`,
        title: `JS Exception: ${cleanErr}`,
        content: `Phát hiện ngoại lệ JavaScript "${message}" khi thực hiện "${instruction}".`,
        category: 'known_defect',
        tags: ['js-exception', 'oracle'],
      };
    }

    if (issueType === 'http_server_error') {
      const cleanErr = message.slice(0, 90);
      return {
        dedupKey: `5xx:${host || cleanErr}`,
        title: `HTTP 5xx Error${host ? ` (${host})` : ''}`,
        content: `Lỗi máy chủ khi thực hiện "${instruction}": ${message}`,
        category: 'known_defect',
        tags: ['http-5xx', 'oracle'],
      };
    }

    if (issueType === 'network_failure' && host) {
      const errCodeMatch = message.match(/\((net::[^)]+)\)/i);
      const errCode = errCodeMatch ? errCodeMatch[1] : 'NETWORK_ERROR';
      return {
        dedupKey: `net:${host}:${errCode}`,
        title: isThirdParty
          ? `Third-party network failure: ${host} (${errCode})`
          : `Network failure: ${host} (${errCode})`,
        content: `Yêu cầu mạng tới ${host} thất bại (${errCode}) khi thực hiện "${instruction}": ${message.slice(0, 240)}`,
        category: isThirdParty ? 'known_defect' : 'api_contract',
        tags: isThirdParty ? ['third-party', 'network-failure', host] : ['network-failure', host],
      };
    }

    if (issueType === 'console_error') {
      // Skip generic duplicate "Failed to load resource" already captured by network_failure
      if (/^Failed to load resource:/i.test(message)) {
        return null;
      }
      const cleanMsg = message.slice(0, 90);
      return {
        dedupKey: `console:${cleanMsg}`,
        title: `Console error: ${cleanMsg}`,
        content: `Lỗi console "${message}" xuất hiện khi thực hiện "${instruction}".`,
        category: 'known_defect',
        tags: ['console-error', 'oracle'],
      };
    }

    const cleanFallback = message.slice(0, 85);
    return {
      dedupKey: `${issueType}:${cleanFallback}`,
      title: `API/Oracle warning: ${cleanFallback}`,
      content: `Phát hiện từ Triple-Oracle (${issueType}) khi thực hiện "${instruction}": ${message}`,
      category: 'api_contract',
      tags: [issueType, 'oracle'],
    };
  }

  private ensureStructuralLinks(
    graph: KnowledgeGraphData,
    node: KnowledgeNode,
    input: KnowledgeUpsertInput
  ): void {
    const appNode = this.store.upsertStructuralNode(graph, 'app', node.appId, node.appId);
    // Per-app isolated environment node: independent apps NEVER connect through a shared env node
    const envNode = this.store.upsertStructuralNode(
      graph,
      'env',
      `${node.appId}:${node.environment}`,
      `${node.environment} (${node.appId})`,
      { appId: node.appId, environment: node.environment }
    );

    this.store.upsertEdge(graph, envNode.id, 'BELONGS_TO_APP', appNode.id, 0.85);
    this.store.upsertEdge(graph, node.id, 'BELONGS_TO_APP', appNode.id, 0.85);
    this.store.upsertEdge(graph, node.id, 'SCOPED_TO_ENV', envNode.id, 0.8);

    if (node.urlPattern) {
      const pageKey = `${node.appId}${node.urlPattern}`;
      const pageNode = this.store.upsertStructuralNode(graph, 'page', pageKey, pageKey, {
        appId: node.appId,
        urlPattern: node.urlPattern,
      });
      this.store.upsertEdge(graph, node.id, 'APPLIES_TO_PAGE', pageNode.id, 0.8);
      this.store.upsertEdge(graph, pageNode.id, 'BELONGS_TO_APP', appNode.id, 0.8);
    }

    if (input.suiteId) {
      const suiteNode = this.store.upsertStructuralNode(
        graph,
        'suite',
        `${node.appId}:${input.suiteId}`,
        input.suiteId,
        { appId: node.appId }
      );
      this.store.upsertEdge(graph, node.id, 'USED_IN_SUITE', suiteNode.id, 0.75);
      this.store.upsertEdge(graph, suiteNode.id, 'BELONGS_TO_APP', appNode.id, 0.8);
    }

    if (input.caseId) {
      const caseNode = this.store.upsertStructuralNode(
        graph,
        'case',
        `${node.appId}:${input.caseId}`,
        input.caseId,
        { appId: node.appId }
      );
      this.store.upsertEdge(graph, node.id, 'VERIFIED_BY_CASE', caseNode.id, 0.75);
      if (input.suiteId) {
        const suiteNodeId = this.store.structuralId('suite', `${node.appId}:${input.suiteId}`);
        this.store.upsertEdge(graph, caseNode.id, 'USED_IN_SUITE', suiteNodeId, 0.8);
      }
    }

    if (input.role) {
      const roleNode = this.store.upsertStructuralNode(
        graph,
        'role',
        `${node.appId}:${input.role}`,
        `role:${input.role}`,
        { appId: node.appId, role: input.role }
      );
      this.store.upsertEdge(graph, node.id, 'REQUIRES_ROLE', roleNode.id, 0.8);
      this.store.upsertEdge(graph, roleNode.id, 'BELONGS_TO_APP', appNode.id, 0.75);
    }

    if (input.relatedNodeIds && input.relatedNodeIds.length > 0) {
      for (const relId of input.relatedNodeIds) {
        if (relId === node.id) continue;
        const targetNode = graph.nodes[relId];
        if (!targetNode) continue;

        // Enforce strict App Isolation unless user explicitly enables allowCrossAppLinks
        const targetAppId =
          targetNode.nodeType === 'knowledge'
            ? targetNode.appId
            : (targetNode.metadata?.appId as string | undefined) || targetNode.label;

        if (targetAppId && targetAppId !== node.appId && !input.allowCrossAppLinks) {
          continue;
        }

        this.store.upsertEdge(graph, node.id, 'RELATES_TO', relId, 0.65);
      }
    }
  }
}

export const knowledgeFeedbackLoop = new KnowledgeFeedbackLoop();
