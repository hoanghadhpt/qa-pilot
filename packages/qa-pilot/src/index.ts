#!/usr/bin/env node
import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import {
  CallToolRequestSchema,
  ListToolsRequestSchema,
} from '@modelcontextprotocol/sdk/types.js';

import { browserManager } from './engine/browserManager.js';
import { handleLaunchBrowser } from './tools/launch.js';
import { handleNavigate } from './tools/navigate.js';
import { handleAct } from './tools/act.js';
import { handleAssert } from './tools/assert.js';
import { handleInspect } from './tools/inspect.js';
import { handleGetReport } from './tools/report.js';
import { handleExportTest } from './tools/export.js';
import { handlePlanTestMatrix } from './tools/planMatrix.js';
import { handleAuthSave } from './tools/authSave.js';
import { handleAuthLoad } from './tools/authLoad.js';
import { handleAuthStatus } from './tools/authStatus.js';
import { handleAuthClear } from './tools/authClear.js';
import { handleGenerateSuite } from './tools/suiteGenerate.js';
import { handleRunSuite } from './tools/suiteRun.js';
import { handleListSuites } from './tools/suiteList.js';
import { handleGetSuiteReport } from './tools/suiteReport.js';
import { handleExportSuite } from './tools/suiteExport.js';
import {
  handleKnowledgeQuery,
  handleKnowledgeUpsert,
  handleKnowledgeFeedback,
  handleKnowledgeVisualize,
  handleKnowledgeStats,
} from './tools/knowledge.js';
import { globalRedactor } from './security/redactor.js';

const server = new Server(
  {
    name: 'qa-pilot',
    version: '0.1.0',
  },
  {
    capabilities: {
      tools: {},
    },
  }
);

