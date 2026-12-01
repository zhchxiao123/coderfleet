// 固定规矩 in code: 删除、推送、发布、动密钥 always go to the person, whoever else could approve.
// One copy for both sides: 领航 (lead.ts mustAsk, run_command) and the Claude worker in the container
// (claude-worker.ts), which asks before such a tool call in every permission mode, auto included.
// Shipped into containers with the worker bundle (tasks.ts BUNDLE_FILES): node builtins only.

const DANGEROUS: readonly [RegExp, string][] = [
  [/\brm\s+(?:-\w*\s+)*-\w*[rR]|\brm\s+(?:-\S+\s+)*--recursive\b|\bfind\b.*\s-delete\b|\bshred\b/, '要删除文件'],
  [/\bgit\b[^|;&\n]*\sclean\b/, '要清掉没提交的文件（git clean）'],
  [/\bgit\b[^|;&\n]*\sreset\s[^|;&\n]*--hard\b/, '要丢掉没提交的改动（git reset --hard）'],
  [/\bgit\b[^|;&\n]*\sbranch\s[^|;&\n]*(?:-D\b|--force\b|\s-f\b)/, '要强行删除分支'],
  [/\bgit\b[^|;&\n]*\spush\b/, '要推送'],
  [/\bgit\b[^|;&\n]*\stag\s+(?!-l\b|--list\b)\S/, '要打 tag'],
  [/\b(?:npm|pnpm|yarn|cargo|twine|gem)\s+(?:\S+\s+)*(?:publish|upload)\b|\bgh\s+release\b|\brelease\.sh\b/, '要发布'],
  [/deploy/i, '看起来是部署'],
  [/\bsudo\b|\bcurl\b.*\|\s*(?:ba)?sh\b/, '要用管理员权限或直接运行下载的脚本'],
];
export const SECRET = /(?:^|[\s/'"=:])\.env(?:\.[\w.-]+)?(?=$|[\s'"])|\.ssh\/|\bid_(?:rsa|ed25519|ecdsa)\b|\.npmrc\b|\.netrc\b|\.pem\b|\bcredentials?(?:\.json)?\b|\bauth\.json\b|\.aws\/|keychain|\/proc\/\S*(?:environ|[*?[])/i;

/** Why a shell command must go to the user; '' when the fixed rules have nothing against it. */
export function dangerous(command: string): string {
  for (const [pattern, why] of DANGEROUS) if (pattern.test(command)) return why;
  return SECRET.test(command) ? '要动密钥或登录信息' : '';
}

const words = (value: unknown): string => Array.isArray(value) ? value.map(item => typeof item === 'string' ? item : '').join(' ') : typeof value === 'string' ? value : '';

/** Why a tool call with this input must go to the user: its command, or a file path it touches; '' when nothing. */
export function fixedRule(input: Record<string, unknown>): string {
  const command = [input.command, input.cmd, input.script].map(words).filter(Boolean).join('\n');
  const changes = Array.isArray(input.changes) ? input.changes.map(change => change && typeof change === 'object' ? (change as Record<string, unknown>).path : '') : [];
  const paths = [input.file_path, input.filePath, input.path, input.notebook_path, ...changes].map(words).filter(Boolean);
  return dangerous(command) || (paths.some(path => SECRET.test(' ' + path)) ? '要动密钥或登录信息' : '');
}
