import fs from 'node:fs';
import path from 'node:path';
import { KnowledgeCategory, KnowledgeSource } from './types.js';

export interface ClassificationInput {
  title?: string;
  content: string;
  url?: string;
  explicitAppId?: string;
  explicitEnv?: string;
  explicitCategory?: KnowledgeCategory;
  activeEnv?: string;
  source?: KnowledgeSource;
  oracleType?: string;
  appAliases?: Record<string, string>;
  workspaceRoot?: string;
}

export interface ClassificationResult {
  appId: string;
  environment: string;
  category: KnowledgeCategory;
  urlPattern?: string;
  inferredTags: string[];
}

const CATEGORY_RULES: Array<{ category: KnowledgeCategory; patterns: RegExp[] }> = [
  {
    category: 'known_defect',
    patterns: [
      /\b(js_exception|uncaught|typeerror|referenceerror|http_server_error|500|502|503|504|crash|bug|defect|broken|lỗi ngầm|ngoại lệ)\b/i,
    ],
  },
  {
    category: 'auth_flow',
    patterns: [
      /\b(auth|login|logout|signin|signup|jwt|token|cookie|session|oauth|sso|password|credential|role|permission|401|403|đăng nhập|phiên|quyền)\b/i,
    ],
  },
  {
    category: 'api_contract',
    patterns: [
      /\b(api|endpoint|graphql|rest|http_client_error|status\s*[45]\d{2}|json|payload|request|response|webhook|cors|rate\s*limit|fetch|xhr)\b/i,
    ],
  },
  {
    category: 'flaky_workaround',
    patterns: [
      /\b(flaky|timeout|retry|wait|sleep|debounce|animation|race\s*condition|clean[- ]?slate|clear\s*cookies|reload|stale\s*element|chờ|thử lại|ổn định)\b/i,
    ],
  },
  {
    category: 'test_data',
    patterns: [
      /\b(naughty|xss|sqli|sql\s*injection|boundary|maxlength|unicode|emoji|fixture|seed\s*data|mock\s*user|invalid\s*email|dữ liệu mẫu|ký tự đặc biệt)\b/i,
    ],
  },
  {
    category: 'business_rule',
    patterns: [
      /\b(validation|required|rule|policy|discount|price|checkout|cart|order|workflow|constraint|must\s+be|cannot\s+be|bắt buộc|nghiệp vụ|quy tắc|giỏ hàng|thanh toán)\b/i,
    ],
  },
  {
    category: 'ui_pattern',
    patterns: [
      /\b(selector|locator|button|input|dropdown|select|modal|dialog|tooltip|form|field|placeholder|label|checkbox|radio|table|sidebar|nút|ô nhập|giao diện|phần tử)\b/i,
    ],
  },
  {
    category: 'heuristic',
    patterns: [
      /\b(sfdipot|bva|equivalence|heuristic|exploratory|checklist|idempotency|ma trận)\b/i,
    ],
  },
];

