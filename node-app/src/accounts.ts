// Account types used by container generation, sign-in and the desktop and mobile clients.
export interface AccountType {
  readonly id: string;
  readonly label: string;
  readonly authDir: string;
  readonly envVars: Readonly<Record<string, string>>;
  readonly login: readonly string[];
  readonly envAuth: boolean;
  /** Accounts authenticated exclusively by one key, injected only for that account's turns. */
  readonly apiKeyEnv?: string;
  readonly envHint: string;
  readonly chat: boolean;
  /** Its turns can use the machine helper (helper-host.ts grants it, the type's worker connects). */
  readonly machineHelper: boolean;
}

export const ACCOUNT_TYPES: Readonly<Record<string, AccountType>> = {
  // Every type can hold conversations; see WORKERS in tasks.ts for how each one runs.
  claude: {
    id: 'claude', label: 'Claude Code', authDir: '/home/byclaw/.claude', envVars: {}, login: ['claude', 'login'], envAuth: true,
    envHint: '在环境变量里配置 ANTHROPIC_API_KEY 等，例如 ANTHROPIC_API_KEY=sk-ant-...', chat: true, machineHelper: true,
  },
  codex: {
    id: 'codex', label: 'Codex CLI', authDir: '/home/byclaw/.codex', envVars: {}, login: ['codex', 'login', '--device-auth'], envAuth: false,
    envHint: '', chat: true, machineHelper: true,
  },
  antigravity: {
    id: 'antigravity', label: 'Antigravity CLI', authDir: '/home/byclaw/.gemini', envVars: {}, login: ['agy', 'acp', '--login'], envAuth: true,
    envHint: '在环境变量里配置 GEMINI_API_KEY，或使用 Google 账号登录。', chat: true, machineHelper: true,
  },
  opencode: {
    id: 'opencode', label: 'OpenCode', authDir: '/home/byclaw/.opencode',
    envVars: {
      XDG_DATA_HOME: '/home/byclaw/.opencode/data', XDG_CONFIG_HOME: '/home/byclaw/.opencode/config',
      XDG_STATE_HOME: '/home/byclaw/.opencode/state', XDG_CACHE_HOME: '/home/byclaw/.opencode/cache',
    },
    login: ['opencode', 'auth', 'login'], envAuth: true, envHint: '填写模型 API Key。可选：CODERFLEET_AUGMENT_PROJECTS 填允许 Augment 远程索引的项目名（逗号分隔），另填 AUGMENT_SESSION_AUTH。', chat: true, machineHelper: false,
  },
  copilot: {
    id: 'copilot', label: 'GitHub Copilot', authDir: '/home/byclaw/.copilot', envVars: { COPILOT_HOME: '/home/byclaw/.copilot' },
    login: [], envAuth: true, apiKeyEnv: 'COPILOT_GITHUB_TOKEN', envHint: '请填写有 Copilot Requests 权限的 GitHub 令牌。',
    chat: true, machineHelper: false,
  },
  droid: {
    id: 'droid', label: 'Factory Droid（只读）', authDir: '/home/byclaw/.factory',
    envVars: { FACTORY_HOME_OVERRIDE: '/home/byclaw' }, login: [], envAuth: true, apiKeyEnv: 'FACTORY_API_KEY',
    envHint: '使用 Factory API Key，只读分析和复审，按用量计费。', chat: true, machineHelper: false,
  },
  kiro: {
    id: 'kiro', label: 'Kiro CLI', authDir: '/home/byclaw/.kiro', envVars: { KIRO_HOME: '/home/byclaw/.kiro' },
    login: ['kiro-cli', 'login', '--use-device-flow'], envAuth: false, envHint: '', chat: true, machineHelper: false,
  },
  hermes: {
    id: 'hermes', label: 'Hermes Agent', authDir: '/home/byclaw/.hermes', envVars: { HERMES_HOME: '/home/byclaw/.hermes' },
    login: ['hermes', 'setup'], envAuth: true, envHint: '在环境变量里配置 ANTHROPIC_API_KEY 或 OPENAI_API_KEY。新对话试用 ACP 可加 CODERFLEET_HERMES_ACP=1。', chat: true, machineHelper: false,
  },
  grok: {
    id: 'grok', label: 'Grok Build', authDir: '/home/byclaw/.grok', envVars: { GROK_HOME: '/home/byclaw/.grok', GROK_DISABLE_AUTOUPDATER: '1' },
    login: ['grok', '--no-auto-update', 'login', '--device-auth'], envAuth: true, envHint: '在环境变量里配置 XAI_API_KEY。', chat: true, machineHelper: true,
  },
  kimi: {
    id: 'kimi', label: 'Kimi Code', authDir: '/home/byclaw/.kimi-code',
    envVars: { KIMI_CODE_HOME: '/home/byclaw/.kimi-code', KIMI_CODE_NO_AUTO_UPDATE: '1', KIMI_DISABLE_TELEMETRY: '1' },
    login: ['kimi', 'login'], envAuth: true, envHint: '在环境变量里配置 KIMI_MODEL_NAME、KIMI_MODEL_API_KEY。', chat: true, machineHelper: false,
  },
  dsh: {
    id: 'dsh', label: 'DeepSeek Harness', authDir: '/home/byclaw/.dsh',
    envVars: {
      DSH_HOME: '/home/byclaw/.dsh', DSH_TELEMETRY_DISABLED: '1', DSH_PERMISSION_MODE: 'workspace-write',
      DEEPSEEK_BASE_URL: 'https://api.deepseek.com/anthropic',
    },
    login: [], envAuth: true, apiKeyEnv: 'DEEPSEEK_API_KEY', envHint: '使用 DeepSeek 开放平台的 API Key，按用量计费。',
    chat: true, machineHelper: false,
  },
  pi: {
    id: 'pi', label: 'Pi Agent', authDir: '/home/byclaw/.pi/agent', envVars: { PI_SKIP_VERSION_CHECK: '1', PI_TELEMETRY: '0' },
    login: ['pi'], envAuth: true, envHint: '在环境变量里配置 provider API Key；订阅登录在 pi 会话里执行 /login。', chat: true, machineHelper: false,
  },
};

// These integrations require an explicit account choice, including on retries and reviews.
export const EXPLICIT_ACCOUNTS: ReadonlySet<string> = new Set(['copilot', 'droid', 'kiro']);

/** Unknown types fall back to Codex, as in compose.py. */
export function accountType(id: string): AccountType {
  return ACCOUNT_TYPES[id] ?? ACCOUNT_TYPES.codex as AccountType;
}
