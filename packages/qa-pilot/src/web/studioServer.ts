import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import YAML from 'yaml';
import {
  KnowledgeFeedbackLoop,
  KnowledgeRetriever,
  KnowledgeStore,
  KnowledgeVisualizer,
  weightEngine,
} from '../knowledge/index.js';

const MIME_TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.ico': 'image/x-icon',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
};

export interface StudioServerOptions {
  port?: number;
  workspaceRoot?: string;
}

function resolveWebAssetsDir(): string | null {
  const __dirname = path.dirname(fileURLToPath(import.meta.url));
  const candidates = [
    path.resolve(__dirname, '../../assets/web'),
    path.resolve(__dirname, '../../../assets/web'),
    path.resolve(__dirname, '../../../../client/dist'),
  ];
  for (const dir of candidates) {
    if (fs.existsSync(path.join(dir, 'index.html'))) {
      return dir;
    }
  }
  return null;
}

function readJsonBody(req: http.IncomingMessage): Promise<any> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    req.on('data', (chunk) => chunks.push(chunk));
    req.on('end', () => {
      if (chunks.length === 0) return resolve({});
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString('utf8')));
      } catch (err) {
        reject(new Error('Invalid JSON body'));
      }
    });
    req.on('error', reject);
  });
}

function sendJson(res: http.ServerResponse, status: number, payload: unknown): void {
  const body = JSON.stringify(payload);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Methods': 'GET, POST, PUT, DELETE, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type',
  });
  res.end(body);
}

function loadProjectSpecs(workspaceRoot: string, projectId = 'default'): any[] {
  const specsDir = path.join(workspaceRoot, 'tests', 'projects', projectId, 'specs');
  if (!fs.existsSync(specsDir)) return [];
  const files = fs.readdirSync(specsDir).filter((f) => f.endsWith('.yaml') || f.endsWith('.yml'));
  const items: any[] = [];
  for (const fileName of files) {
    try {
      const content = fs.readFileSync(path.join(specsDir, fileName), 'utf8');
      const spec = YAML.parse(content);
      if (spec) {
        items.push({ fileName, spec, prodSafety: { allowed: true, reason: null } });
      }
    } catch {
      // skip malformed spec
    }
  }
  return items;
}

function loadProjectEnvs(workspaceRoot: string, projectId = 'default'): any[] {
  const envsDir = path.join(workspaceRoot, 'tests', 'projects', projectId, 'envs');
  if (!fs.existsSync(envsDir)) {
    return [
      { name: 'local', is_production: false, base_url: 'http://localhost:3000', allowed_domains: ['*'] },
      { name: 'staging', is_production: false, base_url: '', allowed_domains: ['*'] },
      { name: 'production', is_production: true, base_url: '', allowed_domains: ['*'] },
    ];
  }
  const files = fs.readdirSync(envsDir).filter((f) => f.endsWith('.yaml') || f.endsWith('.yml'));
  const envs: any[] = [];
  for (const fileName of files) {
    try {
      const parsed = YAML.parse(fs.readFileSync(path.join(envsDir, fileName), 'utf8'));
      if (parsed) envs.push(parsed);
    } catch {
      // ignore
    }
  }
  return envs;
}

