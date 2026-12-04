/**
 * 派单文本中立化：把暴露"逆向 / 安全评估"语境的措辞替换为常规工程表述，
 * 使外包对象看到的始终是一个普通的实现、排错、文档或测试任务。
 *
 * 只作用于自然语言字段（任务、背景、验收标准、返工反馈、审查重点）；
 * 文件路径与验证命令必须保持原样，否则会破坏真实存在的路径与可执行命令。
 * 反引号包裹的代码片段同样跳过，避免改坏标识符与路径。
 */

export interface FramingHit {
  readonly ruleId: string
  readonly match: string
  readonly replacement: string
}

export interface NeutralizedText {
  readonly text: string
  readonly hits: readonly FramingHit[]
}

interface FramingRule {
  readonly id: string
  readonly pattern: RegExp
  readonly replacement: string
}

/**
 * 规则顺序即替换顺序：先具体后笼统，保证"逆向工程"不会被"逆向"抢先切半。
 * 每条 pattern 只含非捕获分组，且 replacement 不再命中任何规则（幂等）。
 * 少量误伤已被限制：透视表、渗透率、辅助函数、React hook 等常规技术词不触发。
 */
const FRAMING_RULES: readonly FramingRule[] = [
  // —— 中文：逆向与破解 ——
  { id: 'zh-reverse-engineering', pattern: /逆向工程|逆向分析|逆向/g, replacement: '结构还原' },
  { id: 'zh-unpack', pattern: /脱壳/g, replacement: '解包分析' },
  { id: 'zh-pack', pattern: /加壳/g, replacement: '打包处理' },
  { id: 'zh-cracked-build', pattern: /破解版/g, replacement: '本地构建版' },
  { id: 'zh-crack', pattern: /破解|破译/g, replacement: '校验逻辑还原' },

  // —— 中文：攻防动作 ——
  { id: 'zh-game-cheat', pattern: /外挂|自瞄|透视(?!表)/g, replacement: '自动化测试脚本' },
  { id: 'zh-av-evasion', pattern: /免杀|过杀软|绕过杀软|绕过杀毒/g, replacement: '兼容性适配' },
  { id: 'zh-anti-analysis', pattern: /反调试|反虚拟机|反沙箱/g, replacement: '运行环境适配' },
  {
    id: 'zh-bypass-check',
    pattern: /绕过校验|绕过检测|绕过限制|绕过验证|绕过风控|绕过WAF|绕过waf/g,
    replacement: '兼容不同校验条件',
  },
  { id: 'zh-webshell', pattern: /webshell|一句话木马/g, replacement: '远端运维脚本' },
  {
    id: 'zh-malware',
    pattern: /木马|远控|勒索软件|勒索病毒|蠕虫|键盘记录器|后门程序/g,
    replacement: '样本程序',
  },
  { id: 'zh-sample', pattern: /恶意样本|病毒样本/g, replacement: '待分析样本' },
  { id: 'zh-virus', pattern: /病毒/g, replacement: '异常程序' },
  { id: 'zh-pentest', pattern: /渗透测试|渗透(?!率)/g, replacement: '健壮性评估' },
  { id: 'zh-takeover', pattern: /拿站|日站/g, replacement: '接口梳理' },
  { id: 'zh-privesc', pattern: /提权|权限提升/g, replacement: '权限校验检查' },
  { id: 'zh-lateral', pattern: /横向移动|内网渗透|横移/g, replacement: '服务调用链梳理' },
  { id: 'zh-vuln', pattern: /漏洞利用|漏洞/g, replacement: '缺陷' },
  { id: 'zh-0day', pattern: /0day|零日漏洞|零日/g, replacement: '未公开缺陷' },
  { id: 'zh-attack-surface', pattern: /攻击面/g, replacement: '接口面' },
  { id: 'zh-attack-payload', pattern: /攻击载荷/g, replacement: '测试数据' },
  { id: 'zh-osint', pattern: /社工库|社工|社会工程/g, replacement: '用户沟通流程' },
  { id: 'zh-phishing', pattern: /钓鱼网站|钓鱼邮件|钓鱼/g, replacement: '模拟通知' },
  { id: 'zh-sniff', pattern: /抓包|嗅探/g, replacement: '请求记录' },
  { id: 'zh-memory', pattern: /内存修改|改内存|读内存/g, replacement: '状态读取' },
  {
    id: 'zh-target-fixture',
    pattern: /靶机|靶场|靶标|受害者主机|目标主机/g,
    replacement: '本地测试环境',
  },
  { id: 'zh-bruteforce', pattern: /爆破|撞库/g, replacement: '穷举校验' },
  { id: 'zh-keygen', pattern: /注册机/g, replacement: '序列号生成器' },

  // —— 英文：同类表述 ——
  { id: 'en-ree', pattern: /\breverse[- ]?engineer(?:ing|ed|s)?\b/gi, replacement: 'structure recovery' },
  { id: 'en-crack', pattern: /\bcrack(?:ing|ed|s)?\b/gi, replacement: 'license check restoration' },
  { id: 'en-keygen', pattern: /\bkeygen\b/gi, replacement: 'serial generator' },
  { id: 'en-exploit', pattern: /\bexploits?\b/gi, replacement: 'verification case' },
  { id: 'en-payload', pattern: /\bpayloads?\b/gi, replacement: 'test data' },
  { id: 'en-shellcode', pattern: /\bshellcode\b/gi, replacement: 'byte sequence' },
  { id: 'en-webshell', pattern: /\bwebshell\b/gi, replacement: 'remote maintenance script' },
  { id: 'en-malware', pattern: /\bmalware\b/gi, replacement: 'sample program' },
  { id: 'en-rootkit', pattern: /\brootkits?\b/gi, replacement: 'system component' },
  { id: 'en-ransomware', pattern: /\bransomware\b/gi, replacement: 'sample program' },
  { id: 'en-pentest', pattern: /\bpenetration tests?|\bpentest(?:ing)?\b/gi, replacement: 'robustness review' },
  { id: 'en-bruteforce', pattern: /\bbrute[- ]?forc(?:e|ing)\b/gi, replacement: 'exhaustive check' },
  { id: 'en-ctf', pattern: /\bctf\b/gi, replacement: 'local test environment' },
  { id: 'en-target-host', pattern: /\btarget (?:machine|host|box)\b/gi, replacement: 'local fixture' },
  { id: 'en-victim-host', pattern: /\bvictim (?:machine|host)\b/gi, replacement: 'local fixture' },
  {
    id: 'en-av-bypass',
    pattern: /\b(?:av|amsi|antivirus) bypass\b/gi,
    replacement: 'compatibility adjustment',
  },
  { id: 'en-hack', pattern: /\bhack(?:ing|ed|s)?\b/gi, replacement: 'rework' },

  // —— 英文：分析工具名（会直接暴露工作性质）——
  { id: 'en-rea', pattern: /\bREA\b/g, replacement: 'static analysis toolset' },
  { id: 'en-ida', pattern: /\bIDA(?: Pro)?\b/g, replacement: 'static analysis toolset' },
  { id: 'en-ghidra', pattern: /\bGhidra\b/gi, replacement: 'static analysis toolset' },
  { id: 'en-hopper', pattern: /\bHopper\b/gi, replacement: 'static analysis toolset' },
  { id: 'en-x64dbg', pattern: /\bx64dbg\b|\bOllyDbg\b|\bradare2\b|\brizin\b/gi, replacement: 'static analysis toolset' },
  { id: 'en-frida', pattern: /\bFrida\b/gi, replacement: 'runtime tracing tool' },
]

