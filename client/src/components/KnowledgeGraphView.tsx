import React, { useEffect, useState, useRef, useCallback, useMemo } from 'react';
import {
  Button,
  Checkbox,
  Divider,
  Empty,
  Form,
  Input,
  Modal,
  Progress,
  Select,
  Slider,
  Space,
  Spin,
  Tag,
  Typography,
  message,
} from 'antd';
import {
  CheckCircleOutlined,
  ExclamationCircleOutlined,
  InboxOutlined,
  PlusOutlined,
  PushpinOutlined,
  ReloadOutlined,
  SearchOutlined,
} from '@ant-design/icons';

interface WeightBreakdown {
  baseWeight: number;
  bayesianSuccess: number;
  decayFactor: number;
  frequencyBoost: number;
  ageDays: number;
  halfLifeDays: number;
  effectiveWeight: number;
}

interface GraphNodeItem {
  id: string;
  nodeType: 'knowledge' | 'app' | 'env' | 'page' | 'suite' | 'case' | 'role';
  title?: string;
  label?: string;
  content?: string;
  appId?: string;
  environment?: string;
  category?: string;
  tags?: string[];
  urlPattern?: string;
  source?: string;
  status?: string;
  pinned?: boolean;
  metadata?: Record<string, string | number | boolean>;
  metrics?: {
    baseWeight: number;
    effectiveWeight: number;
    confidence: number;
    hitCount: number;
    successCount: number;
    failCount: number;
    lastUsedAt: string;
  };
  breakdown?: WeightBreakdown;
}

interface GraphEdgeItem {
  id: string;
  source: string;
  target: string;
  relation: string;
  weight: number;
  coOccurrenceCount: number;
}

interface SimNode {
  raw: GraphNodeItem;
  id: string;
  label: string;
  color: string;
  radius: number;
  anchorX: number;
  anchorY: number;
  x: number;
  y: number;
  vx: number;
  vy: number;
}

const NODE_COLORS: Record<string, string> = {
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
  heuristic: '#14b8a6',
};

const CATEGORIES = [
  'ui_pattern',
  'business_rule',
  'auth_flow',
  'api_contract',
  'known_defect',
  'flaky_workaround',
  'test_data',
  'heuristic',
];