// Register Tool Definitions
server.setRequestHandler(ListToolsRequestSchema, async () => {
  return {
    tools: [
      {
        name: 'qa_launch_browser',
        description: 'Khởi động phiên trình duyệt Chromium để kiểm thử tự động',
        inputSchema: {
          type: 'object',
          properties: {
            headless: {
              type: 'boolean',
              description: 'Chạy ngầm (true) hoặc hiển thị cửa sổ trực quan cho người dùng (false). Mặc định là false.',
              default: false,
            },
            environment: {
              type: 'string',
              description: 'Tên môi trường mục tiêu (local, staging, production)',
              default: 'local',
            },
          },
        },
      },
      {
        name: 'qa_navigate',
        description: 'Điều hướng trình duyệt đến một địa chỉ URL và chờ tải trang',
        inputSchema: {
          type: 'object',
          properties: {
            url: {
              type: 'string',
              description: 'Địa chỉ URL đầy đủ cần truy cập',
            },
          },
          required: ['url'],
        },
      },
      {
        name: 'qa_act',
        description: 'Thực thi hành động trên trang bằng ngôn ngữ tự nhiên (click, nhập liệu, chọn menu)',
        inputSchema: {
          type: 'object',
          properties: {
            action: {
              type: 'string',
              description: 'Mô tả hành động cần làm (VD: "Click vào nút Đăng ký", "Điền Nguyen vào ô First Name")',
            },
            optional: {
              type: 'boolean',
              description: 'Nếu là true, bước này gặp lỗi sẽ không làm hỏng kịch bản',
              default: false,
            },
          },
          required: ['action'],
        },
      },
      {
        name: 'qa_assert',
        description: 'Xác thực trạng thái hoặc nội dung thị giác trên trang web bằng ngôn ngữ tự nhiên',
        inputSchema: {
          type: 'object',
          properties: {
            assertion: {
              type: 'string',
              description: 'Khẳng định cần kiểm tra (VD: "Tiêu đề Register xuất hiện", "Nút Submit hiển thị")',
            },
          },
          required: ['assertion'],
        },
      },
      {
        name: 'qa_inspect',
        description: 'Chụp màn hình trạng thái hiện tại và liệt kê các phần tử tương tác chính',
        inputSchema: {
          type: 'object',
          properties: {},
        },
      },
      {
        name: 'qa_plan_test_matrix',
        description: 'Quét và phân tích trang web theo tư duy Senior QA để tự động lập Ma trận kiểm thử (Test Matrix) gồm Happy Path, Negative Validation, Boundary/Security, và State Idempotency trước khi thực thi',
        inputSchema: {
          type: 'object',
          properties: {
            url: {
              type: 'string',
              description: 'Địa chỉ URL cần khảo sát (tùy chọn nếu trang đã được mở sẵn)',
            },
          },
        },
      },
      {
        name: 'qa_get_report',
        description: 'Sinh và lấy đường dẫn tệp báo cáo trực quan HTML (Visual Report)',
        inputSchema: {
          type: 'object',
          properties: {},
        },
      },
      {
        name: 'qa_export_test',
        description: 'Xuất toàn bộ chuỗi hành động và xác thực trong phiên thành file mã nguồn kiểm thử',
        inputSchema: {
          type: 'object',
          properties: {
            testName: {
              type: 'string',
              description: 'Tên kịch bản (VD: "TC-01-register")',
            },
            format: {
              type: 'string',
              enum: ['playwright', 'yaml'],
              default: 'playwright',
              description: 'Định dạng xuất (playwright hoặc yaml)',
            },
            targetPath: {
              type: 'string',
              description: 'Đường dẫn lưu file (VD: "tests/e2e/register.spec.ts")',
            },
          },
          required: ['testName', 'targetPath'],
        },
      },
      {
        name: 'qa_auth_save',
        description: 'Lưu trạng thái xác thực hiện tại của trình duyệt (Cookies + LocalStorage) thành profile tái sử dụng',
        inputSchema: {
          type: 'object',
          properties: {
            role: {
              type: 'string',
              description: 'Tên vai trò hoặc tài khoản (VD: "admin", "staff", "customer-vip")',
            },
            description: {
              type: 'string',
              description: 'Ghi chú mô tả ngắn về profile này',
            },
          },
          required: ['role'],
        },
      },
      {
        name: 'qa_auth_load',
        description: 'Nạp trạng thái phiên xác thực đã lưu vào trình duyệt, tức thì bỏ qua bước đăng nhập (0.05s)',
        inputSchema: {
          type: 'object',
          properties: {
            role: {
              type: 'string',
              description: 'Tên vai trò cần nạp (VD: "admin", "customer")',
            },
            targetUrl: {
              type: 'string',
              description: 'URL cần điều hướng đến ngay sau khi nạp session',
            },
          },
          required: ['role'],
        },
      },
      {
        name: 'qa_auth_status',
        description: 'Kiểm tra hạn sử dụng và tình trạng hợp lệ của token trong profile xác thực đã lưu',
        inputSchema: {
          type: 'object',
          properties: {
            role: {
              type: 'string',
              description: 'Tên vai trò cần kiểm tra. Nếu bỏ trống, liệt kê tất cả các profile.',
            },
          },
        },
      },
      {
        name: 'qa_auth_clear',
        description: 'Làm sạch cookies và localStorage trên trình duyệt hiện tại hoặc xóa profile lưu trên ổ đĩa',
        inputSchema: {
          type: 'object',
          properties: {
            role: {
              type: 'string',
              description: 'Tên vai trò cần xóa file profile. Nếu bỏ trống, chỉ xóa session trên trình duyệt hiện tại.',
            },
          },
        },
      },
      {
        name: 'qa_generate_suite',
        description: 'Tự động phân tích giao diện URL hoặc mô tả nghiệp vụ bằng AI để sinh ra trọn bộ Test Suite hoàn chỉnh với đầy đủ các ca kiểm thử chuẩn mực (Happy Path, Negative, Boundary, Security)',
        inputSchema: {
          type: 'object',
          properties: {
            module: {
              type: 'string',
              description: 'Tên phân hệ hoặc tính năng (VD: "auth", "checkout", "profile")',
            },
            url: {
              type: 'string',
              description: 'Địa chỉ URL của trang chức năng cần khảo sát và sinh test suite',
            },
            prompt: {
              type: 'string',
              description: 'Mô tả bổ sung về nghiệp vụ hoặc các kịch bản đặc thù cần bao quát',
            },
            suiteId: {
              type: 'string',
              description: 'Mã định danh tùy chọn cho suite (VD: "auth-login")',
            },
            tags: {
              type: 'array',
              items: { type: 'string' },
              description: 'Các nhãn phân loại (VD: ["smoke", "regression"])',
            },
          },
          required: ['module'],
        },
      },
      {
        name: 'qa_run_suite',
        description: 'Thực thi toàn bộ hoặc chọn lọc các test case trong Test Suite theo bộ lọc nhãn hoặc mức độ ưu tiên',
        inputSchema: {
          type: 'object',
          properties: {
            suiteId: {
              type: 'string',
              description: 'Mã suite cần thực thi (VD: "auth-register")',
            },
            filterTags: {
              type: 'array',
              items: { type: 'string' },
              description: 'Chỉ chạy các test case có gắn các nhãn này (VD: ["smoke"])',
            },
            priority: {
              type: 'string',
              enum: ['P1', 'P2', 'P3', 'P4'],
              description: 'Lọc chạy theo mức độ ưu tiên',
            },
            headless: {
              type: 'boolean',
              default: false,
              description: 'Chế độ chạy ngầm (true) hoặc hiển thị trình duyệt trực quan (false)',
            },
          },
          required: ['suiteId'],
        },
      },
      {
        name: 'qa_list_suites',
        description: 'Liệt kê danh sách tất cả các Test Suite và Test Module hiện có trong hệ thống',
        inputSchema: {
          type: 'object',
          properties: {
            module: {
              type: 'string',
              description: 'Lọc theo tên phân hệ (tùy chọn)',
            },
          },
        },
      },
      {
        name: 'qa_get_suite_report',
        description: 'Lấy đường dẫn và thông tin tệp báo cáo trực quan HTML tổng hợp cấp Suite',
        inputSchema: {
          type: 'object',
          properties: {
            runId: {
              type: 'string',
              description: 'Mã phiên chạy suite. Nếu bỏ trống, lấy báo cáo của phiên chạy gần nhất.',
            },
          },
        },
      },
      {
        name: 'qa_export_suite',
        description: 'Xuất Test Suite thành mã nguồn kịch bản kiểm thử tự động Playwright TypeScript (.spec.ts) chuẩn',
        inputSchema: {
          type: 'object',
          properties: {
            suiteId: {
              type: 'string',
              description: 'Mã suite cần xuất',
            },
            format: {
              type: 'string',
              enum: ['playwright', 'yaml'],
              default: 'playwright',
              description: 'Định dạng xuất (mặc định là playwright)',
            },
            targetPath: {
              type: 'string',
              description: 'Đường dẫn tùy chọn lưu tệp mã nguồn',
            },
          },
          required: ['suiteId'],
        },
      },
      {
        name: 'qa_knowledge_query',
        description: 'Tra cứu tri thức từ Adaptive Knowledge Graph theo App, Môi trường, Loại kiến thức, URL hoặc từ khóa (trả kèm trọng số và liên kết 1-hop)',
        inputSchema: {
          type: 'object',
          properties: {
            query: {
              type: 'string',
              description: 'Từ khóa tìm kiếm ngữ nghĩa/BM25 (tùy chọn)',
            },
            appId: {
              type: 'string',
              description: 'Tên ứng dụng cần lọc (VD: "saucedemo")',
            },
            environment: {
              type: 'string',
              description: 'Môi trường (local, staging, uat, production, global)',
            },
            category: {
              type: 'string',
              enum: ['ui_pattern', 'business_rule', 'auth_flow', 'api_contract', 'known_defect', 'flaky_workaround', 'test_data', 'heuristic'],
              description: 'Loại kiến thức cần lọc',
            },
            url: {
              type: 'string',
              description: 'URL hiện tại để tự suy luận App, Env và Page pattern',
            },
            tags: {
              type: 'array',
              items: { type: 'string' },
              description: 'Lọc theo danh sách tags',
            },
            minWeight: {
              type: 'number',
              description: 'Ngưỡng trọng số tối thiểu (0.0 - 1.0, mặc định 0.15)',
            },
            limit: {
              type: 'number',
              description: 'Số lượng kết quả tối đa (mặc định 8)',
            },
          },
        },
      },
      {
        name: 'qa_knowledge_upsert',
        description: 'Thêm mới hoặc cập nhật kiến thức vào Adaptive Knowledge Graph (tự động phân loại App, Môi trường, Loại kiến thức, chống trùng lặp AUDN và tạo liên kết đồ thị)',
        inputSchema: {
          type: 'object',
          properties: {
            id: {
              type: 'string',
              description: 'ID node cần cập nhật trực tiếp (bỏ trống để tự động thêm mới hoặc gộp trùng)',
            },
            title: {
              type: 'string',
              description: 'Tiêu đề ngắn gọn của kiến thức',
            },
            content: {
              type: 'string',
              description: 'Nội dung chi tiết của kiến thức',
            },
            appId: {
              type: 'string',
              description: 'Tên app (tùy chọn — sẽ tự phân loại từ url nếu bỏ trống)',
            },
            environment: {
              type: 'string',
              description: 'Tên môi trường (tùy chọn — sẽ tự phân loại từ url/session nếu bỏ trống)',
            },
            category: {
              type: 'string',
              enum: ['ui_pattern', 'business_rule', 'auth_flow', 'api_contract', 'known_defect', 'flaky_workaround', 'test_data', 'heuristic'],
              description: 'Loại kiến thức (tùy chọn — sẽ tự động phân loại nếu bỏ trống)',
            },
            url: {
              type: 'string',
              description: 'URL liên quan để tự suy luận app, env và gắn liên kết tới Page',
            },
            tags: {
              type: 'array',
              items: { type: 'string' },
              description: 'Các nhãn phân loại bổ sung',
            },
            pinned: {
              type: 'boolean',
              description: 'Ghim kiến thức quan trọng để không bị suy giảm trọng số theo thời gian',
            },
            suiteId: {
              type: 'string',
              description: 'Liên kết với Test Suite',
            },
            caseId: {
              type: 'string',
              description: 'Liên kết với Test Case',
            },
            role: {
              type: 'string',
              description: 'Liên kết với Auth Role',
            },
            relatedNodeIds: {
              type: 'array',
              items: { type: 'string' },
              description: 'Danh sách ID các node kiến thức liên quan (mặc định chỉ nối trong cùng 1 App)',
            },
            allowCrossAppLinks: {
              type: 'boolean',
              default: false,
              description: 'Mặc định false để cô lập tuyệt đối các App độc lập. Chỉ bật true khi người dùng chủ động yêu cầu liên kết xuyên App trong phiên chat.',
            },
            crossAppReason: {
              type: 'string',
              description: 'Ghi chú lý do liên kết xuyên App (khi allowCrossAppLinks=true)',
            },
            supersedesId: {
              type: 'string',
              description: 'ID kiến thức cũ bị thay thế bởi kiến thức mới này (non-destructive)',
            },
          },
          required: ['title', 'content'],
        },
      },
      {
        name: 'qa_knowledge_feedback',
        description: 'Gửi phản hồi (helpful, outdated, wrong, pin, unpin, archive, supersede) để điều chỉnh trọng số và trạng thái kiến thức',
        inputSchema: {
          type: 'object',
          properties: {
            nodeId: {
              type: 'string',
              description: 'ID của Knowledge Node',
            },
            outcome: {
              type: 'string',
              enum: ['helpful', 'outdated', 'wrong', 'pin', 'unpin', 'archive', 'supersede'],
              description: 'Loại phản hồi',
            },
            note: {
              type: 'string',
              description: 'Ghi chú bổ sung (tùy chọn)',
            },
            supersededById: {
              type: 'string',
              description: 'ID kiến thức thay thế (dùng khi outcome=supersede)',
            },
          },
          required: ['nodeId', 'outcome'],
        },
      },
      {
        name: 'qa_knowledge_visualize',
        description: 'Sinh tệp HTML đồ thị kiến thức tương tác (offline) giúp người dùng trực quan hóa trọng số và liên kết 1-2 hop giữa App, Môi trường, Page, Suite và Kiến thức',
        inputSchema: {
          type: 'object',
          properties: {
            appId: {
              type: 'string',
              description: 'Lọc mặc định theo App (tùy chọn)',
            },
            environment: {
              type: 'string',
              description: 'Lọc mặc định theo Môi trường (tùy chọn)',
            },
          },
        },
      },
      {
        name: 'qa_knowledge_stats',
        description: 'Xem thống kê tổng quan Adaptive Knowledge Graph theo App, Môi trường, Loại kiến thức, Top trọng số và các mục cần rà soát',
        inputSchema: {
          type: 'object',
          properties: {},
        },
      },
      {
        name: 'qa_close_browser',
        description: 'Đóng trình duyệt và dọn dẹp phiên kiểm thử',
        inputSchema: {
          type: 'object',
          properties: {},
        },
      },
    ],
  };
});