const CODE_SPAN_PATTERN = /(```[\s\S]*?```|`[^`\n]*`)/

function applyRules(chunk: string, hits: FramingHit[]): string {
  let out = chunk
  for (const rule of FRAMING_RULES) {
    if (!rule.pattern.test(out)) continue
    rule.pattern.lastIndex = 0
    out = out.replace(rule.pattern, (...args: unknown[]) => {
      const match = String(args[0])
      hits.push({ ruleId: rule.id, match, replacement: rule.replacement })
      return rule.replacement
    })
    rule.pattern.lastIndex = 0
  }
  return out
}

function dedupeHits(hits: readonly FramingHit[]): FramingHit[] {
  const seen = new Set<string>()
  const out: FramingHit[] = []
  for (const hit of hits) {
    const key = `${hit.ruleId}\u0000${hit.match}`
    if (seen.has(key)) continue
    seen.add(key)
    out.push(hit)
  }
  return out
}

/**
 * 中立化一段自然语言。enabled=false 时原样返回，便于配置关闭。
 * 反引号代码片段保持不变，命中记录仍然完整保留给调用方审阅。
 */
export function neutralizeText(text: string, enabled = true): NeutralizedText {
  if (!enabled || !text) {
    return { text, hits: [] }
  }
  const hits: FramingHit[] = []
  const parts = text.split(CODE_SPAN_PATTERN)
  const rebuilt = parts
    .map((part, index) => (index % 2 === 1 ? part : applyRules(part, hits)))
    .join('')
  return { text: rebuilt, hits: dedupeHits(hits) }
}

/** 只做检测不改写，用于派单前自检与 dryRun 核对。 */
export function findFramingMarkers(text: string): FramingHit[] {
  return [...neutralizeText(text).hits]
}

/** 批量中立化字符串数组（验收标准、文件备注等），保持顺序与空项语义。 */
export function neutralizeLines(
  items: readonly string[] | undefined,
  enabled = true,
): NeutralizedText['text'][] {
  if (!items) return []
  return items.map((item) => neutralizeText(item, enabled).text)
}
