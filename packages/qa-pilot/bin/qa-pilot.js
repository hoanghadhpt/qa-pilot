#!/usr/bin/env node

/**
 * QA Pilot Unified CLI & MCP Server Binary
 *
 * Usage:
 *   npx qa-pilot init [options]    -> Scaffold Playwright tests, Agent Skills & Rules
 *   npx qa-pilot server            -> Launch QA Pilot Model Context Protocol (MCP) Server
 */

import * as path from 'node:path';
import * as fs from 'node:fs';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

function openInBrowser(target) {
  const platform = process.platform;
  let cmd;
  let cmdArgs;
  if (platform === 'darwin') {
    cmd = 'open';
    cmdArgs = [target];
  } else if (platform === 'win32') {
    cmd = 'cmd';
    cmdArgs = ['/c', 'start', '', target];
  } else {
    cmd = 'xdg-open';
    cmdArgs = [target];
  }
  const child = spawn(cmd, cmdArgs, { detached: true, stdio: 'ignore' });
  child.unref();
}

const args = process.argv.slice(2);
const invokedBinary = path.basename(process.argv[1] || '');

const isServer =
  invokedBinary === 'qa-pilot-mcp' ||
  args[0] === 'server' ||
  args[0] === 'mcp';

const isWeb =
  args[0] === '-web' ||
  args[0] === '--web' ||
  args[0] === 'web' ||
  args[0] === 'ui' ||
  args[0] === 'studio' ||
  args.includes('-web') ||
  args.includes('--web');

if (isServer) {
  // Launch MCP Server
  import('../dist/index.js').catch((err) => {
    console.error('[qa-pilot] Lỗi khởi động MCP Server:', err);
    process.exit(1);
  });
} else if (isWeb) {
  if (args.includes('--graph-only')) {
    import('../dist/knowledge/index.js')
      .then(({ knowledgeVisualizer }) => {
        const res = knowledgeVisualizer.generateHtml();
        console.log(`Đã sinh đồ thị kiến thức tương tác: ${res.htmlPath} (${res.nodeCount} nodes · ${res.edgeCount} edges)`);
        if (!args.includes('--no-open')) {
          openInBrowser(res.htmlPath);
        }
      })
      .catch((err) => {
        console.error('[qa-pilot] Lỗi mở Knowledge Graph:', err.message || err);
        process.exit(1);
      });
  } else {
    // Parse optional --port <num>
    let explicitPort;
    const portIdx = args.findIndex((a) => a === '--port' || a === '-p');
    if (portIdx !== -1 && args[portIdx + 1]) {
      const parsed = Number(args[portIdx + 1]);
      if (!Number.isNaN(parsed) && parsed > 0) explicitPort = parsed;
    }

    import('../dist/web/studioServer.js')
      .then(async ({ startStudioServer }) => {
        const { url, workspaceRoot, server } = await startStudioServer({
          port: explicitPort,
          workspaceRoot: process.cwd(),
        });
        console.log(`\nQA Pilot Web Studio đang chạy tại: ${url}`);
        console.log(`Workspace hiện tại: ${workspaceRoot}`);
        console.log(`Nhấn Ctrl+C để dừng.\n`);
        if (!args.includes('--no-open')) {
          openInBrowser(url);
        }
        const shutdown = () => {
          server.close(() => process.exit(0));
        };
        process.on('SIGINT', shutdown);
        process.on('SIGTERM', shutdown);
      })
      .catch((err) => {
        console.error('[qa-pilot] Lỗi khởi động Web Studio:', err.message || err);
        process.exit(1);
      });
  }
} else if (args[0] === 'knowledge') {
  // Adaptive Knowledge Graph CLI shortcuts
  const sub = args[1] || 'stats';
  const shouldOpen = sub === 'open' || args.includes('--open') || args.includes('-o');
  import('../dist/knowledge/index.js').then(({ knowledgeVisualizer, knowledgeStore }) => {
    if (sub === 'graph' || sub === 'visualize' || sub === 'open') {
      const res = knowledgeVisualizer.generateHtml();
      console.log(`Đã sinh đồ thị kiến thức tương tác: ${res.htmlPath}`);
      console.log(`Quy mô: ${res.nodeCount} nodes · ${res.edgeCount} edges`);
      if (shouldOpen) {
        console.log('🌐 Đang mở trên trình duyệt mặc định...');
        openInBrowser(res.htmlPath);
      }
    } else {
      const stats = knowledgeStore.computeStats();
      console.log(`Adaptive Knowledge Graph (${knowledgeStore.getGraphFilePath()})`);
      console.log(`Nodes: ${stats.totalNodes} (${stats.knowledgeCount} kiến thức · ${stats.structuralCount} cấu trúc) | Edges: ${stats.totalEdges}`);
      console.log(`Apps: ${JSON.stringify(stats.byApp)}`);
      console.log(`Envs: ${JSON.stringify(stats.byEnvironment)}`);
      console.log(`Categories: ${JSON.stringify(stats.byCategory)}`);
    }
  }).catch((err) => {
    console.error('[qa-pilot] Lỗi thực thi lệnh knowledge:', err.message || err);
    process.exit(1);
  });
} else if (args[0] === 'init' || args.length > 0) {
  // Launch CLI Init / Scaffolding
  import('../dist/cli/commands/init.js').then(({ runCli }) => {
    runCli(args).catch((err) => {
      console.error('[qa-pilot] Lỗi thực thi lệnh:', err.message || err);
      process.exit(1);
    });
  }).catch((err) => {
    console.error('[qa-pilot] Lỗi nạp module CLI:', err);
    process.exit(1);
  });
} else {
  console.log(`
QA Pilot (v0.1.1) - Agentic AI Web Testing Platform

Cách dùng:
  qa-pilot -web [--port <n>] [--no-open]    Mở nhanh QA Pilot Web Studio (Test Studio + Knowledge Graph)
  qa-pilot init [targetDir] [options]       Khởi tạo Skill/Rules, .mcp.json, Playwright & Knowledge Graph
  qa-pilot server                           Khởi động máy chủ MCP Server qua luồng stdio
  qa-pilot knowledge [stats|graph|open]     Xem thống kê, sinh hoặc mở đồ thị HTML Knowledge Graph

Tùy chọn cho lệnh init:
  --agent <names>    Tên coding agent (cursor, claude, copilot, windsurf, cline, ...) hoặc 'all'
  --list-agents      Hiển thị danh sách 10 coding agent được hỗ trợ và thoát
  --dry-run          Xem trước các thay đổi dự kiến mà không ghi vào đĩa
  --force, -f        Ghi đè tệp cấu hình nếu đã tồn tại
  --skill-only       Chỉ cài đặt tầng Skill/Rules cho các coding agent
  --mcp-only         Chỉ cấu hình tệp .mcp.json
  --skip-scaffold    Bỏ qua việc tạo khung kiểm thử tests/

Ví dụ:
  npx qa-pilot init --agent all
  npx qa-pilot init --agent cursor,claude,copilot
  npx qa-pilot init --list-agents
  npx -y qa-pilot server
`);
  process.exit(0);
}