export async function startStudioServer(options: StudioServerOptions = {}): Promise<{
  server: http.Server;
  port: number;
  url: string;
  workspaceRoot: string;
}> {
  const workspaceRoot = options.workspaceRoot ? path.resolve(options.workspaceRoot) : process.cwd();
  const webDir = resolveWebAssetsDir();
  if (!webDir) {
    throw new Error(
      'Không tìm thấy gói giao diện Web Studio (assets/web/index.html). Vui lòng chạy npm run build trước.'
    );
  }

  const store = new KnowledgeStore(workspaceRoot);
  const retriever = new KnowledgeRetriever(store);
  const feedbackLoop = new KnowledgeFeedbackLoop(store, retriever);
  const visualizer = new KnowledgeVisualizer(store);

  const server = http.createServer(async (req, res) => {
    const method = req.method || 'GET';
    const parsedUrl = new URL(req.url || '/', 'http://localhost');
    const pathname = parsedUrl.pathname;

    if (method === 'OPTIONS') {
      res.writeHead(204, {
        'Access-Control-Allow-Origin': '*',
        'Access-Control-Allow-Methods': 'GET, POST, PUT, DELETE, OPTIONS',
        'Access-Control-Allow-Headers': 'Content-Type',
      });
      res.end();
      return;
    }

    try {
      // --- API Routes ---
      if (pathname === '/api/health') {
        sendJson(res, 200, { status: 'ok', service: 'qa-pilot-studio', workspaceRoot });
        return;
      }

      if (pathname === '/api/knowledge/graph' && method === 'GET') {
        const graph = store.loadGraph(true);
        const nowMs = Date.now();
        const nodes = Object.values(graph.nodes).map((n: any) => {
          if (n.nodeType === 'knowledge') {
            const breakdown = weightEngine.computeBreakdown(n, nowMs);
            return {
              ...n,
              metrics: { ...n.metrics, effectiveWeight: breakdown.effectiveWeight },
              breakdown,
            };
          }
          return n;
        });
        const edges = Object.values(graph.edges);
        const stats = store.computeStats(nowMs);
        sendJson(res, 200, { updatedAt: graph.updatedAt, nodes, edges, stats });
        return;
      }

      if (pathname === '/api/knowledge/query' && method === 'POST') {
        const body = await readJsonBody(req);
        const result = retriever.query(body || {});
        sendJson(res, 200, result);
        return;
      }

      if (pathname === '/api/knowledge/upsert' && method === 'POST') {
        const body = await readJsonBody(req);
        if (!body.title || !body.content) {
          sendJson(res, 400, { error: 'Thiếu trường bắt buộc: title và content' });
          return;
        }
        const result = feedbackLoop.upsertKnowledge({
          ...body,
          source: body.source || 'manual',
        });
        visualizer.generateHtml();
        sendJson(res, 200, result);
        return;
      }

      if (pathname === '/api/knowledge/feedback' && method === 'POST') {
        const body = await readJsonBody(req);
        if (!body.nodeId || !body.outcome) {
          sendJson(res, 400, { error: 'Thiếu trường bắt buộc: nodeId và outcome' });
          return;
        }
        const updated = feedbackLoop.applyFeedback(body);
        visualizer.generateHtml();
        sendJson(res, 200, { node: updated });
        return;
      }

      // Studio metadata endpoints (so Test Studio tab works cleanly in standalone mode)
      if (pathname === '/api/specs' && method === 'GET') {
        const projectId = parsedUrl.searchParams.get('projectId') || 'default';
        sendJson(res, 200, { specs: loadProjectSpecs(workspaceRoot, projectId) });
        return;
      }

      if (pathname === '/api/envs' && method === 'GET') {
        const projectId = parsedUrl.searchParams.get('projectId') || 'default';
        sendJson(res, 200, {
          environments: loadProjectEnvs(workspaceRoot, projectId),
          availableHelpers: [],
        });
        return;
      }

      if (pathname === '/api/git/status' && method === 'GET') {
        sendJson(res, 200, {
          branch: 'local',
          ahead: 0,
          behind: 0,
          modified: [],
          hasConflicts: false,
        });
        return;
      }

      if (pathname === '/api/runner/cdp/status' && method === 'GET') {
        sendJson(res, 200, { connected: false, headless: false });
        return;
      }

      if (pathname === '/api/runner/agents' && method === 'GET') {
        sendJson(res, 200, { agents: [], activeAgentId: '' });
        return;
      }

      if (pathname.startsWith('/api/')) {
        sendJson(res, 404, { error: `API endpoint không tồn tại: ${pathname}` });
        return;
      }

      // --- Static Bundled React Web Studio ---
      const safeRel = path.normalize(pathname).replace(/^(\.\.[/\\])+/, '');
      let filePath = path.join(webDir, safeRel === '/' ? 'index.html' : safeRel);

      if (!fs.existsSync(filePath) || fs.statSync(filePath).isDirectory()) {
        // SPA fallback
        filePath = path.join(webDir, 'index.html');
      }

      const ext = path.extname(filePath).toLowerCase();
      const contentType = MIME_TYPES[ext] || 'application/octet-stream';
      const content = fs.readFileSync(filePath);
      res.writeHead(200, { 'Content-Type': contentType });
      res.end(content);
    } catch (err: any) {
      sendJson(res, 500, { error: err.message || 'Internal Studio Server Error' });
    }
  });

  // Bind port (auto-increment if busy when no explicit port forced)
  const startPort = options.port || 3456;
  const boundPort = await new Promise<number>((resolve, reject) => {
    let candidate = startPort;
    const tryListen = () => {
      server.once('error', (err: any) => {
        if (err.code === 'EADDRINUSE' && !options.port && candidate < startPort + 20) {
          candidate++;
          tryListen();
        } else {
          reject(err);
        }
      });
      server.listen(candidate, '127.0.0.1', () => {
        resolve(candidate);
      });
    };
    tryListen();
  });

  return {
    server,
    port: boundPort,
    url: `http://localhost:${boundPort}`,
    workspaceRoot,
  };
}