export class KnowledgeClassifier {
  public sanitizeSlug(raw: string): string {
    return raw
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 64) || 'global';
  }

  public inferAppId(
    url?: string,
    explicitAppId?: string,
    appAliases: Record<string, string> = {},
    workspaceRoot?: string
  ): string {
    if (explicitAppId && explicitAppId.trim()) {
      const cleaned = this.sanitizeSlug(explicitAppId.trim());
      return appAliases[cleaned] || cleaned;
    }

    if (url) {
      try {
        const parsed = new URL(url);
        const hostname = parsed.hostname.toLowerCase();

        if (appAliases[hostname]) {
          return this.sanitizeSlug(appAliases[hostname]);
        }

        if (hostname === 'localhost' || hostname === '127.0.0.1' || hostname === '0.0.0.0') {
          const pkgName = this.readWorkspacePackageName(workspaceRoot);
          const portSuffix = parsed.port ? `-${parsed.port}` : '';
          return this.sanitizeSlug(pkgName ? `${pkgName}${portSuffix}` : `localhost${portSuffix}`);
        }

        // Strip common environment/www prefixes to keep same app unified across envs
        const stripped = hostname
          .replace(/^(www|stg|staging|dev|qa|uat|test|beta|app|demo)\./, '')
          .replace(/\.(com|net|org|io|vn|in|co|dev|app|ai|edu|gov)(\.[a-z]{2})?$/, '');

        const candidate = this.sanitizeSlug(stripped || hostname);
        return appAliases[candidate] || candidate;
      } catch {
        // Invalid URL, fall through
      }
    }

    const pkgName = this.readWorkspacePackageName(workspaceRoot);
    return pkgName ? this.sanitizeSlug(pkgName) : 'global';
  }

  public inferEnvironment(url?: string, explicitEnv?: string, activeEnv?: string): string {
    if (explicitEnv && explicitEnv.trim()) {
      return this.normalizeEnv(explicitEnv.trim());
    }

    if (url) {
      try {
        const hostname = new URL(url).hostname.toLowerCase();
        if (hostname === 'localhost' || hostname === '127.0.0.1' || hostname.endsWith('.local')) {
          return 'local';
        }
        if (/(^|[.-])(stg|staging|preprod)([.-]|$)/.test(hostname)) {
          return 'staging';
        }
        if (/(^|[.-])(uat|qa|test|sandbox)([.-]|$)/.test(hostname)) {
          return 'uat';
        }
        if (/(^|[.-])(dev|develop)([.-]|$)/.test(hostname)) {
          return 'dev';
        }
        if (activeEnv && activeEnv.trim()) {
          return this.normalizeEnv(activeEnv.trim());
        }
        return 'production';
      } catch {
        // fall through
      }
    }

    if (activeEnv && activeEnv.trim()) {
      return this.normalizeEnv(activeEnv.trim());
    }

    return 'global';
  }

  public classifyCategory(
    text: string,
    explicitCategory?: KnowledgeCategory,
    source?: KnowledgeSource,
    oracleType?: string
  ): KnowledgeCategory {
    if (explicitCategory) {
      return explicitCategory;
    }

    if (oracleType) {
      if (oracleType === 'js_exception' || oracleType === 'http_server_error') {
        return 'known_defect';
      }
      if (oracleType === 'http_client_error') {
        return 'api_contract';
      }
    }

    // Score each category by pattern matches
    let bestCategory: KnowledgeCategory | null = null;
    let bestHits = 0;

    for (const rule of CATEGORY_RULES) {
      let hits = 0;
      for (const pat of rule.patterns) {
        const matches = text.match(new RegExp(pat.source, 'gi'));
        if (matches) hits += matches.length;
      }
      if (hits > bestHits) {
        bestHits = hits;
        bestCategory = rule.category;
      }
    }

    if (bestCategory) {
      return bestCategory;
    }

    if (source === 'auto_inspect') return 'ui_pattern';
    if (source === 'oracle') return 'known_defect';
    if (source === 'seed') return 'heuristic';
    return 'business_rule';
  }

  public extractUrlPattern(url?: string): string | undefined {
    if (!url) return undefined;
    try {
      const parsed = new URL(url);
      const normalizedPath = parsed.pathname
        .replace(/\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi, '/:uuid')
        .replace(/\/\d+(?=\/|$)/g, '/:id')
        .replace(/\/+$/, '') || '/';
      return normalizedPath;
    } catch {
      return undefined;
    }
  }

  public extractTags(text: string, category: KnowledgeCategory, urlPattern?: string): string[] {
    const tags = new Set<string>([category]);

    if (urlPattern && urlPattern !== '/') {
      const segments = urlPattern
        .split('/')
        .filter((s) => s && !s.startsWith(':'))
        .map((s) => s.replace(/\.[a-z]+$/i, '').toLowerCase())
        .filter((s) => s.length >= 2 && s.length <= 24);
      for (const seg of segments.slice(0, 3)) {
        tags.add(this.sanitizeSlug(seg));
      }
    }

    const keywordMatches = text.match(/\b(login|register|checkout|cart|inventory|payment|search|profile|admin|xss|sqli|jwt|cookie|timeout|modal|dropdown|validation|401|403|404|500)\b/gi);
    if (keywordMatches) {
      for (const kw of keywordMatches.slice(0, 6)) {
        tags.add(kw.toLowerCase());
      }
    }

    return Array.from(tags);
  }

  public classify(input: ClassificationInput): ClassificationResult {
    const combinedText = `${input.title || ''} ${input.content}`.trim();
    const appId = this.inferAppId(
      input.url,
      input.explicitAppId,
      input.appAliases,
      input.workspaceRoot
    );
    const environment = this.inferEnvironment(input.url, input.explicitEnv, input.activeEnv);
    const category = this.classifyCategory(
      combinedText,
      input.explicitCategory,
      input.source,
      input.oracleType
    );
    const urlPattern = this.extractUrlPattern(input.url);
    const inferredTags = this.extractTags(combinedText, category, urlPattern);

    return {
      appId,
      environment,
      category,
      urlPattern,
      inferredTags,
    };
  }

  private normalizeEnv(env: string): string {
    const lower = env.toLowerCase();
    if (lower === 'prod') return 'production';
    if (lower === 'stg') return 'staging';
    if (lower === 'development') return 'dev';
    return this.sanitizeSlug(lower);
  }

  private readWorkspacePackageName(workspaceRoot?: string): string | null {
    if (!workspaceRoot) return null;
    const pkgPath = path.join(workspaceRoot, 'package.json');
    if (!fs.existsSync(pkgPath)) return null;
    try {
      const parsed = JSON.parse(fs.readFileSync(pkgPath, 'utf8'));
      if (typeof parsed.name === 'string' && parsed.name.trim()) {
        return parsed.name.replace(/^@[^/]+\//, '');
      }
    } catch {
      // ignore
    }
    return null;
  }
}

export const knowledgeClassifier = new KnowledgeClassifier();
