import fs from 'node:fs';
import path from 'node:path';
import { KnowledgeNode } from './types.js';
import { KnowledgeStore, knowledgeStore } from './store.js';
import { weightEngine } from './weightEngine.js';
import { globalRedactor } from '../security/redactor.js';

export interface VisualizeOptions {
  appId?: string;
  environment?: string;
  outputPath?: string;
}

export class KnowledgeVisualizer {
  private store: KnowledgeStore;

  constructor(store: KnowledgeStore = knowledgeStore) {
    this.store = store;
  }

  public generateHtml(options: VisualizeOptions = {}): {
    htmlPath: string;
    nodeCount: number;
    edgeCount: number;
  } {
    const graph = this.store.refreshAllWeights();
    this.store.ensureDirs();

    const nowMs = Date.now();
    const nodesList = Object.values(graph.nodes).map((n) => {
      if (n.nodeType === 'knowledge') {
        const kn = n as KnowledgeNode;
        const breakdown = weightEngine.computeBreakdown(kn, nowMs);
        return {
          ...kn,
          title: globalRedactor.redact(kn.title),
          content: globalRedactor.redact(kn.content),
          breakdown,
        };
      }
      return {
        ...n,
        label: globalRedactor.redact(n.label),
      };
    });

    const edgesList = Object.values(graph.edges);

    // Prevent </script> injection in embedded JSON
    const safePayload = JSON.stringify({
      generatedAt: new Date().toISOString(),
      initialFilter: {
        appId: options.appId || 'all',
        environment: options.environment || 'all',
      },
      nodes: nodesList,
      edges: edgesList,
    }).replace(/<\/script/gi, '<\\/script');

    const html = this.buildHtmlTemplate(safePayload);
    const outPath =
      options.outputPath || path.join(this.store.getKnowledgeDir(), 'knowledge-graph.html');

    fs.writeFileSync(outPath, html, 'utf8');
    return {
      htmlPath: outPath,
      nodeCount: nodesList.length,
      edgeCount: edgesList.length,
    };
  }

