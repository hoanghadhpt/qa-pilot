import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  KnowledgeFeedbackLoop,
  KnowledgeRetriever,
  KnowledgeStore,
  KnowledgeVisualizer,
  knowledgeClassifier,
  weightEngine,
} from './knowledge/index.js';
import { globalRedactor } from './security/redactor.js';

async function runVerification() {
  console.log('=== Verifying QA Pilot Adaptive Knowledge Graph (AKG) ===\n');

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'qa-pilot-akg-test-'));
  try {
    const store = new KnowledgeStore(tmpDir);
    const retriever = new KnowledgeRetriever(store);
    const loop = new KnowledgeFeedbackLoop(store, retriever);
    const visualizer = new KnowledgeVisualizer(store);

    // 1. Auto-Classification (App × Env × Category × UrlPattern)
    console.log('1. Testing 3-axis Auto-Classification...');
    const c1 = knowledgeClassifier.classify({
      title: 'Checkout 500 error',
      content: 'Server returned HTTP 500 js_exception when clicking Pay',
      url: 'https://staging.shop.example.com/orders/98765/checkout',
    });
    assert.equal(c1.appId, 'shop-example', 'AppId should normalize staging subdomain');
    assert.equal(c1.environment, 'staging', 'Environment should detect staging');
    assert.equal(c1.category, 'known_defect', 'Category should detect known_defect');
    assert.equal(c1.urlPattern, '/orders/:id/checkout', 'URL pattern should normalize numeric ID');

    const c2 = knowledgeClassifier.classify({
      title: 'JWT session cookie',
      content: 'Admin login token expires after 30 minutes on local server',
      url: 'http://localhost:3000/login',
    });
    assert.equal(c2.environment, 'local', 'Localhost should map to local env');
    assert.equal(c2.category, 'auth_flow', 'JWT/login should map to auth_flow');
    console.log('   ✓ Auto-classification passed');

    // 2. AUDN Upsert, Deduplication & Secret Redaction
    console.log('2. Testing AUDN Upsert, Deduplication & Secret Redaction...');
    globalRedactor.addSecrets({ DEMO_SECRET: 'SuperSecretPass999!' });

    const r1 = loop.upsertKnowledge({
      title: 'SauceDemo inventory add-to-cart button requires clean cookies',
      content: 'Always clear cookies before navigating to /inventory.html; secret=SuperSecretPass999!',
      url: 'https://www.saucedemo.com/inventory.html',
      environment: 'production',
      suiteId: 'saucedemo-e2e',
      caseId: 'TC-01',
    });
    assert.equal(r1.action, 'added');
    assert.equal(r1.node.appId, 'saucedemo');
    assert.equal(r1.node.category, 'flaky_workaround');
    assert.ok(!r1.node.content.includes('SuperSecretPass999!'), 'Secret must be redacted');
    assert.ok(r1.node.content.includes('[REDACTED]'), 'Redacted marker must be present');

    // Duplicate check (AUDN should merge instead of creating duplicate)
    const rDup = loop.upsertKnowledge({
      title: 'SauceDemo inventory add-to-cart button requires clean cookies',
      content: 'Always clear cookies before navigating to /inventory.html',
      url: 'https://www.saucedemo.com/inventory.html',
      environment: 'production',
    });
    assert.equal(rDup.action, 'updated', 'High similarity note should be merged (AUDN)');
    assert.equal(rDup.node.id, r1.node.id);
    assert.equal(rDup.node.metrics.hitCount, 2);

    // Check dual-layer Markdown sync
    const mdPath = path.join(tmpDir, 'tests', 'knowledge', 'notes', 'saucedemo', `${r1.node.id}.md`);
    assert.ok(fs.existsSync(mdPath), 'Markdown note should be synced');
    console.log('   ✓ AUDN upsert, dedup, redaction & markdown sync passed');

    // 3. Non-destructive Superseding (Graphiti pattern)
    console.log('3. Testing Non-destructive Superseding & Links...');
    const rNew = loop.upsertKnowledge({
      title: 'SauceDemo inventory uses new cart badge selector',
      content: 'Use [data-test="shopping-cart-badge"] to verify item count on /inventory.html',
      url: 'https://www.saucedemo.com/inventory.html',
      environment: 'production',
      supersedesId: r1.node.id,
      pinned: true,
    });
    assert.equal(rNew.action, 'superseded');
    const graphAfterSupersede = store.loadGraph();
    assert.equal((graphAfterSupersede.nodes[r1.node.id] as any).status, 'superseded');
    assert.ok(
      graphAfterSupersede.edges[`${rNew.node.id}__SUPERSEDES__${r1.node.id}`],
      'SUPERSEDES edge must exist'
    );
    console.log('   ✓ Superseding & graph edge creation passed');

    // 4. Weighting, Decay & Closed-Loop Learning after every use
    console.log('4. Testing Weighting, Temporal Decay & Closed-Loop Reinforcement...');
    const freshWeight = weightEngine.calculateEffectiveWeight(rNew.node, Date.now());
    const futureMs = Date.now() + 90 * 24 * 60 * 60 * 1000; // +90 days
    const pinnedFutureWeight = weightEngine.calculateEffectiveWeight(rNew.node, futureMs);
    assert.equal(pinnedFutureWeight, freshWeight, 'Pinned node must not decay over time');

    // Unpinned node decays after 60 days
    const rUnpinned = loop.upsertKnowledge({
      title: 'Checkout form requires postal code',
      content: 'Postal code input is required on /checkout-step-one.html',
      url: 'https://www.saucedemo.com/checkout-step-one.html',
      environment: 'production',
      category: 'business_rule',
      source: 'auto_run',
    });
    const wNow = weightEngine.calculateEffectiveWeight(rUnpinned.node, Date.now());
    const wLater = weightEngine.calculateEffectiveWeight(
      rUnpinned.node,
      Date.now() + 180 * 24 * 60 * 60 * 1000
    );
    assert.ok(wLater < wNow, `Unpinned node should decay over time (${wLater} < ${wNow})`);

    // Recall via onNavigate -> simulate step success -> weight & hits should increase
    const recall = loop.onNavigate('https://www.saucedemo.com/checkout-step-one.html', 'production');
    assert.ok(recall.recalledIds.includes(rUnpinned.node.id), 'Should recall relevant checkout rule');
    const hitsBefore = (store.loadGraph().nodes[rUnpinned.node.id] as any).metrics.hitCount;
    const weightBefore = (store.loadGraph().nodes[rUnpinned.node.id] as any).metrics.effectiveWeight;

    loop.onStepResult({
      stepType: 'act',
      instruction: 'Fill postal code 70000 and click Continue',
      success: true,
      url: 'https://www.saucedemo.com/checkout-step-one.html',
      activeEnv: 'production',
    });

    const nodeAfterSuccess = store.loadGraph().nodes[rUnpinned.node.id] as any;
    assert.equal(nodeAfterSuccess.metrics.hitCount, hitsBefore + 1, 'hitCount should increment after use');
    assert.ok(
      nodeAfterSuccess.metrics.effectiveWeight > weightBefore,
      'effectiveWeight should increase after successful use'
    );

    // Simulate Oracle defect auto-extraction on step failure
    loop.onStepResult({
      stepType: 'act',
      instruction: 'Click Finish Checkout',
      success: false,
      url: 'https://www.saucedemo.com/checkout-step-two.html',
      activeEnv: 'production',
      errorMessage: 'HTTP 500 Internal Server Error',
      oracleIssues: ['[http_server_error] POST /api/checkout returned 500'],
    });
    const defectQuery = retriever.query({
      appId: 'saucedemo',
      category: 'known_defect',
    });
    assert.ok(defectQuery.hits.length >= 1, 'Oracle failure should auto-extract known_defect');
    console.log('   ✓ Weighting, decay & closed-loop reinforcement passed');

    // 5. Interactive HTML Knowledge Graph Visualizer
    console.log('5. Testing Interactive HTML Knowledge Graph Visualizer...');
    const vis = visualizer.generateHtml({ appId: 'saucedemo' });
    assert.ok(fs.existsSync(vis.htmlPath), 'knowledge-graph.html must be generated');
    assert.ok(vis.nodeCount >= 6, 'Graph should contain structural + knowledge nodes');
    assert.ok(vis.edgeCount >= 6, 'Graph should contain weighted edges');
    const htmlContent = fs.readFileSync(vis.htmlPath, 'utf8');
    assert.ok(!htmlContent.includes('SuperSecretPass999!'), 'HTML visualizer must not leak secrets');
    assert.ok(htmlContent.includes('QA Pilot — Knowledge Graph'), 'HTML should contain valid title');

    const stats = store.computeStats();
    assert.ok(stats.byApp['saucedemo'] >= 3, 'Stats should aggregate by App');
    console.log(`   ✓ Visualizer passed (${vis.nodeCount} nodes, ${vis.edgeCount} edges)`);

    // 6. Strict App Isolation (two independent apps must NEVER link unless allowCrossAppLinks=true)
    console.log('6. Testing Strict App Isolation across independent apps...');
    const appB = loop.upsertKnowledge({
      title: 'EIV homepage consultation form structure',
      content: 'Homepage uses Contact Form 7 with 4 forms on https://eiv.edu.vn/',
      url: 'https://eiv.edu.vn/',
      environment: 'production',
      category: 'ui_pattern',
      relatedNodeIds: [rNew.node.id], // Attempt implicit cross-app link (should be blocked!)
    });
    assert.equal(appB.node.appId, 'eiv');

    const isolatedGraph = store.loadGraph();
    // BFS from app:eiv must NEVER reach app:saucedemo
    const visited = new Set<string>(['app:eiv']);
    const queue = ['app:eiv'];
    while (queue.length > 0) {
      const cur = queue.shift()!;
      for (const edge of Object.values(isolatedGraph.edges)) {
        const next = edge.source === cur ? edge.target : edge.target === cur ? edge.source : null;
        if (next && !visited.has(next)) {
          visited.add(next);
          queue.push(next);
        }
      }
    }
    assert.ok(!visited.has('app:saucedemo'), 'Independent apps must NOT share any graph path (even via env:production)');
    assert.ok(!visited.has(rNew.node.id), 'Cross-app relatedNodeIds must be blocked by default');

    // Explicit opt-in cross-app link when user requests it
    loop.upsertKnowledge({
      id: appB.node.id,
      title: appB.node.title,
      content: appB.node.content,
      relatedNodeIds: [rNew.node.id],
      allowCrossAppLinks: true,
      crossAppReason: 'User explicitly requested comparing both apps in chat session',
    });
    const linkedGraph = store.loadGraph();
    assert.ok(
      linkedGraph.edges[`${appB.node.id}__RELATES_TO__${rNew.node.id}`],
      'Explicit allowCrossAppLinks=true should create cross-app edge'
    );
    console.log('   ✓ Strict App Isolation & explicit cross-app opt-in passed');

    console.log('\n✅ ALL ADAPTIVE KNOWLEDGE GRAPH CHECKS PASSED!');
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

runVerification().catch((err) => {
  console.error('❌ Verification failed:', err);
  process.exit(1);
});