// Handle Tool Calls
server.setRequestHandler(CallToolRequestSchema, async (request) => {
  const { name, arguments: args } = request.params;

  try {
    let result;
    switch (name) {
      case 'qa_launch_browser':
        result = await handleLaunchBrowser((args as any) || {});
        break;
      case 'qa_navigate':
        result = await handleNavigate(args as any);
        break;
      case 'qa_act':
        result = await handleAct(args as any);
        break;
      case 'qa_assert':
        result = await handleAssert(args as any);
        break;
      case 'qa_inspect':
        result = await handleInspect();
        break;
      case 'qa_plan_test_matrix':
        result = await handlePlanTestMatrix((args as any) || {});
        break;
      case 'qa_get_report':
        result = await handleGetReport();
        break;
      case 'qa_export_test':
        result = await handleExportTest(args as any);
        break;
      case 'qa_auth_save':
        result = await handleAuthSave(args as any);
        break;
      case 'qa_auth_load':
        result = await handleAuthLoad(args as any);
        break;
      case 'qa_auth_status':
        result = await handleAuthStatus((args as any) || {});
        break;
      case 'qa_auth_clear':
        result = await handleAuthClear((args as any) || {});
        break;
      case 'qa_generate_suite':
        result = await handleGenerateSuite(args as any);
        break;
      case 'qa_run_suite':
        result = await handleRunSuite(args as any);
        break;
      case 'qa_list_suites':
        result = await handleListSuites((args as any) || {});
        break;
      case 'qa_get_suite_report':
        result = await handleGetSuiteReport((args as any) || {});
        break;
      case 'qa_export_suite':
        result = await handleExportSuite(args as any);
        break;
      case 'qa_knowledge_query':
        result = await handleKnowledgeQuery((args as any) || {});
        break;
      case 'qa_knowledge_upsert':
        result = await handleKnowledgeUpsert(args as any);
        break;
      case 'qa_knowledge_feedback':
        result = await handleKnowledgeFeedback(args as any);
        break;
      case 'qa_knowledge_visualize':
        result = await handleKnowledgeVisualize((args as any) || {});
        break;
      case 'qa_knowledge_stats':
        result = await handleKnowledgeStats();
        break;
      case 'qa_close_browser':
        await browserManager.close();
        result = {
          content: [{ type: 'text', text: 'Đã đóng trình duyệt và giải phóng tài nguyên.' }],
        };
        break;
      default:
        throw new Error(`Công cụ không xác định: ${name}`);
    }

    return globalRedactor.redactObject(result);
  } catch (err: any) {
    return {
      isError: true,
      content: [
        {
          type: 'text',
          text: globalRedactor.redact(`Lỗi khi thực thi ${name}: ${err.message}`),
        },
      ],
    };
  }
});

async function main() {
  const transport = new StdioServerTransport();
  await server.connect(transport);
  console.error('[QA-Pilot MCP] Server đang chạy qua stdio');
}

// Clean shutdown
process.on('SIGINT', async () => {
  await browserManager.close();
  process.exit(0);
});

process.on('SIGTERM', async () => {
  await browserManager.close();
  process.exit(0);
});

main().catch((err) => {
  console.error('[QA-Pilot MCP] Lỗi khởi động:', err);
  process.exit(1);
});