  private buildHtmlTemplate(safeJsonPayload: string): string {
    return `<!DOCTYPE html>
<html lang="vi">
<head>
<meta charset="UTF-8" />
<meta name="viewport" content="width=device-width, initial-scale=1.0" />
<title>QA Pilot — Adaptive Knowledge Graph</title>
<style>
  :root {
    --bg: #0f172a;
    --panel: #1e293b;
    --panel-alt: #0b1220;
    --border: #334155;
    --text: #e2e8f0;
    --muted: #94a3b8;
    --accent: #38bdf8;
    --gold: #f59e0b;
    --danger: #ef4444;
    --success: #22c55e;
  }
  * { box-sizing: border-box; margin: 0; padding: 0; }
  body {
    font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
    background: var(--bg);
    color: var(--text);
    height: 100vh;
    display: flex;
    flex-direction: column;
    overflow: hidden;
  }
  header {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 10px;
    padding: 10px 16px;
    background: var(--panel);
    border-bottom: 1px solid var(--border);
    z-index: 10;
  }
  .brand {
    font-weight: 700;
    font-size: 15px;
    color: var(--accent);
    margin-right: 8px;
    white-space: nowrap;
  }
  .controls {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 8px;
    flex: 1;
  }
  select, input[type="text"], button {
    background: var(--panel-alt);
    color: var(--text);
    border: 1px solid var(--border);
    border-radius: 6px;
    padding: 5px 10px;
    font-size: 12px;
    outline: none;
  }
  select:focus, input:focus { border-color: var(--accent); }
  button {
    cursor: pointer;
    font-weight: 500;
  }
  button:hover { border-color: var(--accent); color: var(--accent); }
  .slider-wrap {
    display: flex;
    align-items: center;
    gap: 6px;
    font-size: 12px;
    color: var(--muted);
  }
  .stats-pill {
    font-size: 12px;
    color: var(--muted);
    background: var(--panel-alt);
    border: 1px solid var(--border);
    padding: 4px 10px;
    border-radius: 999px;
  }
  .main {
    flex: 1;
    display: flex;
    position: relative;
    overflow: hidden;
  }
  #graph-wrap {
    flex: 1;
    position: relative;
    overflow: hidden;
  }
  canvas {
    width: 100%;
    height: 100%;
    display: block;
    cursor: grab;
  }
  canvas:active { cursor: grabbing; }
  .legend {
    position: absolute;
    left: 14px;
    bottom: 14px;
    background: rgba(15, 23, 42, 0.9);
    border: 1px solid var(--border);
    border-radius: 8px;
    padding: 10px 12px;
    font-size: 11px;
    display: grid;
    grid-template-columns: repeat(2, auto);
    gap: 5px 14px;
    pointer-events: none;
  }
  .legend-item {
    display: flex;
    align-items: center;
    gap: 6px;
    color: var(--muted);
  }
  .dot {
    width: 10px;
    height: 10px;
    border-radius: 50%;
    display: inline-block;
  }
  aside#inspector {
    width: 360px;
    max-width: 42vw;
    background: var(--panel);
    border-left: 1px solid var(--border);
    padding: 16px;
    overflow-y: auto;
    display: flex;
    flex-direction: column;
    gap: 14px;
  }
  .empty-state {
    color: var(--muted);
    font-size: 13px;
    line-height: 1.6;
  }
  .badge-row {
    display: flex;
    flex-wrap: wrap;
    gap: 6px;
  }
  .badge {
    font-size: 11px;
    padding: 2px 8px;
    border-radius: 999px;
    background: var(--panel-alt);
    border: 1px solid var(--border);
    color: var(--text);
  }
  .badge.pinned { border-color: var(--gold); color: var(--gold); }
  .badge.danger { border-color: var(--danger); color: var(--danger); }
  .badge.success { border-color: var(--success); color: var(--success); }
  .section-title {
    font-size: 11px;
    text-transform: uppercase;
    letter-spacing: 0.06em;
    color: var(--muted);
    margin-bottom: 6px;
  }
  .card {
    background: var(--panel-alt);
    border: 1px solid var(--border);
    border-radius: 8px;
    padding: 10px 12px;
    font-size: 13px;
    line-height: 1.5;
    white-space: pre-wrap;
    word-break: break-word;
  }
  .metric-row {
    display: flex;
    justify-content: space-between;
    font-size: 12px;
    margin-bottom: 4px;
  }
  .bar-bg {
    height: 6px;
    background: #0f172a;
    border-radius: 999px;
    overflow: hidden;
    margin-bottom: 8px;
  }
  .bar-fill {
    height: 100%;
    background: var(--accent);
    border-radius: 999px;
  }
  .link-item {
    display: flex;
    justify-content: space-between;
    align-items: center;
    gap: 8px;
    padding: 7px 9px;
    background: var(--panel-alt);
    border: 1px solid var(--border);
    border-radius: 6px;
    font-size: 12px;
    cursor: pointer;
    margin-bottom: 6px;
  }
  .link-item:hover { border-color: var(--accent); }
  .link-rel {
    font-size: 10px;
    color: var(--accent);
    font-family: ui-monospace, SFMono-Regular, monospace;
  }
</style>
</head>
<body>
<header>
  <div class="brand">QA Pilot — Knowledge Graph</div>
  <div class="controls">
    <select id="filter-app"><option value="all">App: Tất cả</option></select>
    <select id="filter-env"><option value="all">Env: Tất cả</option></select>
    <select id="filter-cat"><option value="all">Loại: Tất cả</option></select>
    <select id="filter-status">
      <option value="all">Trạng thái: Tất cả</option>
      <option value="active">Active</option>
      <option value="stale">Stale</option>
      <option value="needs_review">Needs Review</option>
      <option value="superseded">Superseded</option>
      <option value="archived">Archived</option>
    </select>
    <div class="slider-wrap">
      <span>Weight ≥ <strong id="weight-val">0.00</strong></span>
      <input type="range" id="filter-weight" min="0" max="1" step="0.05" value="0" />
    </div>
    <input type="text" id="search-input" placeholder="Tìm kiến thức / node..." style="min-width:170px" />
    <button id="btn-reset">Reset View</button>
    <button id="btn-clear-focus">Bỏ Focus</button>
  </div>
  <div class="stats-pill" id="stats-pill">0 nodes · 0 edges</div>
</header>

<div class="main">
  <div id="graph-wrap">
    <canvas id="graph-canvas"></canvas>
    <div class="legend" id="legend"></div>
  </div>
  <aside id="inspector">
    <div class="empty-state">
      <strong>Hướng dẫn tương tác:</strong><br/>
      • <strong>Click 1 node</strong> để bật chế độ Focus 1-2 hop và xem toàn bộ liên kết + phân tích trọng số.<br/>
      • <strong>Kéo node</strong> để sắp xếp lại vị trí; <strong>cuộn chuột</strong> để zoom.<br/>
      • Kích thước node kiến thức tỷ lệ với <code>effectiveWeight</code>; viền vàng = Pinned, viền đỏ đứt = Needs Review.
    </div>
  </aside>
</div>

<script id="graph-data" type="application/json">${safeJsonPayload}</script>
<script>
(function() {
  const DATA = JSON.parse(document.getElementById('graph-data').textContent);

  const COLORS = {
    app: '#6366f1',
    env: '#10b981',
    page: '#06b6d4',
    suite: '#8b5cf6',
    case: '#64748b',
    role: '#f59e0b',
    ui_pattern: '#38bdf8',
    business_rule: '#22c55e',
    auth_flow: '#f97316',
    api_contract: '#a855f7',
    known_defect: '#ef4444',
    flaky_workaround: '#eab308',
    test_data: '#ec4899',
    heuristic: '#14b8a6'
  };

  const legendEl = document.getElementById('legend');
  [
    ['App', COLORS.app],
    ['Environment', COLORS.env],
    ['Page / Route', COLORS.page],
    ['Test Suite', COLORS.suite],
    ['UI Pattern', COLORS.ui_pattern],
    ['Business Rule', COLORS.business_rule],
    ['Auth Flow', COLORS.auth_flow],
    ['API Contract', COLORS.api_contract],
    ['Known Defect', COLORS.known_defect],
    ['Flaky Workaround', COLORS.flaky_workaround],
  ].forEach(([label, color]) => {
    const div = document.createElement('div');
    div.className = 'legend-item';
    div.innerHTML = '<span class="dot" style="background:' + color + '"></span>' + label;
    legendEl.appendChild(div);
  });

  // Populate filter dropdowns
  const appSel = document.getElementById('filter-app');
  const envSel = document.getElementById('filter-env');
  const catSel = document.getElementById('filter-cat');
  const statusSel = document.getElementById('filter-status');
  const weightRange = document.getElementById('filter-weight');
  const weightVal = document.getElementById('weight-val');
  const searchInput = document.getElementById('search-input');

  const apps = new Set();
  const envs = new Set();
  const cats = new Set();
  DATA.nodes.forEach((n) => {
    if (n.nodeType === 'knowledge') {
      apps.add(n.appId);
      envs.add(n.environment);
      cats.add(n.category);
    } else if (n.nodeType === 'app') {
      apps.add(n.label);
    } else if (n.nodeType === 'env') {
      envs.add((n.metadata && n.metadata.environment) || n.label);
    }
  });
  Array.from(apps).sort().forEach((a) => {
    const o = document.createElement('option'); o.value = a; o.textContent = 'App: ' + a; appSel.appendChild(o);
  });
  Array.from(envs).sort().forEach((e) => {
    const o = document.createElement('option'); o.value = e; o.textContent = 'Env: ' + e; envSel.appendChild(o);
  });
  Array.from(cats).sort().forEach((c) => {
    const o = document.createElement('option'); o.value = c; o.textContent = 'Loại: ' + c; catSel.appendChild(o);
  });

  if (DATA.initialFilter.appId !== 'all') appSel.value = DATA.initialFilter.appId;
  if (DATA.initialFilter.environment !== 'all') envSel.value = DATA.initialFilter.environment;

  // Build simulation nodes
  const canvas = document.getElementById('graph-canvas');
  const ctx = canvas.getContext('2d');
  let width = 800, height = 600;
  let camX = 0, camY = 0, zoom = 1;

  function resize() {
    const rect = canvas.parentElement.getBoundingClientRect();
    width = rect.width;
    height = rect.height;
    canvas.width = width * window.devicePixelRatio;
    canvas.height = height * window.devicePixelRatio;
    ctx.setTransform(window.devicePixelRatio, 0, 0, window.devicePixelRatio, 0, 0);
  }
  window.addEventListener('resize', resize);
  resize();

  // Compute separated island centers per App so independent apps never visually tangle
  const appList = Array.from(apps).sort();
  const appCenters = new Map();
  appList.forEach((a, idx) => {
    const ang = (idx / Math.max(1, appList.length)) * Math.PI * 2;
    const spread = appList.length > 1 ? 260 : 0;
    appCenters.set(a, { cx: Math.cos(ang) * spread, cy: Math.sin(ang) * spread });
  });

  const simNodes = DATA.nodes.map((n, i) => {
    const nodeApp = n.nodeType === 'knowledge'
      ? n.appId
      : n.nodeType === 'app'
      ? n.label
      : (n.metadata && n.metadata.appId) || 'global';
    const center = appCenters.get(nodeApp) || { cx: 0, cy: 0 };
    const angle = (i / Math.max(1, DATA.nodes.length)) * Math.PI * 2;
    const dist = n.nodeType === 'app' ? 10 : n.nodeType === 'knowledge' ? 130 : 75;
    const weight = n.nodeType === 'knowledge' ? (n.metrics?.effectiveWeight ?? 0.5) : 0.7;
    const radius =
      n.nodeType === 'app' ? 24 :
      n.nodeType === 'env' ? 18 :
      n.nodeType === 'suite' ? 17 :
      n.nodeType === 'knowledge' ? (10 + weight * 14) : 13;
    return {
      raw: n,
      id: n.id,
      appKey: nodeApp,
      anchorX: center.cx,
      anchorY: center.cy,
      label: n.nodeType === 'knowledge' ? n.title : n.label,
      color: n.nodeType === 'knowledge' ? (COLORS[n.category] || '#38bdf8') : (COLORS[n.nodeType] || '#94a3b8'),
      radius,
      x: center.cx + Math.cos(angle) * dist + (Math.random() - 0.5) * 20,
      y: center.cy + Math.sin(angle) * dist + (Math.random() - 0.5) * 20,
      vx: 0,
      vy: 0,
    };
  });
  const nodeMap = new Map(simNodes.map((n) => [n.id, n]));
  const simEdges = DATA.edges
    .filter((e) => nodeMap.has(e.source) && nodeMap.has(e.target))
    .map((e) => ({ raw: e, source: nodeMap.get(e.source), target: nodeMap.get(e.target) }));

  let visibleIds = new Set();
  let selectedId = null;
  let focus1Hop = new Set();
  let focus2Hop = new Set();

  function recomputeFilters() {
    const fApp = appSel.value;
    const fEnv = envSel.value;
    const fCat = catSel.value;
    const fStatus = statusSel.value;
    const minW = parseFloat(weightRange.value);
    const q = searchInput.value.trim().toLowerCase();
    weightVal.textContent = minW.toFixed(2);

    const matchedKn = new Set();
    simNodes.forEach((sn) => {
      const n = sn.raw;
      if (n.nodeType !== 'knowledge') return;
      if (fApp !== 'all' && n.appId !== fApp) return;
      if (fEnv !== 'all' && n.environment !== fEnv) return;
      if (fCat !== 'all' && n.category !== fCat) return;
      if (fStatus !== 'all' && n.status !== fStatus) return;
      if ((n.metrics?.effectiveWeight ?? 0) < minW) return;
      if (q && !(n.title + ' ' + n.content + ' ' + (n.tags || []).join(' ')).toLowerCase().includes(q)) return;
      matchedKn.add(sn.id);
    });

    visibleIds = new Set(matchedKn);
    // Include structural nodes connected to visible knowledge nodes (or matching search)
    simEdges.forEach((e) => {
      if (matchedKn.has(e.source.id)) visibleIds.add(e.target.id);
      if (matchedKn.has(e.target.id)) visibleIds.add(e.source.id);
    });
    if (matchedKn.size === 0 && fApp === 'all' && fEnv === 'all' && fCat === 'all' && fStatus === 'all' && minW === 0 && !q) {
      simNodes.forEach((sn) => visibleIds.add(sn.id));
    }

    const visEdgeCount = simEdges.filter((e) => visibleIds.has(e.source.id) && visibleIds.has(e.target.id)).length;
    document.getElementById('stats-pill').textContent = visibleIds.size + ' nodes · ' + visEdgeCount + ' edges';
  }

  function setFocus(id) {
    selectedId = id;
    focus1Hop = new Set();
    focus2Hop = new Set();
    if (!id) {
      renderInspector(null);
      return;
    }
    focus1Hop.add(id);
    simEdges.forEach((e) => {
      if (e.source.id === id) focus1Hop.add(e.target.id);
      if (e.target.id === id) focus1Hop.add(e.source.id);
    });
    simEdges.forEach((e) => {
      if (focus1Hop.has(e.source.id) && !focus1Hop.has(e.target.id)) focus2Hop.add(e.target.id);
      if (focus1Hop.has(e.target.id) && !focus1Hop.has(e.source.id)) focus2Hop.add(e.source.id);
    });
    renderInspector(nodeMap.get(id) || null);
  }

  function escapeHtml(s) {
    return String(s || '').replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;');
  }

  function renderInspector(sn) {
    const el = document.getElementById('inspector');
    if (!sn) {
      el.innerHTML = '<div class="empty-state">Click vào bất kỳ node nào trên đồ thị để xem chi tiết trọng số và mạng lưới liên kết 1-2 hop.</div>';
      return;
    }
    const n = sn.raw;
    const connected = simEdges
      .filter((e) => e.source.id === n.id || e.target.id === n.id)
      .map((e) => {
        const other = e.source.id === n.id ? e.target : e.source;
        const dir = e.source.id === n.id ? '→' : '←';
        return { other, relation: e.raw.relation, weight: e.raw.weight, dir };
      })
      .sort((a, b) => b.weight - a.weight);

    let html = '<div>';
    html += '<div class="section-title">' + escapeHtml(n.nodeType === 'knowledge' ? n.category : n.nodeType) + '</div>';
    html += '<h3 style="font-size:15px;margin-bottom:8px;">' + escapeHtml(sn.label) + '</h3>';
    html += '<div class="badge-row">';
    html += '<span class="badge">' + escapeHtml(n.id) + '</span>';
    if (n.nodeType === 'knowledge') {
      html += '<span class="badge">app: ' + escapeHtml(n.appId) + '</span>';
      html += '<span class="badge">env: ' + escapeHtml(n.environment) + '</span>';
      html += '<span class="badge ' + (n.status === 'needs_review' ? 'danger' : n.status === 'active' ? 'success' : '') + '">' + escapeHtml(n.status) + '</span>';
      if (n.pinned) html += '<span class="badge pinned">PINNED</span>';
    }
    html += '</div></div>';

    if (n.nodeType === 'knowledge') {
      html += '<div><div class="section-title">Nội dung tri thức</div><div class="card">' + escapeHtml(n.content) + '</div></div>';

      const b = n.breakdown || {};
      const ew = n.metrics?.effectiveWeight ?? 0;
      html += '<div><div class="section-title">Phân tích Trọng số (Weight Breakdown)</div><div class="card">';
      html += '<div class="metric-row"><span>Effective Weight</span><strong>' + ew.toFixed(3) + ' / 1.0</strong></div>';
      html += '<div class="bar-bg"><div class="bar-fill" style="width:' + Math.round(ew * 100) + '%"></div></div>';
      html += '<div class="metric-row"><span>Base Weight (' + escapeHtml(n.source) + ')</span><span>' + (b.baseWeight ?? 0) + '</span></div>';
      html += '<div class="metric-row"><span>Bayesian Success (' + n.metrics.successCount + '✓ / ' + n.metrics.failCount + '✕)</span><span>' + (b.bayesianSuccess ?? 0) + '</span></div>';
      html += '<div class="metric-row"><span>Temporal Decay (' + (b.ageDays ?? 0) + 'd / H=' + (b.halfLifeDays ?? 30) + 'd)</span><span>' + (b.decayFactor ?? 1) + '</span></div>';
      html += '<div class="metric-row"><span>Frequency Boost (' + n.metrics.hitCount + ' hits)</span><span>+' + (b.frequencyBoost ?? 0) + '</span></div>';
      html += '</div></div>';
    }

    html += '<div><div class="section-title">Liên kết trực tiếp (' + connected.length + ')</div>';
    if (connected.length === 0) {
      html += '<div class="empty-state">Chưa có liên kết.</div>';
    } else {
      connected.forEach((c) => {
        html += '<div class="link-item" data-jump="' + escapeHtml(c.other.id) + '">' +
          '<div><div class="link-rel">' + c.dir + ' ' + escapeHtml(c.relation) + '</div><div>' + escapeHtml(c.other.label) + '</div></div>' +
          '<span class="badge">w=' + c.weight.toFixed(2) + '</span>' +
          '</div>';
      });
    }
    html += '</div>';
    el.innerHTML = html;

    el.querySelectorAll('[data-jump]').forEach((item) => {
      item.addEventListener('click', () => {
        const targetId = item.getAttribute('data-jump');
        setFocus(targetId);
      });
    });
  }

  // Force simulation tick
  function tick() {
    const active = simNodes.filter((n) => visibleIds.has(n.id));
    for (let i = 0; i < active.length; i++) {
      const a = active[i];
      // pull gently toward own app island center so independent apps stay cleanly separated
      a.vx += (a.anchorX - a.x) * 0.004;
      a.vy += (a.anchorY - a.y) * 0.004;
      for (let j = i + 1; j < active.length; j++) {
        const b = active[j];
        let dx = b.x - a.x;
        let dy = b.y - a.y;
        let d2 = dx * dx + dy * dy + 1;
        let d = Math.sqrt(d2);
        let force = 2600 / d2;
        let fx = (dx / d) * force;
        let fy = (dy / d) * force;
        a.vx -= fx; a.vy -= fy;
        b.vx += fx; b.vy += fy;
      }
    }

    simEdges.forEach((e) => {
      if (!visibleIds.has(e.source.id) || !visibleIds.has(e.target.id)) return;
      const dx = e.target.x - e.source.x;
      const dy = e.target.y - e.source.y;
      const d = Math.sqrt(dx * dx + dy * dy) || 1;
      const ideal = 120;
      const f = (d - ideal) * 0.018;
      const fx = (dx / d) * f;
      const fy = (dy / d) * f;
      e.source.vx += fx; e.source.vy += fy;
      e.target.vx -= fx; e.target.vy -= fy;
    });

    active.forEach((n) => {
      if (draggingNode === n) return;
      n.vx *= 0.84;
      n.vy *= 0.84;
      n.x += n.vx;
      n.y += n.vy;
    });
  }

  function drawNodeShape(n) {
    const r = n.radius;
    const t = n.raw.nodeType;
    ctx.beginPath();
    if (t === 'app') {
      // Hexagon
      for (let i = 0; i < 6; i++) {
        const ang = (Math.PI / 3) * i - Math.PI / 6;
        const px = n.x + r * Math.cos(ang);
        const py = n.y + r * Math.sin(ang);
        if (i === 0) ctx.moveTo(px, py); else ctx.lineTo(px, py);
      }
      ctx.closePath();
    } else if (t === 'env') {
      // Diamond
      ctx.moveTo(n.x, n.y - r);
      ctx.lineTo(n.x + r, n.y);
      ctx.lineTo(n.x, n.y + r);
      ctx.lineTo(n.x - r, n.y);
      ctx.closePath();
    } else if (t === 'page') {
      // Rounded square
      const s = r * 1.65;
      const x = n.x - s / 2, y = n.y - s / 2, rad = 5;
      ctx.moveTo(x + rad, y);
      ctx.lineTo(x + s - rad, y);
      ctx.quadraticCurveTo(x + s, y, x + s, y + rad);
      ctx.lineTo(x + s, y + s - rad);
      ctx.quadraticCurveTo(x + s, y + s, x + s - rad, y + s);
      ctx.lineTo(x + rad, y + s);
      ctx.quadraticCurveTo(x, y + s, x, y + s - rad);
      ctx.lineTo(x, y + rad);
      ctx.quadraticCurveTo(x, y, x + rad, y);
      ctx.closePath();
    } else if (t === 'suite' || t === 'case') {
      // Rectangle / square
      const w = t === 'suite' ? r * 2.1 : r * 1.5;
      const h = t === 'suite' ? r * 1.3 : r * 1.5;
      ctx.rect(n.x - w / 2, n.y - h / 2, w, h);
    } else if (t === 'role') {
      // Pentagon
      for (let i = 0; i < 5; i++) {
        const ang = (Math.PI * 2 / 5) * i - Math.PI / 2;
        const px = n.x + r * Math.cos(ang);
        const py = n.y + r * Math.sin(ang);
        if (i === 0) ctx.moveTo(px, py); else ctx.lineTo(px, py);
      }
      ctx.closePath();
    } else {
      // Knowledge node: circle
      ctx.arc(n.x, n.y, r, 0, Math.PI * 2);
    }
  }

  function draw() {
    ctx.clearRect(0, 0, width, height);
    ctx.save();
    ctx.translate(width / 2 + camX, height / 2 + camY);
    ctx.scale(zoom, zoom);

    // Draw edges with directional arrowheads
    simEdges.forEach((e) => {
      if (!visibleIds.has(e.source.id) || !visibleIds.has(e.target.id)) return;
      const inFocus = !selectedId || (focus1Hop.has(e.source.id) && focus1Hop.has(e.target.id));
      const in2Hop = !selectedId || ((focus1Hop.has(e.source.id) || focus2Hop.has(e.source.id)) && (focus1Hop.has(e.target.id) || focus2Hop.has(e.target.id)));
      const strokeColor = inFocus ? 'rgba(148, 163, 184, 0.72)' : in2Hop ? 'rgba(148, 163, 184, 0.25)' : 'rgba(51, 65, 85, 0.12)';

      const dx = e.target.x - e.source.x;
      const dy = e.target.y - e.source.y;
      const dist = Math.sqrt(dx * dx + dy * dy) || 1;
      const ux = dx / dist, uy = dy / dist;
      const endX = e.target.x - ux * (e.target.radius + 4);
      const endY = e.target.y - uy * (e.target.radius + 4);

      ctx.beginPath();
      ctx.moveTo(e.source.x, e.source.y);
      ctx.lineTo(endX, endY);
      ctx.strokeStyle = strokeColor;
      ctx.lineWidth = Math.max(0.8, e.raw.weight * 2.4);
      ctx.stroke();

      // Arrowhead
      const headLen = 6;
      const angle = Math.atan2(dy, dx);
      ctx.beginPath();
      ctx.moveTo(endX, endY);
      ctx.lineTo(endX - headLen * Math.cos(angle - Math.PI / 6), endY - headLen * Math.sin(angle - Math.PI / 6));
      ctx.lineTo(endX - headLen * Math.cos(angle + Math.PI / 6), endY - headLen * Math.sin(angle + Math.PI / 6));
      ctx.closePath();
      ctx.fillStyle = strokeColor;
      ctx.fill();

      if (selectedId && inFocus) {
        const mx = (e.source.x + e.target.x) / 2;
        const my = (e.source.y + e.target.y) / 2;
        ctx.fillStyle = '#94a3b8';
        ctx.font = '9px ui-monospace, monospace';
        ctx.textAlign = 'center';
        ctx.fillText(e.raw.relation, mx, my - 3);
      }
    });

    // Draw nodes with distinct shapes per type
    simNodes.forEach((n) => {
      if (!visibleIds.has(n.id)) return;
      const isSelected = selectedId === n.id;
      const is1Hop = focus1Hop.has(n.id);
      const is2Hop = focus2Hop.has(n.id);
      let alpha = !selectedId ? 1.0 : isSelected || is1Hop ? 1.0 : is2Hop ? 0.55 : 0.12;
      if (n.raw.nodeType === 'knowledge' && n.raw.status === 'stale') alpha *= 0.65;
      if (n.raw.nodeType === 'knowledge' && (n.raw.status === 'archived' || n.raw.status === 'superseded')) alpha *= 0.4;

      ctx.save();
      ctx.globalAlpha = alpha;
      drawNodeShape(n);
      ctx.fillStyle = n.color;
      ctx.fill();

      if (isSelected) {
        ctx.lineWidth = 3;
        ctx.strokeStyle = '#ffffff';
        ctx.stroke();
      } else if (n.raw.pinned) {
        ctx.lineWidth = 2.5;
        ctx.strokeStyle = '#f59e0b';
        ctx.stroke();
      } else if (n.raw.status === 'needs_review') {
        ctx.lineWidth = 2.5;
        ctx.setLineDash([4, 3]);
        ctx.strokeStyle = '#ef4444';
        ctx.stroke();
      }

      // Label
      ctx.setLineDash([]);
      ctx.fillStyle = '#f1f5f9';
      ctx.font = (n.raw.nodeType === 'app' ? 'bold 12px ' : '11px ') + '-apple-system, sans-serif';
      ctx.textAlign = 'center';
      const shortLabel = n.label.length > 28 ? n.label.slice(0, 27) + '…' : n.label;
      ctx.fillText(shortLabel, n.x, n.y + n.radius + 13);
      ctx.restore();
    });

    ctx.restore();
  }

  function loop() {
    tick();
    draw();
    requestAnimationFrame(loop);
  }

  // Mouse interactions
  let draggingNode = null;
  let panning = false;
  let lastMouse = { x: 0, y: 0 };
  let moved = false;

  function screenToWorld(sx, sy) {
    return {
      x: (sx - width / 2 - camX) / zoom,
      y: (sy - height / 2 - camY) / zoom,
    };
  }

  function findNodeAt(wx, wy) {
    for (let i = simNodes.length - 1; i >= 0; i--) {
      const n = simNodes[i];
      if (!visibleIds.has(n.id)) continue;
      const dx = wx - n.x, dy = wy - n.y;
      if (dx * dx + dy * dy <= (n.radius + 4) * (n.radius + 4)) return n;
    }
    return null;
  }

  canvas.addEventListener('mousedown', (e) => {
    const rect = canvas.getBoundingClientRect();
    const w = screenToWorld(e.clientX - rect.left, e.clientY - rect.top);
    const hit = findNodeAt(w.x, w.y);
    moved = false;
    lastMouse = { x: e.clientX, y: e.clientY };
    if (hit) draggingNode = hit;
    else panning = true;
  });

  window.addEventListener('mousemove', (e) => {
    const dx = e.clientX - lastMouse.x;
    const dy = e.clientY - lastMouse.y;
    if (Math.abs(dx) > 2 || Math.abs(dy) > 2) moved = true;
    lastMouse = { x: e.clientX, y: e.clientY };
    if (draggingNode) {
      draggingNode.x += dx / zoom;
      draggingNode.y += dy / zoom;
      draggingNode.vx = 0; draggingNode.vy = 0;
    } else if (panning) {
      camX += dx;
      camY += dy;
    }
  });

  window.addEventListener('mouseup', (e) => {
    if (!moved) {
      const rect = canvas.getBoundingClientRect();
      const w = screenToWorld(e.clientX - rect.left, e.clientY - rect.top);
      const hit = findNodeAt(w.x, w.y);
      setFocus(hit ? hit.id : null);
    }
    draggingNode = null;
    panning = false;
  });

  canvas.addEventListener('wheel', (e) => {
    e.preventDefault();
    const factor = e.deltaY < 0 ? 1.12 : 0.9;
    zoom = Math.max(0.25, Math.min(3.0, zoom * factor));
  }, { passive: false });

  [appSel, envSel, catSel, statusSel, weightRange, searchInput].forEach((el) => {
    el.addEventListener('input', recomputeFilters);
    el.addEventListener('change', recomputeFilters);
  });

  document.getElementById('btn-reset').addEventListener('click', () => {
    camX = 0; camY = 0; zoom = 1;
    appSel.value = 'all'; envSel.value = 'all'; catSel.value = 'all';
    statusSel.value = 'all'; weightRange.value = '0'; searchInput.value = '';
    setFocus(null);
    recomputeFilters();
  });

  document.getElementById('btn-clear-focus').addEventListener('click', () => setFocus(null));

  recomputeFilters();
  loop();
})();
</script>
</body>
</html>`;
  }
}

export const knowledgeVisualizer = new KnowledgeVisualizer();