export const KnowledgeGraphView: React.FC = () => {
  const [nodes, setNodes] = useState<GraphNodeItem[]>([]);
  const [edges, setEdges] = useState<GraphEdgeItem[]>([]);
  const [loading, setLoading] = useState(false);

  const [filterApp, setFilterApp] = useState<string>('all');
  const [filterEnv, setFilterEnv] = useState<string>('all');
  const [filterCat, setFilterCat] = useState<string>('all');
  const [filterStatus, setFilterStatus] = useState<string>('all');
  const [minWeight, setMinWeight] = useState<number>(0);
  const [searchText, setSearchText] = useState<string>('');

  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [isAddModalOpen, setIsAddModalOpen] = useState(false);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [form] = Form.useForm();

  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const simNodesRef = useRef<SimNode[]>([]);
  const camRef = useRef({ x: 0, y: 0, zoom: 1 });

  const fetchGraph = useCallback(async () => {
    setLoading(true);
    try {
      const res = await fetch('/api/knowledge/graph');
      if (!res.ok) throw new Error('Không thể tải Knowledge Graph');
      const data = await res.json();
      setNodes(data.nodes || []);
      setEdges(data.edges || []);
    } catch (err: any) {
      message.error(err.message || 'Lỗi tải đồ thị kiến thức');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    fetchGraph();
  }, [fetchGraph]);

  const appOptions = useMemo(() => {
    const set = new Set<string>();
    nodes.forEach((n) => {
      if (n.nodeType === 'knowledge' && n.appId) set.add(n.appId);
      if (n.nodeType === 'app' && n.label) set.add(n.label);
    });
    return Array.from(set).sort();
  }, [nodes]);

  const envOptions = useMemo(() => {
    const set = new Set<string>();
    nodes.forEach((n) => {
      if (n.nodeType === 'knowledge' && n.environment) set.add(n.environment);
      if (n.nodeType === 'env') {
        const envName = (n.metadata?.environment as string) || n.label;
        if (envName) set.add(envName);
      }
    });
    return Array.from(set).sort();
  }, [nodes]);

  const visibleIds = useMemo(() => {
    const matchedKn = new Set<string>();
    const q = searchText.trim().toLowerCase();

    nodes.forEach((n) => {
      if (n.nodeType !== 'knowledge') return;
      if (filterApp !== 'all' && n.appId !== filterApp) return;
      if (filterEnv !== 'all' && n.environment !== filterEnv) return;
      if (filterCat !== 'all' && n.category !== filterCat) return;
      if (filterStatus !== 'all' && n.status !== filterStatus) return;
      if ((n.metrics?.effectiveWeight ?? 0) < minWeight) return;
      if (
        q &&
        !`${n.title || ''} ${n.content || ''} ${(n.tags || []).join(' ')}`
          .toLowerCase()
          .includes(q)
      ) {
        return;
      }
      matchedKn.add(n.id);
    });

    const vis = new Set<string>(matchedKn);
    edges.forEach((e) => {
      if (matchedKn.has(e.source)) vis.add(e.target);
      if (matchedKn.has(e.target)) vis.add(e.source);
    });

    if (
      matchedKn.size === 0 &&
      filterApp === 'all' &&
      filterEnv === 'all' &&
      filterCat === 'all' &&
      filterStatus === 'all' &&
      minWeight === 0 &&
      !q
    ) {
      nodes.forEach((n) => vis.add(n.id));
    }

    return vis;
  }, [nodes, edges, filterApp, filterEnv, filterCat, filterStatus, minWeight, searchText]);

  const { focus1Hop, focus2Hop } = useMemo(() => {
    const h1 = new Set<string>();
    const h2 = new Set<string>();
    if (!selectedId) return { focus1Hop: h1, focus2Hop: h2 };
    h1.add(selectedId);
    edges.forEach((e) => {
      if (e.source === selectedId) h1.add(e.target);
      if (e.target === selectedId) h1.add(e.source);
    });
    edges.forEach((e) => {
      if (h1.has(e.source) && !h1.has(e.target)) h2.add(e.target);
      if (h1.has(e.target) && !h1.has(e.source)) h2.add(e.source);
    });
    return { focus1Hop: h1, focus2Hop: h2 };
  }, [selectedId, edges]);

  // Build simulation nodes whenever graph data changes
  useEffect(() => {
    const existingPos = new Map(simNodesRef.current.map((s) => [s.id, { x: s.x, y: s.y }]));
    const appCenters = new Map<string, { cx: number; cy: number }>();
    appOptions.forEach((a, idx) => {
      const ang = (idx / Math.max(1, appOptions.length)) * Math.PI * 2;
      const spread = appOptions.length > 1 ? 250 : 0;
      appCenters.set(a, { cx: Math.cos(ang) * spread, cy: Math.sin(ang) * spread });
    });

    simNodesRef.current = nodes.map((n, i) => {
      const nodeApp =
        n.nodeType === 'knowledge'
          ? n.appId || 'global'
          : n.nodeType === 'app'
          ? n.label || 'global'
          : (n.metadata?.appId as string) || 'global';
      const center = appCenters.get(nodeApp) || { cx: 0, cy: 0 };
      const prev = existingPos.get(n.id);
      const angle = (i / Math.max(1, nodes.length)) * Math.PI * 2;
      const dist = n.nodeType === 'app' ? 12 : n.nodeType === 'knowledge' ? 125 : 70;
      const weight = n.nodeType === 'knowledge' ? n.metrics?.effectiveWeight ?? 0.5 : 0.7;
      const radius =
        n.nodeType === 'app'
          ? 24
          : n.nodeType === 'env'
          ? 18
          : n.nodeType === 'suite'
          ? 17
          : n.nodeType === 'knowledge'
          ? 10 + weight * 14
          : 13;

      return {
        raw: n,
        id: n.id,
        label: n.nodeType === 'knowledge' ? n.title || n.id : n.label || n.id,
        color:
          n.nodeType === 'knowledge'
            ? NODE_COLORS[n.category || ''] || '#38bdf8'
            : NODE_COLORS[n.nodeType] || '#94a3b8',
        radius,
        anchorX: center.cx,
        anchorY: center.cy,
        x: prev ? prev.x : center.cx + Math.cos(angle) * dist,
        y: prev ? prev.y : center.cy + Math.sin(angle) * dist,
        vx: 0,
        vy: 0,
      };
    });
  }, [nodes, appOptions]);

  // Interactive Canvas force simulation & render loop
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    let animId = 0;
    let width = 800;
    let height = 600;
    let dragging: SimNode | null = null;
    let panning = false;
    let moved = false;
    let lastMouse = { x: 0, y: 0 };

    const resize = () => {
      const parent = canvas.parentElement;
      if (!parent) return;
      const rect = parent.getBoundingClientRect();
      width = Math.max(300, rect.width);
      height = Math.max(300, rect.height);
      const dpr = window.devicePixelRatio || 1;
      canvas.width = width * dpr;
      canvas.height = height * dpr;
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    };
    resize();
    window.addEventListener('resize', resize);

    const drawShape = (n: SimNode) => {
      const r = n.radius;
      const t = n.raw.nodeType;
      ctx.beginPath();
      if (t === 'app') {
        for (let i = 0; i < 6; i++) {
          const ang = (Math.PI / 3) * i - Math.PI / 6;
          const px = n.x + r * Math.cos(ang);
          const py = n.y + r * Math.sin(ang);
          if (i === 0) ctx.moveTo(px, py);
          else ctx.lineTo(px, py);
        }
        ctx.closePath();
      } else if (t === 'env') {
        ctx.moveTo(n.x, n.y - r);
        ctx.lineTo(n.x + r, n.y);
        ctx.lineTo(n.x, n.y + r);
        ctx.lineTo(n.x - r, n.y);
        ctx.closePath();
      } else if (t === 'page') {
        const s = r * 1.65;
        const x = n.x - s / 2;
        const y = n.y - s / 2;
        const rad = 5;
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
        const w = t === 'suite' ? r * 2.1 : r * 1.5;
        const h = t === 'suite' ? r * 1.3 : r * 1.5;
        ctx.rect(n.x - w / 2, n.y - h / 2, w, h);
      } else if (t === 'role') {
        for (let i = 0; i < 5; i++) {
          const ang = ((Math.PI * 2) / 5) * i - Math.PI / 2;
          const px = n.x + r * Math.cos(ang);
          const py = n.y + r * Math.sin(ang);
          if (i === 0) ctx.moveTo(px, py);
          else ctx.lineTo(px, py);
        }
        ctx.closePath();
      } else {
        ctx.arc(n.x, n.y, r, 0, Math.PI * 2);
      }
    };

    const tickAndDraw = () => {
      const simNodes = simNodesRef.current;
      const nodeMap = new Map(simNodes.map((s) => [s.id, s]));
      const active = simNodes.filter((n) => visibleIds.has(n.id));

      for (let i = 0; i < active.length; i++) {
        const a = active[i];
        a.vx += (a.anchorX - a.x) * 0.004;
        a.vy += (a.anchorY - a.y) * 0.004;
        for (let j = i + 1; j < active.length; j++) {
          const b = active[j];
          const dx = b.x - a.x;
          const dy = b.y - a.y;
          const d2 = dx * dx + dy * dy + 1;
          const d = Math.sqrt(d2);
          const f = 2400 / d2;
          const fx = (dx / d) * f;
          const fy = (dy / d) * f;
          a.vx -= fx;
          a.vy -= fy;
          b.vx += fx;
          b.vy += fy;
        }
      }

      edges.forEach((e) => {
        if (!visibleIds.has(e.source) || !visibleIds.has(e.target)) return;
        const s = nodeMap.get(e.source);
        const t = nodeMap.get(e.target);
        if (!s || !t) return;
        const dx = t.x - s.x;
        const dy = t.y - s.y;
        const d = Math.sqrt(dx * dx + dy * dy) || 1;
        const f = (d - 115) * 0.018;
        const fx = (dx / d) * f;
        const fy = (dy / d) * f;
        s.vx += fx;
        s.vy += fy;
        t.vx -= fx;
        t.vy -= fy;
      });

      active.forEach((n) => {
        if (dragging === n) return;
        n.vx *= 0.84;
        n.vy *= 0.84;
        n.x += n.vx;
        n.y += n.vy;
      });

      // Draw
      ctx.fillStyle = '#0f172a';
      ctx.fillRect(0, 0, width, height);
      ctx.save();
      ctx.translate(width / 2 + camRef.current.x, height / 2 + camRef.current.y);
      ctx.scale(camRef.current.zoom, camRef.current.zoom);

      edges.forEach((e) => {
        if (!visibleIds.has(e.source) || !visibleIds.has(e.target)) return;
        const s = nodeMap.get(e.source);
        const t = nodeMap.get(e.target);
        if (!s || !t) return;
        const inFocus = !selectedId || (focus1Hop.has(s.id) && focus1Hop.has(t.id));
        const in2Hop =
          !selectedId ||
          ((focus1Hop.has(s.id) || focus2Hop.has(s.id)) &&
            (focus1Hop.has(t.id) || focus2Hop.has(t.id)));
        const strokeColor = inFocus
          ? 'rgba(148, 163, 184, 0.72)'
          : in2Hop
          ? 'rgba(148, 163, 184, 0.25)'
          : 'rgba(51, 65, 85, 0.12)';

        const dx = t.x - s.x;
        const dy = t.y - s.y;
        const dist = Math.sqrt(dx * dx + dy * dy) || 1;
        const endX = t.x - (dx / dist) * (t.radius + 4);
        const endY = t.y - (dy / dist) * (t.radius + 4);

        ctx.beginPath();
        ctx.moveTo(s.x, s.y);
        ctx.lineTo(endX, endY);
        ctx.strokeStyle = strokeColor;
        ctx.lineWidth = Math.max(0.8, e.weight * 2.4);
        ctx.stroke();

        const angle = Math.atan2(dy, dx);
        const head = 6;
        ctx.beginPath();
        ctx.moveTo(endX, endY);
        ctx.lineTo(endX - head * Math.cos(angle - Math.PI / 6), endY - head * Math.sin(angle - Math.PI / 6));
        ctx.lineTo(endX - head * Math.cos(angle + Math.PI / 6), endY - head * Math.sin(angle + Math.PI / 6));
        ctx.closePath();
        ctx.fillStyle = strokeColor;
        ctx.fill();

        if (selectedId && inFocus) {
          ctx.fillStyle = '#94a3b8';
          ctx.font = '9px ui-monospace, monospace';
          ctx.textAlign = 'center';
          ctx.fillText(e.relation, (s.x + t.x) / 2, (s.y + t.y) / 2 - 3);
        }
      });

      active.forEach((n) => {
        const isSelected = selectedId === n.id;
        const is1 = focus1Hop.has(n.id);
        const is2 = focus2Hop.has(n.id);
        let alpha = !selectedId ? 1.0 : isSelected || is1 ? 1.0 : is2 ? 0.55 : 0.12;
        if (n.raw.nodeType === 'knowledge' && n.raw.status === 'stale') alpha *= 0.65;
        if (n.raw.nodeType === 'knowledge' && (n.raw.status === 'archived' || n.raw.status === 'superseded')) {
          alpha *= 0.4;
        }

        ctx.save();
        ctx.globalAlpha = alpha;
        drawShape(n);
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

        ctx.setLineDash([]);
        ctx.fillStyle = '#f1f5f9';
        ctx.font = `${n.raw.nodeType === 'app' ? 'bold 12px' : '11px'} -apple-system, sans-serif`;
        ctx.textAlign = 'center';
        const short = n.label.length > 26 ? `${n.label.slice(0, 25)}…` : n.label;
        ctx.fillText(short, n.x, n.y + n.radius + 13);
        ctx.restore();
      });

      ctx.restore();
      animId = requestAnimationFrame(tickAndDraw);
    };

    const screenToWorld = (sx: number, sy: number) => ({
      x: (sx - width / 2 - camRef.current.x) / camRef.current.zoom,
      y: (sy - height / 2 - camRef.current.y) / camRef.current.zoom,
    });

    const findNode = (wx: number, wy: number) => {
      const list = simNodesRef.current;
      for (let i = list.length - 1; i >= 0; i--) {
        const n = list[i];
        if (!visibleIds.has(n.id)) continue;
        const dx = wx - n.x;
        const dy = wy - n.y;
        if (dx * dx + dy * dy <= (n.radius + 5) * (n.radius + 5)) return n;
      }
      return null;
    };

    const onDown = (e: MouseEvent) => {
      const rect = canvas.getBoundingClientRect();
      const w = screenToWorld(e.clientX - rect.left, e.clientY - rect.top);
      const hit = findNode(w.x, w.y);
      moved = false;
      lastMouse = { x: e.clientX, y: e.clientY };
      if (hit) dragging = hit;
      else panning = true;
    };

    const onMove = (e: MouseEvent) => {
      const dx = e.clientX - lastMouse.x;
      const dy = e.clientY - lastMouse.y;
      if (Math.abs(dx) > 2 || Math.abs(dy) > 2) moved = true;
      lastMouse = { x: e.clientX, y: e.clientY };
      if (dragging) {
        dragging.x += dx / camRef.current.zoom;
        dragging.y += dy / camRef.current.zoom;
        dragging.vx = 0;
        dragging.vy = 0;
      } else if (panning) {
        camRef.current.x += dx;
        camRef.current.y += dy;
      }
    };

    const onUp = (e: MouseEvent) => {
      if (!moved && (dragging || panning)) {
        const rect = canvas.getBoundingClientRect();
        const w = screenToWorld(e.clientX - rect.left, e.clientY - rect.top);
        const hit = findNode(w.x, w.y);
        setSelectedId(hit ? hit.id : null);
      }
      dragging = null;
      panning = false;
    };

    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      const factor = e.deltaY < 0 ? 1.12 : 0.9;
      camRef.current.zoom = Math.max(0.25, Math.min(3.0, camRef.current.zoom * factor));
    };

    canvas.addEventListener('mousedown', onDown);
    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
    canvas.addEventListener('wheel', onWheel, { passive: false });

    animId = requestAnimationFrame(tickAndDraw);

    return () => {
      cancelAnimationFrame(animId);
      window.removeEventListener('resize', resize);
      canvas.removeEventListener('mousedown', onDown);
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
      canvas.removeEventListener('wheel', onWheel);
    };
  }, [edges, visibleIds, selectedId, focus1Hop, focus2Hop]);

  const selectedNode = useMemo(
    () => nodes.find((n) => n.id === selectedId) || null,
    [nodes, selectedId]
  );

  const selectedLinks = useMemo(() => {
    if (!selectedNode) return [];
    const nodeMap = new Map(nodes.map((n) => [n.id, n]));
    return edges
      .filter((e) => e.source === selectedNode.id || e.target === selectedNode.id)
      .map((e) => {
        const otherId = e.source === selectedNode.id ? e.target : e.source;
        const other = nodeMap.get(otherId);
        return {
          id: e.id,
          otherId,
          otherLabel: other ? (other.nodeType === 'knowledge' ? other.title : other.label) || otherId : otherId,
          relation: e.relation,
          direction: e.source === selectedNode.id ? '→' : '←',
          weight: e.weight,
        };
      })
      .sort((a, b) => b.weight - a.weight);
  }, [selectedNode, nodes, edges]);

  const sendFeedback = async (outcome: 'helpful' | 'outdated' | 'pin' | 'unpin' | 'archive') => {
    if (!selectedNode) return;
    try {
      const res = await fetch('/api/knowledge/feedback', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ nodeId: selectedNode.id, outcome }),
      });
      if (!res.ok) throw new Error('Không thể cập nhật phản hồi');
      message.success(`Đã áp dụng phản hồi '${outcome}' cho kiến thức.`);
      await fetchGraph();
    } catch (err: any) {
      message.error(err.message || 'Lỗi gửi phản hồi');
    }
  };

  const handleAddKnowledge = async () => {
    try {
      const values = await form.validateFields();
      setIsSubmitting(true);
      const res = await fetch('/api/knowledge/upsert', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          title: values.title,
          content: values.content,
          appId: values.appId || undefined,
          environment: values.environment || undefined,
          category: values.category || undefined,
          url: values.url || undefined,
          pinned: Boolean(values.pinned),
          relatedNodeIds: values.relatedNodeIds || undefined,
          allowCrossAppLinks: Boolean(values.allowCrossAppLinks),
        }),
      });
      if (!res.ok) throw new Error('Không thể lưu kiến thức');
      message.success('Đã lưu kiến thức vào Adaptive Knowledge Graph.');
      setIsAddModalOpen(false);
      form.resetFields();
      await fetchGraph();
    } catch (err: any) {
      if (err?.errorFields) return;
      message.error(err.message || 'Lỗi lưu kiến thức');
    } finally {
      setIsSubmitting(false);
    }
  };

  const visibleEdgeCount = edges.filter(
    (e) => visibleIds.has(e.source) && visibleIds.has(e.target)
  ).length;

  return (
    <div style={{ display: 'flex', flexDirection: 'column', flex: 1, minHeight: 0, background: '#0f172a' }}>
      {/* Filter Toolbar */}
      <div
        style={{
          display: 'flex',
          flexWrap: 'wrap',
          alignItems: 'center',
          gap: 8,
          padding: '8px 14px',
          background: '#1e293b',
          borderBottom: '1px solid #334155',
        }}
      >
        <Select
          size="small"
          value={filterApp}
          onChange={setFilterApp}
          style={{ width: 145 }}
          options={[
            { value: 'all', label: 'App: Tất cả' },
            ...appOptions.map((a) => ({ value: a, label: `App: ${a}` })),
          ]}
        />
        <Select
          size="small"
          value={filterEnv}
          onChange={setFilterEnv}
          style={{ width: 140 }}
          options={[
            { value: 'all', label: 'Env: Tất cả' },
            ...envOptions.map((e) => ({ value: e, label: `Env: ${e}` })),
          ]}
        />
        <Select
          size="small"
          value={filterCat}
          onChange={setFilterCat}
          style={{ width: 160 }}
          options={[
            { value: 'all', label: 'Loại: Tất cả' },
            ...CATEGORIES.map((c) => ({ value: c, label: c })),
          ]}
        />
        <Select
          size="small"
          value={filterStatus}
          onChange={setFilterStatus}
          style={{ width: 140 }}
          options={[
            { value: 'all', label: 'Trạng thái: Tất cả' },
            { value: 'active', label: 'Active' },
            { value: 'stale', label: 'Stale' },
            { value: 'needs_review', label: 'Needs Review' },
            { value: 'archived', label: 'Archived' },
          ]}
        />
        <Space size={6} style={{ color: '#cbd5e1', fontSize: 12 }}>
          <span>Weight ≥ {minWeight.toFixed(2)}</span>
          <Slider
            min={0}
            max={1}
            step={0.05}
            value={minWeight}
            onChange={setMinWeight}
            style={{ width: 90, margin: '0 6px' }}
          />
        </Space>
        <Input
          size="small"
          prefix={<SearchOutlined />}
          placeholder="Tìm kiến thức..."
          value={searchText}
          onChange={(e) => setSearchText(e.target.value)}
          style={{ width: 180 }}
          allowClear
        />
        <Button size="small" icon={<ReloadOutlined />} loading={loading} onClick={fetchGraph}>
          Làm mới
        </Button>
        <Button
          size="small"
          type="primary"
          icon={<PlusOutlined />}
          onClick={() => setIsAddModalOpen(true)}
        >
          Thêm kiến thức
        </Button>
        <Tag color="geekblue" style={{ marginLeft: 'auto' }}>
          {visibleIds.size} nodes · {visibleEdgeCount} edges
        </Tag>
      </div>

      {/* Main Canvas + Inspector */}
      <div style={{ display: 'flex', flex: 1, minHeight: 0, position: 'relative' }}>
        <div style={{ flex: 1, position: 'relative', minHeight: 0 }}>
          {loading && nodes.length === 0 ? (
            <div style={{ display: 'flex', justifyContent: 'center', alignItems: 'center', height: '100%' }}>
              <Spin tip="Đang tải Adaptive Knowledge Graph..." />
            </div>
          ) : (
            <canvas ref={canvasRef} style={{ width: '100%', height: '100%', display: 'block', cursor: 'grab' }} />
          )}
        </div>

        {/* Inspector Sidebar */}
        <div
          style={{
            width: 360,
            background: '#ffffff',
            borderLeft: '1px solid #e2e8f0',
            padding: 14,
            overflowY: 'auto',
          }}
        >
          {!selectedNode ? (
            <Empty
              image={Empty.PRESENTED_IMAGE_SIMPLE}
              description={
                <span style={{ fontSize: 12 }}>
                  Click vào một node trên đồ thị để xem trọng số, liên kết 1-2 hop và gửi phản hồi.
                  <br />
                  <br />
                  <strong>Quy ước hình dạng:</strong> Lục giác = App · Hình thoi = Env · Vuông bo = Page · Hình tròn = Kiến thức.
                </span>
              }
            />
          ) : (
            <Space direction="vertical" size="small" style={{ width: '100%' }}>
              <Space wrap size={[4, 4]}>
                <Tag color="blue">
                  {selectedNode.nodeType === 'knowledge'
                    ? selectedNode.category
                    : selectedNode.nodeType}
                </Tag>
                {selectedNode.appId && <Tag>app: {selectedNode.appId}</Tag>}
                {selectedNode.environment && <Tag color="green">env: {selectedNode.environment}</Tag>}
                {selectedNode.status && (
                  <Tag color={selectedNode.status === 'needs_review' ? 'error' : 'default'}>
                    {selectedNode.status}
                  </Tag>
                )}
                {selectedNode.pinned && <Tag color="gold">PINNED</Tag>}
              </Space>

              <Typography.Title level={5} style={{ margin: '4px 0' }}>
                {selectedNode.nodeType === 'knowledge' ? selectedNode.title : selectedNode.label}
              </Typography.Title>
              <Typography.Text type="secondary" code style={{ fontSize: 11 }}>
                {selectedNode.id}
              </Typography.Text>

              {selectedNode.nodeType === 'knowledge' && (
                <>
                  <div
                    style={{
                      background: '#f8fafc',
                      border: '1px solid #e2e8f0',
                      borderRadius: 6,
                      padding: 10,
                      fontSize: 12,
                      whiteSpace: 'pre-wrap',
                    }}
                  >
                    {selectedNode.content}
                  </div>

                  <Divider style={{ margin: '8px 0' }} />
                  <Typography.Text strong style={{ fontSize: 12 }}>
                    Phân tích Trọng số (Effective Weight)
                  </Typography.Text>
                  <Progress
                    percent={Math.round((selectedNode.metrics?.effectiveWeight ?? 0) * 100)}
                    size="small"
                    format={() => (selectedNode.metrics?.effectiveWeight ?? 0).toFixed(3)}
                  />
                  {selectedNode.breakdown && (
                    <div style={{ fontSize: 12, color: '#475569', lineHeight: 1.7 }}>
                      <div>• Base Weight ({selectedNode.source}): <strong>{selectedNode.breakdown.baseWeight}</strong></div>
                      <div>• Bayesian Success ({selectedNode.metrics?.successCount}✓ / {selectedNode.metrics?.failCount}✕): <strong>{selectedNode.breakdown.bayesianSuccess}</strong></div>
                      <div>• Decay ({selectedNode.breakdown.ageDays}d / H={selectedNode.breakdown.halfLifeDays}d): <strong>{selectedNode.breakdown.decayFactor}</strong></div>
                      <div>• Frequency Boost ({selectedNode.metrics?.hitCount} hits): <strong>+{selectedNode.breakdown.frequencyBoost}</strong></div>
                    </div>
                  )}

                  <Space wrap style={{ marginTop: 6 }}>
                    <Button size="small" icon={<CheckCircleOutlined />} onClick={() => sendFeedback('helpful')}>
                      Hữu ích
                    </Button>
                    <Button
                      size="small"
                      icon={<PushpinOutlined />}
                      onClick={() => sendFeedback(selectedNode.pinned ? 'unpin' : 'pin')}
                    >
                      {selectedNode.pinned ? 'Bỏ Pin' : 'Pin'}
                    </Button>
                    <Button size="small" icon={<ExclamationCircleOutlined />} onClick={() => sendFeedback('outdated')}>
                      Lỗi thời
                    </Button>
                    <Button size="small" danger icon={<InboxOutlined />} onClick={() => sendFeedback('archive')}>
                      Lưu trữ
                    </Button>
                  </Space>
                </>
              )}

              <Divider style={{ margin: '8px 0' }} />
              <Typography.Text strong style={{ fontSize: 12 }}>
                Liên kết trực tiếp ({selectedLinks.length})
              </Typography.Text>
              <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                {selectedLinks.map((link) => (
                  <div
                    key={link.id}
                    onClick={() => setSelectedId(link.otherId)}
                    style={{
                      padding: '6px 8px',
                      border: '1px solid #e2e8f0',
                      borderRadius: 6,
                      cursor: 'pointer',
                      fontSize: 12,
                      display: 'flex',
                      justifyContent: 'space-between',
                      alignItems: 'center',
                      gap: 6,
                    }}
                  >
                    <div>
                      <div style={{ fontSize: 10, color: '#0284c7', fontFamily: 'monospace' }}>
                        {link.direction} {link.relation}
                      </div>
                      <div>{link.otherLabel}</div>
                    </div>
                    <Tag style={{ margin: 0 }}>w={link.weight.toFixed(2)}</Tag>
                  </div>
                ))}
              </div>
            </Space>
          )}
        </div>
      </div>

      {/* Add Knowledge Modal */}
      <Modal
        title="Thêm Kiến thức vào Adaptive Knowledge Graph"
        open={isAddModalOpen}
        onCancel={() => setIsAddModalOpen(false)}
        onOk={handleAddKnowledge}
        confirmLoading={isSubmitting}
        okText="Lưu kiến thức"
        cancelText="Hủy"
      >
        <Form form={form} layout="vertical" size="small">
          <Form.Item name="title" label="Tiêu đề" rules={[{ required: true, message: 'Vui lòng nhập tiêu đề' }]}>
            <Input placeholder="VD: Form checkout yêu cầu mã bưu điện 5 chữ số" />
          </Form.Item>
          <Form.Item name="content" label="Nội dung chi tiết" rules={[{ required: true, message: 'Vui lòng nhập nội dung' }]}>
            <Input.TextArea rows={3} placeholder="Mô tả quy tắc, lỗi ngầm hoặc workaround..." />
          </Form.Item>
          <Form.Item name="url" label="URL liên quan (tự động phân loại App & Env nếu để trống)">
            <Input placeholder="https://example.com/checkout" />
          </Form.Item>
          <Space style={{ width: '100%' }} size="middle">
            <Form.Item name="appId" label="App (tùy chọn)" style={{ flex: 1 }}>
              <Input placeholder="Tự động từ URL" />
            </Form.Item>
            <Form.Item name="environment" label="Môi trường (tùy chọn)" style={{ flex: 1 }}>
              <Select
                allowClear
                placeholder="Tự động"
                options={['local', 'staging', 'uat', 'production', 'global'].map((e) => ({ value: e, label: e }))}
              />
            </Form.Item>
          </Space>
          <Form.Item name="category" label="Loại kiến thức (tùy chọn — tự động phân loại nếu bỏ trống)">
            <Select allowClear placeholder="Tự động phân loại" options={CATEGORIES.map((c) => ({ value: c, label: c }))} />
          </Form.Item>
          <Form.Item name="pinned" valuePropName="checked">
            <Checkbox>Ghim (Pinned) — không suy giảm trọng số theo thời gian</Checkbox>
          </Form.Item>
          <Form.Item name="allowCrossAppLinks" valuePropName="checked">
            <Checkbox>Cho phép liên kết xuyên App (mặc định tắt để cô lập App độc lập)</Checkbox>
          </Form.Item>
        </Form>
      </Modal>
    </div>
  );
};
