// dsh-subcon - DeepSeek Harness native web client panel.
// Registers a zero-build React settings & live monitor surface in DSH's Plugin Manager
// (`plugins.bundle.config`, `plugins.row.config`, and `plugins.item`).
window.__ModuleLoader__.load({
  id: 'dsh-subcon',
  factory: (require) => {
    var module = { exports: {} }
    var exports = module.exports
    Object.defineProperty(exports, Symbol.toStringTag, { value: 'Module' })

    const react = require('react')
    const { createElement: h, useCallback, useEffect, useMemo, useRef, useState } = react

    const PLUGIN_ID = 'dsh-subcon'
    const API_BASE = '/dsh-subcon'
    const STYLE_ID = 'dsh-subcon/panel.css'

    const PANEL_CSS = `
.dsub-main-page{height:100%;width:100%;box-sizing:border-box;overflow-y:auto;padding:28px 32px 48px}
.dsub-main-inner{max-width:900px;margin:0 auto}
.dsub-root{display:flex;flex-direction:column;gap:16px;color:var(--dsw-alias-label-primary,inherit);font-size:13px;line-height:1.5;max-width:860px}
.dsub-card{border:1px solid var(--dsw-alias-border-l2,rgba(128,128,128,.22));border-radius:12px;background:var(--dsw-alias-surface-primary,rgba(128,128,128,.04));padding:16px;display:flex;flex-direction:column;gap:12px}
.dsub-head{display:flex;align-items:flex-start;justify-content:space-between;gap:12px;flex-wrap:wrap}
.dsub-title{font-size:15px;font-weight:600;margin:0;color:var(--dsw-alias-label-primary,inherit)}
.dsub-subtitle{font-size:12px;margin:2px 0 0;color:var(--dsw-alias-label-secondary,rgba(128,128,128,.85))}
.dsub-badges{display:flex;flex-wrap:wrap;gap:6px;align-items:center}
.dsub-badge{display:inline-flex;align-items:center;gap:5px;padding:2px 8px;border-radius:999px;font-size:11.5px;font-weight:500;border:1px solid var(--dsw-alias-border-l2,rgba(128,128,128,.25));background:var(--dsw-alias-surface-secondary,rgba(128,128,128,.08))}
.dsub-badge-ok{color:#0f766e;border-color:rgba(16,185,129,.35);background:rgba(16,185,129,.12)}
.dsub-badge-warn{color:#b45309;border-color:rgba(245,158,11,.4);background:rgba(245,158,11,.12)}
.dsub-badge-err{color:#b91c1c;border-color:rgba(239,68,68,.35);background:rgba(239,68,68,.12)}
.dsub-badge-run{color:#1d4ed8;border-color:rgba(59,130,246,.35);background:rgba(59,130,246,.12)}
.dsub-dot{width:7px;height:7px;border-radius:50%;background:currentColor;display:inline-block}
.dsub-actions{display:flex;gap:8px;flex-wrap:wrap;align-items:center}
.dsub-btn{appearance:none;border:1px solid var(--dsw-alias-border-l2,rgba(128,128,128,.3));background:var(--dsw-alias-surface-secondary,rgba(128,128,128,.08));color:var(--dsw-alias-label-primary,inherit);border-radius:8px;padding:6px 12px;font-size:12.5px;font-weight:500;cursor:pointer;transition:opacity .15s ease,background .15s ease}
.dsub-btn:hover:not(:disabled){opacity:.88}
.dsub-btn:disabled{opacity:.48;cursor:not-allowed}
.dsub-btn-primary{background:var(--dsw-alias-accent-primary,#4f46e5);border-color:transparent;color:#fff}
.dsub-btn-danger{color:#dc2626;border-color:rgba(220,38,38,.35);background:rgba(220,38,38,.08)}
.dsub-grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(210px,1fr));gap:12px}
.dsub-field{display:flex;flex-direction:column;gap:4px}
.dsub-label-row{display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap}
.dsub-label{font-size:12px;font-weight:500;color:var(--dsw-alias-label-secondary,rgba(128,128,128,.9))}
.dsub-model-meta{display:inline-flex;align-items:center;gap:6px;font-size:11px;color:var(--dsw-alias-label-secondary,rgba(128,128,128,.85))}
.dsub-model-stack{display:flex;flex-direction:column;gap:6px}
.dsub-model-error{font-size:11px;color:#b91c1c;line-height:1.35;word-break:break-word}
.dsub-btn-xs{padding:2px 7px;font-size:11px;border-radius:6px;line-height:1.35}
.dsub-input,.dsub-select,.dsub-textarea{width:100%;box-sizing:border-box;border:1px solid var(--dsw-alias-border-l2,rgba(128,128,128,.3));border-radius:8px;padding:6px 10px;background:var(--dsw-alias-surface-base,transparent);color:var(--dsw-alias-label-primary,inherit);font:inherit}
.dsub-textarea{min-height:74px;resize:vertical}
.dsub-switches{display:grid;grid-template-columns:repeat(auto-fit,minmax(240px,1fr));gap:10px}
.dsub-switch{display:flex;align-items:flex-start;gap:8px;padding:8px 10px;border-radius:8px;border:1px solid var(--dsw-alias-border-l2,rgba(128,128,128,.18));cursor:pointer}
.dsub-switch input{margin-top:3px;cursor:pointer}
.dsub-switch-title{font-weight:500;font-size:12.5px}
.dsub-switch-desc{font-size:11.5px;color:var(--dsw-alias-label-secondary,rgba(128,128,128,.85))}
.dsub-notice{padding:8px 10px;border-radius:8px;font-size:12px;border:1px solid var(--dsw-alias-border-l2,rgba(128,128,128,.22));background:var(--dsw-alias-surface-secondary,rgba(128,128,128,.06))}
.dsub-notice-ok{border-color:rgba(16,185,129,.35);color:#0f766e;background:rgba(16,185,129,.1)}
.dsub-notice-err{border-color:rgba(239,68,68,.35);color:#b91c1c;background:rgba(239,68,68,.1)}
.dsub-pre{margin:0;padding:10px 12px;border-radius:8px;border:1px solid var(--dsw-alias-border-l2,rgba(128,128,128,.2));background:var(--dsw-alias-surface-secondary,rgba(128,128,128,.08));font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-size:11.5px;white-space:pre-wrap;word-break:break-word;max-height:260px;overflow:auto}
.dsub-run-list{display:flex;flex-direction:column;gap:14px}
.dsub-run-item{border:1px solid var(--dsw-alias-border-l2,rgba(128,128,128,.2));border-radius:12px;padding:14px 16px;display:flex;flex-direction:column;gap:10px;background:var(--dsw-alias-surface-primary,rgba(128,128,128,.03))}
.dsub-run-item-active{border-color:var(--dsw-alias-border-l2,rgba(128,128,128,.3))}
.dsub-run-top{display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap}
.dsub-run-task{font-weight:500;font-size:13.5px;color:var(--dsw-alias-label-primary,inherit);word-break:break-word}
.dsub-run-meta{font-size:11.5px;color:var(--dsw-alias-label-secondary,rgba(128,128,128,.85));display:flex;flex-wrap:wrap;gap:8px;align-items:center}
.dsub-summary{font-size:12px;color:var(--dsw-alias-label-secondary,rgba(128,128,128,.9))}
.dsub-mono{font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-size:11.5px}
.dsub-btn-sm{padding:4px 10px;font-size:11.5px;border-radius:7px}
.dsub-steps-card{border:1px solid var(--dsw-alias-border-l2,rgba(128,128,128,.22));border-radius:14px;background:var(--dsw-alias-surface-base,rgba(0,0,0,.14));padding:15px 18px}
.dsub-steps-list{display:flex;flex-direction:column;gap:12px;margin:0;padding:0;list-style:none}
.dsub-step-item{display:flex;align-items:flex-start;gap:11px;font-size:13.5px;line-height:1.45;word-break:break-word}
.dsub-step-completed{color:var(--dsw-alias-label-secondary,rgba(156,163,175,.86))}
.dsub-step-in-progress{color:var(--dsw-alias-label-primary,inherit);font-weight:500}
.dsub-step-pending{color:var(--dsw-alias-label-secondary,rgba(156,163,175,.65));opacity:.78}
.dsub-step-failed{color:#e05252}
.dsub-step-cancelled{color:var(--dsw-alias-label-secondary,rgba(156,163,175,.72))}
.dsub-step-icon{flex:0 0 18px;width:18px;height:18px;margin-top:1px;display:inline-flex;align-items:center;justify-content:center}
.dsub-step-icon-completed{color:var(--dsw-alias-label-secondary,rgba(148,153,164,.82));opacity:.88}
.dsub-step-icon-in-progress{color:var(--dsw-alias-label-primary,inherit)}
.dsub-step-icon-pending{color:var(--dsw-alias-label-secondary,rgba(148,153,164,.6))}
.dsub-step-icon-failed{color:#e05252}
.dsub-step-icon-cancelled{color:var(--dsw-alias-label-secondary,rgba(148,153,164,.7))}
.dsub-step-spinner{animation:dsub-spin 1.05s linear infinite;transform-origin:center}
.dsub-step-text{flex:1 1 auto;min-width:0}
.dsub-live-status{display:flex;align-items:center;justify-content:space-between;gap:12px;padding:4px 4px 0;flex-wrap:wrap}
.dsub-live-status-main{display:flex;align-items:center;gap:11px;min-width:0}
.dsub-live-status-text{font-size:13.5px;line-height:1.4;color:var(--dsw-alias-label-secondary,rgba(156,163,175,.88));font-variant-numeric:tabular-nums}
.dsub-four-dots{flex:0 0 18px;width:18px;height:18px;color:#e07855;display:inline-flex;align-items:center;justify-content:center}
.dsub-four-dots-orbit{transform-origin:10px 10px;animation:dsub-dots-spin 2.6s linear infinite}
.dsub-four-dots-d1{animation:dsub-dot-fade 1.3s ease-in-out infinite 0s}
.dsub-four-dots-d2{animation:dsub-dot-fade 1.3s ease-in-out infinite .32s}
.dsub-four-dots-d3{animation:dsub-dot-fade 1.3s ease-in-out infinite .64s}
.dsub-four-dots-d4{animation:dsub-dot-fade 1.3s ease-in-out infinite .96s}
.dsub-cmd-line{padding:5px 9px;border-radius:7px;background:var(--dsw-alias-surface-secondary,rgba(128,128,128,.07));border:1px solid var(--dsw-alias-border-l2,rgba(128,128,128,.16));font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-size:11.5px;word-break:break-all;color:var(--dsw-alias-label-secondary,inherit)}
.dsub-latest-msg{font-size:12px;color:var(--dsw-alias-label-secondary,rgba(128,128,128,.92));word-break:break-word;white-space:pre-wrap}
.dsub-timeline{display:flex;flex-direction:column;gap:4px;margin:0;padding:6px 8px;list-style:none;border-radius:7px;background:var(--dsw-alias-surface-secondary,rgba(128,128,128,.05));border:1px solid var(--dsw-alias-border-l2,rgba(128,128,128,.16))}
.dsub-timeline-item{display:flex;align-items:baseline;gap:6px;font-size:11.5px;line-height:1.45;word-break:break-word}
.dsub-timeline-time{flex:0 0 auto;font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-size:10.5px;color:var(--dsw-alias-label-secondary,rgba(128,128,128,.8))}
.dsub-timeline-kind{flex:0 0 auto;padding:0 5px;border-radius:4px;font-size:10.5px;background:rgba(128,128,128,.14);color:var(--dsw-alias-label-secondary,inherit)}
.dsub-timeline-kind-error{background:rgba(239,68,68,.14);color:#b91c1c}
.dsub-timeline-kind-command{background:rgba(59,130,246,.14);color:#1d4ed8}
.dsub-timeline-kind-file{background:rgba(16,185,129,.14);color:#0f766e}
.dsub-timeline-details summary{cursor:pointer;font-size:11.5px;color:var(--dsw-alias-label-secondary,rgba(128,128,128,.85));user-select:none}
.dsub-timeline-details[open] summary{margin-bottom:8px}
.dsub-details-body{display:flex;flex-direction:column;gap:8px}
.dsub-dot-pulse{animation:dsub-pulse 1.5s ease-in-out infinite}
.dsub-chat-progress{display:flex;flex-direction:column;gap:8px;margin:6px 0 8px;max-width:680px}
.dsub-chat-dock{display:flex;flex-direction:column;gap:10px;margin:0 0 10px;width:100%;box-sizing:border-box}
.dsub-chat-dock-item{display:flex;flex-direction:column;gap:8px}
.dsub-chat-result-toggle{appearance:none;border:none;background:transparent;padding:0;margin:0;cursor:pointer;font-size:12px;color:var(--dsw-alias-label-secondary,rgba(156,163,175,.85));transition:color .15s ease}
.dsub-chat-result-toggle:hover{color:var(--dsw-alias-label-primary,inherit)}
.dsub-chat-output-wrap{display:flex;flex-direction:column;gap:8px;margin-top:2px}
.dsub-sidebar-icon-wrap{position:relative;display:inline-flex;align-items:center;justify-content:center;line-height:0}
.dsub-sidebar-badge{position:absolute;top:-5px;right:-6px;min-width:14px;height:14px;padding:0 3px;box-sizing:border-box;border-radius:999px;background:#e07855;color:#fff;font-size:9.5px;font-weight:700;line-height:14px;text-align:center;box-shadow:0 0 0 1.5px var(--dsw-alias-surface-primary,#fff);animation:dsub-pulse 1.6s ease-in-out infinite}
@keyframes dsub-spin{from{transform:rotate(0deg)}to{transform:rotate(360deg)}}
@keyframes dsub-dots-spin{from{transform:rotate(0deg)}to{transform:rotate(360deg)}}
@keyframes dsub-dot-fade{0%,100%{opacity:1}50%{opacity:.42}}
@keyframes dsub-pulse{0%,100%{opacity:1}50%{opacity:.45}}
@media (prefers-reduced-motion:reduce){.dsub-step-spinner,.dsub-four-dots-orbit,.dsub-four-dots-d1,.dsub-four-dots-d2,.dsub-four-dots-d3,.dsub-four-dots-d4,.dsub-dot-pulse,.dsub-sidebar-badge{animation:none}}
`

    function ensureStyles() {
      if (typeof document === 'undefined') return
      if (document.querySelector(`style[data-plugin-css=${JSON.stringify(STYLE_ID)}]`)) return
      const tag = document.createElement('style')
      tag.dataset.plugin = PLUGIN_ID
      tag.dataset.pluginCss = STYLE_ID
      tag.textContent = PANEL_CSS
      document.head.appendChild(tag)
    }

    async function apiRequest(path, options) {
      const res = await fetch(`${API_BASE}${path}`, {
        method: (options && options.method) || 'GET',
        headers: options && options.body ? { 'content-type': 'application/json' } : undefined,
        body: options && options.body ? JSON.stringify(options.body) : undefined,
        signal: options?.signal,
      })
      let data = {}
      try {
        data = await res.json()
      } catch (err) {
        if (options?.signal?.aborted) throw err
        data = {}
      }
      if (!res.ok || !data.ok) {
        throw new Error((data && data.error) || `HTTP ${res.status}`)
      }
      return data
    }

    const LIVE_STAGE_TEXT = {
      starting: '正在启动 后端',
      thinking: '正在思考 分析',
      running_command: '正在运行 命令',
      editing: '正在编辑 文件',
      responding: '正在生成 回复',
      tool_call: '正在运行 工具',
      finishing: '正在整理 结果',
    }

    function getRunBackendLabel(item) {
      const provider = item && item.route && typeof item.route.provider === 'string'
        ? item.route.provider.trim().toLowerCase()
        : ''
      if (provider === 'agy') return 'AGY'
      if (provider === 'openai' || !provider) return 'Codex'
      return item.route.provider
    }

    function formatFailoverTrail(item) {
      const failover = item && item.failover
      if (!failover || !Array.isArray(failover.failedAttempts) || failover.failedAttempts.length === 0) return null
      const trail = Array.isArray(failover.attemptedProviders) && failover.attemptedProviders.length > 0
        ? failover.attemptedProviders.join(' → ')
        : failover.failedAttempts.map((a) => a.provider).join(' → ')
      return `故障转移：${trail}`
    }

    const ACTIVITY_KIND_LABELS = {
      lifecycle: '状态',
      command: '命令',
      file: '文件',
      message: '回复',
      tool: '工具',
      error: '异常',
    }

    const MAX_DERIVED_STEPS = 8

    function formatClockTime(iso) {
      if (!iso || typeof iso !== 'string') return ''
      const d = new Date(iso)
      if (Number.isNaN(d.getTime())) return ''
      const hh = String(d.getHours()).padStart(2, '0')
      const mm = String(d.getMinutes()).padStart(2, '0')
      const ss = String(d.getSeconds()).padStart(2, '0')
      return `${hh}:${mm}:${ss}`
    }

    function formatChineseDuration(sec) {
      if (typeof sec !== 'number' || !Number.isFinite(sec) || sec < 0) return '0秒'
      const total = Math.floor(sec)
      if (total < 60) return `${total}秒`
      const hours = Math.floor(total / 3600)
      const mins = Math.floor((total % 3600) / 60)
      const rem = total % 60
      if (hours > 0) return `${hours}小时 ${mins}分钟 ${rem}秒`
      return `${mins}分钟 ${rem}秒`
    }

    function formatLiveStatusText(item, elapsedSec) {
      const hasDuration = typeof elapsedSec === 'number' && Number.isFinite(elapsedSec)
      const duration = formatChineseDuration(hasDuration ? elapsedSec : 0)
      if (!item) return `正在运行 任务 ${duration}`
      if (item.status === 'running') {
        const prefix = item.stage === 'starting'
          ? `正在启动 ${getRunBackendLabel(item)}`
          : (LIVE_STAGE_TEXT[item.stage] || '正在运行 任务')
        return `${prefix} ${duration}`
      }
      const suffix = hasDuration ? ` · ${duration}` : ''
      if (item.status === 'completed') return `已完成${suffix}`
      if (item.status === 'cancelled') return `已中止${suffix}`
      return `执行失败${suffix}`
    }

    function formatActivityStepText(entry) {
      if (!entry || typeof entry.summary !== 'string') return ''
      const text = entry.summary.trim()
      if (!text) return ''
      if (entry.kind === 'command') {
        return /^(执行命令|运行命令|运行)[:：]/.test(text) ? text : `运行命令：${text}`
      }
      if (entry.kind === 'file') {
        return /^(修改文件|编辑文件)[:：]/.test(text) ? text : `修改文件：${text}`
      }
      if (entry.kind === 'tool') {
        return /^(调用工具|运行工具)[:：]/.test(text) ? text : `调用工具：${text}`
      }
      return text
    }

    function normalizeStepDedupeKey(text) {
      return String(text || '')
        .replace(/^(执行命令|运行命令|修改文件|编辑文件|调用工具|运行工具)[:：]\s*/, '')
        .replace(/（退出码\s*-?\d+）$/, '')
        .trim()
    }

    function deriveRunSteps(item) {
      if (!item) return []
      const isRunning = item.status === 'running'
      const terminalFallback = item.status === 'completed'
        ? 'completed'
        : item.status === 'cancelled'
          ? 'cancelled'
          : 'failed'

      if (Array.isArray(item.steps) && item.steps.length > 0) {
        return item.steps
          .filter((step) => step && typeof step.text === 'string' && step.text.trim())
          .map((step) => {
            const rawStatus = step.status || 'pending'
            const status = !isRunning && rawStatus === 'in_progress' ? terminalFallback : rawStatus
            return { text: step.text.trim(), status }
          })
      }

      const activities = Array.isArray(item.recentActivities) ? item.recentActivities : []
      const entries = []
      for (const entry of activities) {
        const text = formatActivityStepText(entry)
        if (!text) continue
        const dedupeKey = normalizeStepDedupeKey(text)
        const prev = entries[entries.length - 1]
        if (prev && prev.dedupeKey === dedupeKey && prev.kind === entry.kind) {
          entries[entries.length - 1] = { text, kind: entry.kind, dedupeKey }
        } else {
          entries.push({ text, kind: entry.kind, dedupeKey })
        }
      }

      if (!isRunning && entries.length > 1) {
        const tail = entries[entries.length - 1]
        if (tail && /^(?:Codex|AGY)\s+执行(?:完成|已取消|失败)$/.test(tail.text)) {
          entries.pop()
        }
      }

      if (isRunning && typeof item.phaseText === 'string' && item.phaseText.trim()) {
        const phase = item.phaseText.trim()
        const isGenericCommandDone = /^命令完成（累计\s*\d+\s*条）$/.test(phase)
        const phaseKey = normalizeStepDedupeKey(phase)
        const prev = entries[entries.length - 1]
        if (!isGenericCommandDone && (!prev || prev.dedupeKey !== phaseKey)) {
          entries.push({ text: phase, kind: 'lifecycle', dedupeKey: phaseKey })
        }
      }

      if (entries.length === 0) {
        const fallbackText = (typeof item.phaseText === 'string' && item.phaseText.trim())
          || (isRunning ? `已启动 ${getRunBackendLabel(item)}，等待首条响应…` : '任务已结束')
        return [{ text: fallbackText, status: isRunning ? 'in_progress' : terminalFallback }]
      }

      const bounded = entries.slice(-MAX_DERIVED_STEPS)
      return bounded.map((entry, idx) => {
        const isLast = idx === bounded.length - 1
        if (isRunning) {
          if (isLast) return { text: entry.text, status: 'in_progress' }
          return { text: entry.text, status: entry.kind === 'error' ? 'failed' : 'completed' }
        }
        if (isLast) {
          return { text: entry.text, status: terminalFallback }
        }
        return { text: entry.text, status: entry.kind === 'error' ? 'failed' : 'completed' }
      })
    }

    function computeLiveElapsedSec(item, nowMs) {
      if (!item) return 0
      if (item.status !== 'running') {
        return typeof item.elapsedSec === 'number' && Number.isFinite(item.elapsedSec) ? item.elapsedSec : null
      }
      const started = Date.parse(item.startedAt || '')
      if (Number.isFinite(started)) {
        return Math.max(0, (nowMs - started) / 1000)
      }
      return typeof item.elapsedSec === 'number' && Number.isFinite(item.elapsedSec) ? item.elapsedSec : 0
    }

    function formatRelativeAgo(iso, nowMs) {
      if (!iso) return ''
      const ts = Date.parse(iso)
      if (!Number.isFinite(ts)) return ''
      const diffSec = Math.max(0, Math.round((nowMs - ts) / 1000))
      if (diffSec <= 1) return '刚刚'
      if (diffSec < 60) return `${diffSec}s 前`
      return `${Math.floor(diffSec / 60)}m 前`
    }

    function formatCompactCount(n) {
      if (typeof n !== 'number' || !Number.isFinite(n)) return null
      if (n >= 1000000) return `${(n / 1000000).toFixed(1)}M`
      if (n >= 1000) return `${(n / 1000).toFixed(1)}k`
      return String(n)
    }

    function formatUsageSummary(usage) {
      if (!usage || typeof usage !== 'object') return null
      const parts = []
      const input = formatCompactCount(usage.input_tokens)
      const output = formatCompactCount(usage.output_tokens)
      if (input) parts.push(`入 ${input}`)
      if (output) parts.push(`出 ${output}`)
      return parts.length > 0 ? `Tokens: ${parts.join(' / ')}` : null
    }

    function createRunsStore() {
      let state = {
        runs: [],
        connection: 'idle',
        lastError: null,
        lastSyncAt: 0,
      }
      const listeners = new Set()
      let eventSource = null
      let reconnectTimer = null
      let pollTimer = null
      let reconnectAttempt = 0
      let epoch = 0
      let pollController = null
      let active = false

      const emit = () => {
        for (const fn of [...listeners]) {
          try {
            fn(state)
          } catch {
            // 隔离单个视图订阅者异常
          }
        }
      }

      const updateState = (patch) => {
        state = { ...state, ...patch }
        emit()
      }

      const closeSse = () => {
        if (eventSource) {
          try {
            eventSource.close()
          } catch {
            // 忽略关闭异常
          }
          eventSource = null
        }
      }

      const pollOnce = async () => {
        if (!active || state.connection === 'live' || pollController) return
        const requestEpoch = epoch
        const controller = new AbortController()
        pollController = controller
        try {
          const data = await apiRequest('/status', { signal: controller.signal })
          if (requestEpoch !== epoch) return
          updateState({
            runs: Array.isArray(data.runs) ? data.runs : [],
            lastError: null,
            lastSyncAt: Date.now(),
            connection: 'polling',
          })
        } catch (err) {
          if (requestEpoch !== epoch || err?.name === 'AbortError') return
          updateState({
            lastError: err instanceof Error ? err.message : String(err),
          })
        } finally {
          if (pollController === controller) pollController = null
        }
      }

      const startFallbackPolling = () => {
        if (!active || state.connection === 'live' || pollTimer !== null) return
        pollTimer = setInterval(() => {
          void pollOnce()
        }, 3000)
        void pollOnce()
      }

      const stopFallbackPolling = () => {
        epoch += 1
        const controller = pollController
        pollController = null
        controller?.abort()
        if (pollTimer !== null) {
          clearInterval(pollTimer)
          pollTimer = null
        }
      }

      const scheduleReconnect = () => {
        if (!active || reconnectTimer) return
        const delayMs = Math.min(15000, 2000 * Math.pow(2, reconnectAttempt))
        reconnectAttempt = Math.min(reconnectAttempt + 1, 4)
        reconnectTimer = setTimeout(() => {
          reconnectTimer = null
          if (active) connectSse()
        }, delayMs)
      }

      const connectSse = () => {
        if (!active) return
        if (typeof EventSource !== 'function') {
          updateState({ connection: 'polling' })
          startFallbackPolling()
          return
        }
        closeSse()
        try {
          const es = new EventSource(`${API_BASE}/events`)
          eventSource = es
          es.addEventListener('runs', (evt) => {
            if (!active || eventSource !== es) return
            try {
              const payload = JSON.parse(evt.data || '{}')
              const runs = Array.isArray(payload.runs) ? payload.runs : []
              reconnectAttempt = 0
              if (state.connection !== 'live') stopFallbackPolling()
              updateState({
                runs,
                connection: 'live',
                lastError: null,
                lastSyncAt: Date.now(),
              })
            } catch {
              // 忽略畸形帧，保持连接
            }
          })
          es.addEventListener('error', () => {
            if (!active || eventSource !== es) return
            closeSse()
            updateState({ connection: 'polling' })
            startFallbackPolling()
            scheduleReconnect()
          })
        } catch {
          updateState({ connection: 'polling' })
          startFallbackPolling()
          scheduleReconnect()
        }
      }

      const start = () => {
        if (active) return
        active = true
        reconnectAttempt = 0
        connectSse()
      }

      const stop = () => {
        active = false
        stopFallbackPolling()
        closeSse()
        if (reconnectTimer) {
          clearTimeout(reconnectTimer)
          reconnectTimer = null
        }
        if (state.connection !== 'idle') {
          state = { ...state, connection: 'idle' }
        }
      }

      return {
        getSnapshot: () => state,
        subscribe(fn) {
          listeners.add(fn)
          if (listeners.size === 1) {
            start()
          }
          return () => {
            if (listeners.delete(fn) && listeners.size === 0) {
              stop()
            }
          }
        },
        setRuns(runs) {
          if (!Array.isArray(runs)) return
          updateState({
            runs,
            lastError: null,
            lastSyncAt: Date.now(),
          })
        },
        refresh: pollOnce,
        reset() {
          listeners.clear()
          stop()
          state = { runs: [], connection: 'idle', lastError: null, lastSyncAt: 0 }
        },
      }
    }

    const runsStore = createRunsStore()

    function createInlineVisibilityStore() {
      const counts = new Map()
      const listeners = new Set()
      const emit = () => {
        for (const fn of [...listeners]) {
          try {
            fn()
          } catch {
            // 隔离单个视图订阅者异常
          }
        }
      }
      return {
        setVisible(runId, visible) {
          if (!runId) return
          const prev = counts.get(runId) || 0
          const next = visible ? prev + 1 : Math.max(0, prev - 1)
          if (next === prev) return
          if (next === 0) counts.delete(runId)
          else counts.set(runId, next)
          emit()
        },
        isVisible(runId) {
          return (counts.get(runId) || 0) > 0
        },
        subscribe(fn) {
          listeners.add(fn)
          return () => listeners.delete(fn)
        },
        reset() {
          counts.clear()
          listeners.clear()
        },
      }
    }

    const inlineVisibilityStore = createInlineVisibilityStore()

    function useRunsSnapshot() {
      const [snapshot, setSnapshot] = useState(() => runsStore.getSnapshot())
      useEffect(() => {
        setSnapshot(runsStore.getSnapshot())
        return runsStore.subscribe((next) => setSnapshot(next))
      }, [])
      return snapshot
    }

    function useLiveNowMs(active) {
      const [nowMs, setNowMs] = useState(() => Date.now())
      useEffect(() => {
        if (!active) return undefined
        setNowMs(Date.now())
        const iv = setInterval(() => {
          setNowMs(Date.now())
        }, 1000)
        return () => clearInterval(iv)
      }, [active])
      return nowMs
    }

    const CONVERSATION_TOOL_KEYS = [
      'codex_subcontract',
      'codex_subcontract_resume',
      'codex_subcontract_review',
      'subagent_codex_subcon',
    ]

    function parseToolBlockArgs(block) {
      if (!block || typeof block !== 'object') return {}
      const raw = 'kind' in block
        ? (block.call && typeof block.call.argsRaw === 'string' ? block.call.argsRaw : '')
        : (typeof block.argsRaw === 'string' ? block.argsRaw : '')
      if (!raw) return {}
      try {
        const parsed = JSON.parse(raw)
        if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) return parsed
      } catch {
        const out = {}
        for (const field of ['description', 'task', 'feedback', 'focus', 'prompt']) {
          const match = raw.match(new RegExp(`"${field}"\\s*:\\s*"((?:\\\\.|[^"\\\\])*)"`))
          if (match && match[1]) {
            try {
              out[field] = JSON.parse(`"${match[1]}"`)
            } catch {
              out[field] = match[1]
            }
          }
        }
        return out
      }
      return {}
    }

    function extractToolTaskSummary(toolName, argsObj) {
      if (!argsObj || typeof argsObj !== 'object') return ''
      for (const key of ['description', 'task', 'feedback', 'focus', 'prompt']) {
        const val = argsObj[key]
        if (typeof val === 'string' && val.trim()) {
          const line = val.trim().split(/\r?\n/)[0].trim()
          return line.length > 120 ? `${line.slice(0, 119)}…` : line
        }
      }
      if (toolName === 'codex_subcontract_review') return '代码审查'
      return ''
    }

    function extractBlockResultText(block) {
      if (!block || typeof block !== 'object' || !('kind' in block)) return null
      const parts = []
      if (Array.isArray(block.content)) {
        for (const item of block.content) {
          if (!item) continue
          parts.push(item.type === 'text' && typeof item.text === 'string' ? item.text : JSON.stringify(item, null, 2))
        }
      }
      if (parts.length === 0 && block.error) {
        parts.push(`${block.error.name || 'Error'}: ${block.error.code || ''}`.trim())
      }
      return parts.join('\n').trim() || null
    }

    function expectedChannelAndOperation(toolName) {
      if (toolName === 'subagent_codex_subcon') {
        return { channel: 'subagent', operation: 'subcontract' }
      }
      if (toolName === 'codex_subcontract_resume') {
        return { channel: 'tool', operation: 'resume' }
      }
      if (toolName === 'codex_subcontract_review') {
        return { channel: 'tool', operation: 'review' }
      }
      return { channel: 'tool', operation: 'subcontract' }
    }

    function matchRunForToolCall(runs, params) {
      if (!Array.isArray(runs) || runs.length === 0) return null
      const callId = params && typeof params.callId === 'string' ? params.callId : ''
      const toolName = params && typeof params.toolName === 'string' ? params.toolName : ''
      const sessionId = params && typeof params.sessionId === 'string' ? params.sessionId : ''
      const phase = params && params.phase ? params.phase : 'start'
      const argsObj = (params && params.argsObj) || {}

      // 1) 精确 callId 命中（并发多调用 1 对 1 隔离）
      if (callId) {
        const byCallId = runs.find((run) => run && run.callId === callId)
        if (byCallId) return byCallId
      }

      const { channel, operation } = expectedChannelAndOperation(toolName)
      const candidates = runs.filter((run) => {
        if (!run || run.channel !== channel || run.operation !== operation) return false
        if (callId && run.callId && run.callId !== callId) return false
        if (sessionId && run.dshSessionId && run.dshSessionId !== sessionId) return false
        return true
      })
      if (candidates.length === 0) return null

      const taskCandidates = [argsObj.description, argsObj.task, argsObj.feedback, argsObj.prompt, argsObj.focus]
        .filter((v) => typeof v === 'string' && v.trim())
        .map((v) => v.trim())

      const matchesTask = (run) => {
        if (taskCandidates.length === 0 || typeof run.taskPreview !== 'string') return false
        const preview = run.taskPreview.trim()
        return taskCandidates.some((cand) => {
          const head = cand.slice(0, 60)
          return preview === cand || preview.startsWith(head) || cand.startsWith(preview.slice(0, 60))
        })
      }

      // 优先命中运行中且任务文本相符的记录
      const runningByTask = candidates.find((run) => run.status === 'running' && matchesTask(run))
      if (runningByTask) return runningByTask

      if (phase === 'start' || channel === 'subagent') {
        const anyRunning = candidates.find((run) => run.status === 'running')
        if (anyRunning && (phase === 'start' || taskCandidates.length === 0)) return anyRunning
      }

      const finishedByTask = candidates.find((run) => matchesTask(run))
      if (finishedByTask) return finishedByTask

      return null
    }

    function statusBadge(status) {
      if (status === 'completed') {
        return h('span', { className: 'dsub-badge dsub-badge-ok' }, h('span', { className: 'dsub-dot' }), '已完成')
      }
      if (status === 'running') {
        return h('span', { className: 'dsub-badge dsub-badge-run' }, h('span', { className: 'dsub-dot dsub-dot-pulse' }), '执行中')
      }
      if (status === 'cancelled') {
        return h('span', { className: 'dsub-badge' }, '已中止')
      }
      return h('span', { className: 'dsub-badge dsub-badge-err' }, h('span', { className: 'dsub-dot' }), '失败')
    }

    function renderStepIcon(status) {
      if (status === 'completed') {
        return h(
          'span',
          { className: 'dsub-step-icon dsub-step-icon-completed', 'aria-hidden': 'true' },
          h(
            'svg',
            { width: 17, height: 17, viewBox: '0 0 18 18', fill: 'currentColor' },
            h('path', {
              fillRule: 'evenodd',
              clipRule: 'evenodd',
              d: 'M9 1.75a7.25 7.25 0 1 0 0 14.5 7.25 7.25 0 0 0 0-14.5ZM12.75 6.25 8.05 11.45 5.25 8.85 6.15 7.90 7.98 9.60 11.78 5.40Z',
            }),
          ),
        )
      }
      if (status === 'in_progress') {
        return h(
          'span',
          { className: 'dsub-step-icon dsub-step-icon-in-progress', 'aria-hidden': 'true' },
          h(
            'svg',
            { className: 'dsub-step-spinner', width: 17, height: 17, viewBox: '0 0 18 18', fill: 'none' },
            h('circle', {
              cx: 9,
              cy: 9,
              r: 6.75,
              stroke: 'currentColor',
              strokeOpacity: 0.24,
              strokeWidth: 1.75,
            }),
            h('circle', {
              cx: 9,
              cy: 9,
              r: 6.75,
              stroke: 'currentColor',
              strokeWidth: 1.75,
              strokeLinecap: 'round',
              strokeDasharray: '11.5 31',
            }),
          ),
        )
      }
      if (status === 'failed') {
        return h(
          'span',
          { className: 'dsub-step-icon dsub-step-icon-failed', 'aria-hidden': 'true' },
          h(
            'svg',
            { width: 17, height: 17, viewBox: '0 0 18 18', fill: 'none' },
            h('circle', { cx: 9, cy: 9, r: 6.75, fill: 'currentColor', fillOpacity: 0.16, stroke: 'currentColor', strokeWidth: 1.4 }),
            h('path', { d: 'M6.6 6.6 11.4 11.4M11.4 6.6 6.6 11.4', stroke: 'currentColor', strokeWidth: 1.6, strokeLinecap: 'round' }),
          ),
        )
      }
      if (status === 'cancelled') {
        return h(
          'span',
          { className: 'dsub-step-icon dsub-step-icon-cancelled', 'aria-hidden': 'true' },
          h(
            'svg',
            { width: 17, height: 17, viewBox: '0 0 18 18', fill: 'none' },
            h('circle', { cx: 9, cy: 9, r: 6.75, stroke: 'currentColor', strokeOpacity: 0.48, strokeWidth: 1.5 }),
            h('path', { d: 'M6.2 9h5.6', stroke: 'currentColor', strokeWidth: 1.6, strokeLinecap: 'round' }),
          ),
        )
      }
      return h(
        'span',
        { className: 'dsub-step-icon dsub-step-icon-pending', 'aria-hidden': 'true' },
        h(
          'svg',
          { width: 17, height: 17, viewBox: '0 0 18 18', fill: 'none' },
          h('circle', { cx: 9, cy: 9, r: 6.75, stroke: 'currentColor', strokeOpacity: 0.36, strokeWidth: 1.5 }),
        ),
      )
    }

    function renderFourDotsIndicator() {
      return h(
        'span',
        { className: 'dsub-four-dots', 'data-testid': 'dsh-subcon-four-dots', 'aria-hidden': 'true' },
        h(
          'svg',
          { width: 18, height: 18, viewBox: '0 0 20 20', fill: 'currentColor' },
          h(
            'g',
            { className: 'dsub-four-dots-orbit' },
            h('circle', { className: 'dsub-four-dots-d1', cx: 7.3, cy: 5.4, r: 2.05 }),
            h('circle', { className: 'dsub-four-dots-d2', cx: 14.6, cy: 7.3, r: 2.05 }),
            h('circle', { className: 'dsub-four-dots-d3', cx: 12.7, cy: 14.6, r: 2.05 }),
            h('circle', { className: 'dsub-four-dots-d4', cx: 5.4, cy: 12.7, r: 2.05 }),
          ),
        ),
      )
    }

    function renderStepsChecklist(steps) {
      if (!Array.isArray(steps) || steps.length === 0) return null
      return h(
        'div',
        { className: 'dsub-steps-card', 'data-testid': 'dsh-subcon-steps-card' },
        h(
          'ul',
          { className: 'dsub-steps-list' },
          ...steps.map((step, idx) =>
            h(
              'li',
              {
                key: `${idx}-${step.text}`,
                className: `dsub-step-item dsub-step-${step.status.replace('_', '-')}`,
                'data-step-status': step.status,
              },
              renderStepIcon(step.status),
              h('span', { className: 'dsub-step-text' }, step.text),
            ),
          ),
        ),
      )
    }

    function renderActivityTimeline(activities) {
      if (!Array.isArray(activities) || activities.length === 0) return null
      return h(
        'ul',
        { className: 'dsub-timeline' },
        ...activities.map((entry, idx) =>
          h(
            'li',
            { key: `${entry.at || ''}-${idx}`, className: 'dsub-timeline-item' },
            entry.at ? h('span', { className: 'dsub-timeline-time' }, formatClockTime(entry.at)) : null,
            h(
              'span',
              {
                className: `dsub-timeline-kind ${
                  entry.kind === 'error'
                    ? 'dsub-timeline-kind-error'
                    : entry.kind === 'command'
                      ? 'dsub-timeline-kind-command'
                      : entry.kind === 'file'
                        ? 'dsub-timeline-kind-file'
                        : ''
                }`,
              },
              ACTIVITY_KIND_LABELS[entry.kind] || entry.kind || '动态',
            ),
            h('span', null, entry.summary || ''),
          ),
        ),
      )
    }

    const CUSTOM_MODEL_SENTINEL = '__dsub_custom_model__'
    const MODEL_SOURCE_LABELS = {
      cli: 'CLI',
      cli_bundled: '内置目录',
      catalog_file: '目录文件',
      http_api: 'API',
      config: '静态配置',
    }

    function formatModelOptionLabel(entry) {
      if (!entry || typeof entry.id !== 'string') return ''
      const base = entry.label && entry.label !== entry.id
        ? `${entry.label} (${entry.id})`
        : entry.id
      if (typeof entry.contextWindow === 'number' && Number.isFinite(entry.contextWindow) && entry.contextWindow >= 1000) {
        return `${base} · ${Math.round(entry.contextWindow / 1000)}k`
      }
      return base
    }

    function buildModelSettingsPatch(draft) {
      if (!draft) return { model: null, agyModel: null }
      const primaryProvider = String(draft.primaryProvider || 'openai').trim() || 'openai'
      if (primaryProvider === 'agy') {
        const agyVal = String(draft.agyModel || '').trim() || null
        return { model: null, agyModel: agyVal }
      }
      return {
        model: String(draft.model || '').trim() || null,
        agyModel: String(draft.agyModel || '').trim() || null,
      }
    }

    function createModelCatalogController(options) {
      const requestFn = (options && options.request) || apiRequest
      const onChange = (options && options.onChange) || (() => {})
      let state = { byProvider: {}, loadingByProvider: {} }
      let generation = 0
      let disposed = false
      const epochs = Object.create(null)
      const controllers = Object.create(null)

      function emit(nextState) {
        state = nextState
        onChange(state)
      }

      function abortProvider(key) {
        const ctrl = controllers[key]
        if (ctrl) {
          delete controllers[key]
          try { ctrl.abort() } catch {}
        }
      }

      function invalidateAll(clearCatalog) {
        generation += 1
        for (const key of Object.keys(controllers)) {
          abortProvider(key)
        }
        for (const key of Object.keys(epochs)) {
          epochs[key] = (epochs[key] || 0) + 1
        }
        if (disposed) return
        emit({
          byProvider: clearCatalog ? {} : { ...state.byProvider },
          loadingByProvider: {},
        })
      }

      async function loadProvider(providerKey, refresh) {
        const key = String(providerKey || '').trim()
        if (!key || disposed) return
        abortProvider(key)
        const gen = generation
        const nextEpoch = (epochs[key] || 0) + 1
        epochs[key] = nextEpoch
        const controller = typeof AbortController === 'function' ? new AbortController() : null
        if (controller) controllers[key] = controller
        emit({
          byProvider: state.byProvider,
          loadingByProvider: { ...state.loadingByProvider, [key]: true },
        })
        try {
          const qs = `?provider=${encodeURIComponent(key)}${refresh ? '&refresh=1' : ''}`
          const data = await requestFn(`/models${qs}`, controller ? { signal: controller.signal } : undefined)
          if (disposed || gen !== generation || epochs[key] !== nextEpoch) return
          const entry = Array.isArray(data && data.providers)
            ? data.providers.find((item) => item && item.provider === key) || data.providers[0]
            : null
          if (entry) {
            emit({
              byProvider: { ...state.byProvider, [key]: entry },
              loadingByProvider: { ...state.loadingByProvider, [key]: false },
            })
            return
          }
          emit({
            byProvider: state.byProvider,
            loadingByProvider: { ...state.loadingByProvider, [key]: false },
          })
        } catch (err) {
          if (disposed || gen !== generation || epochs[key] !== nextEpoch || (controller && controller.signal.aborted)) {
            return
          }
          const message = err instanceof Error ? err.message : String(err)
          emit({
            byProvider: {
              ...state.byProvider,
              [key]: {
                ...(state.byProvider[key] || { provider: key, models: [] }),
                ok: false,
                error: message,
              },
            },
            loadingByProvider: { ...state.loadingByProvider, [key]: false },
          })
        } finally {
          if (controllers[key] === controller) {
            delete controllers[key]
          }
        }
      }

      function loadAll(refresh, primaryKey) {
        if (disposed) return
        const keys = []
        const primary = String(primaryKey || 'openai').trim() || 'openai'
        keys.push(primary)
        if (!keys.includes('agy')) keys.push('agy')
        for (const key of keys) {
          void loadProvider(key, Boolean(refresh))
        }
      }

      function dispose() {
        if (disposed) return
        disposed = true
        generation += 1
        for (const key of Object.keys(controllers)) {
          abortProvider(key)
        }
      }

      return {
        getState: () => state,
        loadProvider,
        loadAll,
        invalidateAll,
        dispose,
      }
    }

    function ModelSelectorField(props) {
      const models = props.catalogEntry && Array.isArray(props.catalogEntry.models)
        ? props.catalogEntry.models
        : []
      const hasModels = models.length > 0
      const currentValue = typeof props.value === 'string' ? props.value : ''
      const trimmedValue = currentValue.trim()
      const matchedModel = trimmedValue
        ? models.find((item) => item && item.id === trimmedValue)
        : null
      const showCustomInput = !hasModels || Boolean(props.customMode) || (Boolean(trimmedValue) && !matchedModel)
      const selectValue = !trimmedValue && !props.customMode
        ? ''
        : matchedModel && !props.customMode
          ? matchedModel.id
          : CUSTOM_MODEL_SENTINEL

      let statusText = ''
      if (props.loading) {
        statusText = '拉取中…'
      } else if (props.catalogEntry) {
        if (props.catalogEntry.ok && hasModels) {
          const src = MODEL_SOURCE_LABELS[props.catalogEntry.source] || props.catalogEntry.source
          statusText = `${models.length} 个 · ${src}`
        } else if (hasModels) {
          statusText = `${models.length} 个（回退）`
        } else if (props.catalogEntry.error) {
          statusText = '拉取失败'
        }
      }

      return h(
        'div',
        { className: 'dsub-field', 'data-testid': `dsub-model-field-${props.providerKey}` },
        h(
          'div',
          { className: 'dsub-label-row' },
          h('span', { className: 'dsub-label' }, props.label),
          h(
            'span',
            { className: 'dsub-model-meta' },
            statusText ? h('span', null, statusText) : null,
            h(
              'button',
              {
                className: 'dsub-btn dsub-btn-xs',
                type: 'button',
                disabled: Boolean(props.loading),
                'data-testid': `dsub-model-refresh-${props.providerKey}`,
                onClick: () => {
                  if (typeof props.onRefresh === 'function') {
                    props.onRefresh(props.providerKey, true)
                  }
                },
              },
              props.loading ? '拉取中…' : '刷新',
            ),
          ),
        ),
        h(
          'div',
          { className: 'dsub-model-stack' },
          hasModels
            ? h(
                'select',
                {
                  className: 'dsub-select',
                  value: selectValue,
                  'data-testid': `dsub-model-select-${props.providerKey}`,
                  onChange: (e) => {
                    const picked = e.target.value
                    if (picked === CUSTOM_MODEL_SENTINEL) {
                      if (typeof props.onToggleCustomMode === 'function') props.onToggleCustomMode(true)
                      return
                    }
                    if (typeof props.onToggleCustomMode === 'function') props.onToggleCustomMode(false)
                    if (typeof props.onChange === 'function') props.onChange(picked)
                  },
                },
                h('option', { value: '' }, props.defaultOptionLabel || '留空（沿用账号默认模型）'),
                ...models.map((item) =>
                  h('option', { key: item.id, value: item.id }, formatModelOptionLabel(item)),
                ),
                h('option', { value: CUSTOM_MODEL_SENTINEL }, '手动输入自定义模型 ID…'),
              )
            : null,
          showCustomInput
            ? h('input', {
                className: 'dsub-input',
                type: 'text',
                placeholder: props.placeholder,
                value: currentValue,
                'data-testid': `dsub-model-input-${props.providerKey}`,
                onChange: (e) => {
                  if (hasModels && !props.customMode && typeof props.onToggleCustomMode === 'function') {
                    props.onToggleCustomMode(true)
                  }
                  if (typeof props.onChange === 'function') props.onChange(e.target.value)
                },
              })
            : null,
          props.catalogEntry && !props.catalogEntry.ok && props.catalogEntry.error
            ? h('div', { className: 'dsub-model-error' }, props.catalogEntry.error)
            : null,
        ),
      )
    }

    function SubconPanel(props) {
      ensureStyles()
      const isSummary = props && props.view === 'summary'
      const runsSnapshot = useRunsSnapshot()
      const runs = runsSnapshot.runs

      const [loading, setLoading] = useState(true)
      const [statusError, setStatusError] = useState(null)
      const [health, setHealth] = useState(null)
      const [activeChannels, setActiveChannels] = useState({ hasTools: false, hasSubagentProvider: false })
      const [draft, setDraft] = useState(null)
      const [saving, setSaving] = useState(false)
      const [saveNotice, setSaveNotice] = useState(null)
      const [checkingHealth, setCheckingHealth] = useState(false)
      const [resettingFailover, setResettingFailover] = useState(false)
      const [cancellingIds, setCancellingIds] = useState({})
      const [modelCatalogState, setModelCatalogState] = useState({ byProvider: {}, loadingByProvider: {} })
      const modelCatalogByProvider = modelCatalogState.byProvider
      const modelsLoadingByProvider = modelCatalogState.loadingByProvider
      const [customModelInput, setCustomModelInput] = useState({ model: false, agyModel: false })
      const [nowMs, setNowMs] = useState(() => Date.now())

      const [previewTask, setPreviewTask] = useState('为订单模块补充取消订单接口，并补齐幂等性与非法状态单测')
      const [previewTaskType, setPreviewTaskType] = useState('engineering')
      const [previewProvider, setPreviewProvider] = useState('auto')
      const [previewStructured, setPreviewStructured] = useState(false)
      const [previewLoading, setPreviewLoading] = useState(false)
      const [previewError, setPreviewError] = useState(null)
      const [previewData, setPreviewData] = useState(null)

      const mountedRef = useRef(true)
      const initialModelsLoadedRef = useRef(false)
      const modelCatalogControllerRef = useRef(null)
      if (!modelCatalogControllerRef.current) {
        modelCatalogControllerRef.current = createModelCatalogController({
          request: apiRequest,
          onChange: (nextState) => {
            if (mountedRef.current) {
              setModelCatalogState(nextState)
            }
          },
        })
      }

      useEffect(() => {
        mountedRef.current = true
        return () => {
          mountedRef.current = false
          if (modelCatalogControllerRef.current) {
            modelCatalogControllerRef.current.dispose()
          }
        }
      }, [])

      const loadProviderModels = useCallback((providerKey, refresh) => {
        if (modelCatalogControllerRef.current) {
          void modelCatalogControllerRef.current.loadProvider(providerKey, Boolean(refresh))
        }
      }, [])

      const loadAllModels = useCallback((refresh, primaryKey) => {
        if (modelCatalogControllerRef.current) {
          modelCatalogControllerRef.current.loadAll(Boolean(refresh), primaryKey)
        }
      }, [])

      const reloadModelsAfterSettingsChange = useCallback((settings) => {
        const nextPrimary = (settings && settings.slots && settings.slots.primary) || 'openai'
        if (modelCatalogControllerRef.current) {
          modelCatalogControllerRef.current.invalidateAll(true)
          if (!isSummary) {
            modelCatalogControllerRef.current.loadAll(false, nextPrimary)
          }
        }
      }, [isSummary])

      const syncDraftFromSettings = useCallback((settings) => {
        if (!settings) return
        const primaryProvider = (settings.slots && settings.slots.primary) || 'openai'
        setDraft({
          primaryProvider,
          defaultSandbox: settings.defaultSandbox || 'danger-full-access',
          defaultReviewSandbox: settings.defaultReviewSandbox || 'read-only',
          isolationMode: settings.isolationMode !== false,
          defaultEphemeral: Boolean(settings.defaultEphemeral),
          defaultStructuredOutput: Boolean(settings.defaultStructuredOutput),
          includeCompletionGuidelines: settings.includeCompletionGuidelines !== false,
          neutralizeFraming: settings.neutralizeFraming !== false,
          defaultNetworkAccess: settings.defaultNetworkAccess !== false,
          defaultWebSearch: settings.defaultWebSearch || 'live',
          workMode: settings.workMode || 'load_balance',
          loadBalanceStrategy: settings.loadBalanceStrategy || 'least_busy',
          failoverEnabled: settings.failoverEnabled !== false,
          failoverCooldownSec: Number(settings.failoverCooldownSec ?? 120),
          hybridStrategy: settings.hybridStrategy || 'balanced',
          hasSecondarySlot: Boolean(settings.hasSecondarySlot),
          model: primaryProvider === 'agy' ? '' : (settings.model || ''),
          agyModel: settings.agyModel || (primaryProvider === 'agy' ? (settings.model || '') : ''),
          seniorEffort: settings.seniorEffort || 'high',
          juniorEffort: settings.juniorEffort || 'medium',
          firstEventTimeoutSec: Number(settings.firstEventTimeoutSec ?? 150),
          idleTimeoutSec: Number(settings.idleTimeoutSec ?? 900),
          reviewTimeoutSec: Number(settings.reviewTimeoutSec ?? 600),
          maxTotalTimeoutSec: Number(settings.maxTotalTimeoutSec ?? 0),
          settingsPath: settings.settingsPath || '',
        })
      }, [])

      const loadStatus = useCallback(async (keepDraft) => {
        const reqStartedAt = Date.now()
        try {
          const data = await apiRequest('/status')
          if (!mountedRef.current) return
          setHealth(data.health || null)
          setActiveChannels(data.activeChannels || { hasTools: false, hasSubagentProvider: false })
          const snap = runsStore.getSnapshot()
          if (Array.isArray(data.runs) && (snap.connection !== 'live' || snap.lastSyncAt < reqStartedAt)) {
            runsStore.setRuns(data.runs)
          }
          if (!keepDraft) {
            syncDraftFromSettings(data.settings)
          }
          if (!isSummary && !initialModelsLoadedRef.current) {
            initialModelsLoadedRef.current = true
            const primaryKey = data.settings && data.settings.slots && data.settings.slots.primary
              ? data.settings.slots.primary
              : 'openai'
            loadAllModels(false, primaryKey)
          }
          setStatusError(null)
        } catch (err) {
          if (!mountedRef.current) return
          setStatusError(err instanceof Error ? err.message : String(err))
        } finally {
          if (mountedRef.current) setLoading(false)
        }
      }, [isSummary, loadAllModels, syncDraftFromSettings])

      useEffect(() => {
        void loadStatus(false)
      }, [loadStatus])

      const runningRuns = useMemo(
        () => runs.filter((item) => item && item.status === 'running'),
        [runs],
      )
      const hasRunningTask = runningRuns.length > 0

      useEffect(() => {
        if (isSummary || !hasRunningTask) return undefined
        setNowMs(Date.now())
        const iv = setInterval(() => {
          setNowMs(Date.now())
        }, 1000)
        return () => clearInterval(iv)
      }, [hasRunningTask, isSummary])

      if (isSummary) {
        if (loading) {
          return h('span', { className: 'dsub-summary' }, '正在读取 Codex 外包插件状态…')
        }
        if (statusError) {
          return h('span', { className: 'dsub-summary' }, `Codex 外包插件（状态暂不可用：${statusError}）`)
        }
        const readyNames = []
        if (health && health.codexFound && health.codexVersion) readyNames.push('Codex')
        else if (health && health.codexFound) readyNames.push('Codex')
        if (health && health.agyFound) readyNames.push('AGY')
        const okText = health && health.ok
          ? `${readyNames.length > 0 ? readyNames.join(' + ') : 'Codex'} 就绪`
          : '外包后端未就绪'
        const workModeShort = draft
          ? ({ load_balance: '负载均衡', primary_only: '仅 Codex', secondary_only: '仅 AGY', hybrid: '双槽分层' }[draft.workMode] || draft.workMode)
          : ''
        const modeText = draft ? `${workModeShort} · ${draft.defaultSandbox}` : ''
        const runText = hasRunningTask
          ? ` · ${runningRuns.length} 个任务执行中${runningRuns[0] && runningRuns[0].phaseText ? `（${runningRuns[0].phaseText}）` : ''}`
          : ''
        return h('span', { className: 'dsub-summary' }, `${okText}${modeText ? ` · ${modeText}` : ''}${runText}`)
      }

      const handleCheckHealth = async () => {
        setCheckingHealth(true)
        try {
          const data = await apiRequest('/health', { method: 'POST', body: {} })
          if (mountedRef.current) {
            setHealth(data.health || null)
            setStatusError(null)
          }
        } catch (err) {
          if (mountedRef.current) setStatusError(err instanceof Error ? err.message : String(err))
        } finally {
          if (mountedRef.current) setCheckingHealth(false)
        }
      }

      const handleResetFailover = async () => {
        setResettingFailover(true)
        try {
          const data = await apiRequest('/failover/reset', { method: 'POST', body: {} })
          if (mountedRef.current) {
            setHealth(data.health || null)
            setStatusError(null)
          }
        } catch (err) {
          if (mountedRef.current) setStatusError(err instanceof Error ? err.message : String(err))
        } finally {
          if (mountedRef.current) setResettingFailover(false)
        }
      }

      const handleSave = async () => {
        if (!draft) return
        setSaving(true)
        setSaveNotice(null)
        try {
          const payload = {
            defaultSandbox: draft.defaultSandbox,
            defaultReviewSandbox: draft.defaultReviewSandbox,
            isolationMode: draft.isolationMode,
            defaultEphemeral: draft.defaultEphemeral,
            defaultStructuredOutput: draft.defaultStructuredOutput,
            includeCompletionGuidelines: draft.includeCompletionGuidelines,
            neutralizeFraming: draft.neutralizeFraming,
            defaultNetworkAccess: draft.defaultNetworkAccess,
            defaultWebSearch: draft.defaultWebSearch,
            workMode: draft.workMode,
            loadBalanceStrategy: draft.loadBalanceStrategy,
            failoverEnabled: draft.failoverEnabled,
            failoverCooldownSec: Number(draft.failoverCooldownSec),
            hybridStrategy: draft.hybridStrategy,
            ...buildModelSettingsPatch(draft),
            seniorEffort: draft.seniorEffort,
            juniorEffort: draft.juniorEffort,
            firstEventTimeoutSec: Number(draft.firstEventTimeoutSec),
            idleTimeoutSec: Number(draft.idleTimeoutSec),
            reviewTimeoutSec: Number(draft.reviewTimeoutSec),
            maxTotalTimeoutSec: Number(draft.maxTotalTimeoutSec),
          }
          const data = await apiRequest('/settings', {
            method: 'POST',
            body: { settings: payload },
          })
          if (mountedRef.current) {
            setHealth(data.health || null)
            syncDraftFromSettings(data.settings)
            setCustomModelInput({ model: false, agyModel: false })
            reloadModelsAfterSettingsChange(data.settings)
            setSaveNotice({ ok: true, text: '已保存并实时生效（无需重启 DeepSeek Harness）。' })
          }
        } catch (err) {
          if (mountedRef.current) {
            setSaveNotice({ ok: false, text: err instanceof Error ? err.message : String(err) })
          }
        } finally {
          if (mountedRef.current) setSaving(false)
        }
      }

      const handleReset = async () => {
        setSaving(true)
        setSaveNotice(null)
        try {
          const data = await apiRequest('/settings', {
            method: 'POST',
            body: { reset: true },
          })
          if (mountedRef.current) {
            setHealth(data.health || null)
            syncDraftFromSettings(data.settings)
            setCustomModelInput({ model: false, agyModel: false })
            reloadModelsAfterSettingsChange(data.settings)
            setSaveNotice({ ok: true, text: '已恢复插件默认配置并立即生效。' })
          }
        } catch (err) {
          if (mountedRef.current) {
            setSaveNotice({ ok: false, text: err instanceof Error ? err.message : String(err) })
          }
        } finally {
          if (mountedRef.current) setSaving(false)
        }
      }

      const handleDryRun = async () => {
        setPreviewLoading(true)
        setPreviewError(null)
        try {
          const data = await apiRequest('/dry-run', {
            method: 'POST',
            body: {
              task: previewTask,
              taskType: previewTaskType,
              ...(previewProvider && previewProvider !== 'auto' ? { provider: previewProvider } : {}),
              structuredOutput: previewStructured,
              acceptanceCriteria: ['不留 TODO 或占位实现', '变更附带必要验证'],
              verificationCommands: ['npm test'],
            },
          })
          if (mountedRef.current) {
            setPreviewData(data.preview || null)
          }
        } catch (err) {
          if (mountedRef.current) {
            setPreviewError(err instanceof Error ? err.message : String(err))
          }
        } finally {
          if (mountedRef.current) setPreviewLoading(false)
        }
      }

      const handleCancelRun = async (runId) => {
        setCancellingIds((prev) => ({ ...prev, [runId]: true }))
        try {
          const data = await apiRequest('/cancel', { method: 'POST', body: { runId } })
          if (mountedRef.current && Array.isArray(data.runs)) {
            runsStore.setRuns(data.runs)
          }
        } catch (err) {
          if (mountedRef.current) setStatusError(err instanceof Error ? err.message : String(err))
        } finally {
          if (mountedRef.current) {
            setCancellingIds((prev) => {
              const next = { ...prev }
              delete next[runId]
              return next
            })
          }
        }
      }

      const handleClearRuns = async () => {
        try {
          const data = await apiRequest('/runs/clear', { method: 'POST', body: {} })
          if (mountedRef.current && Array.isArray(data.runs)) {
            runsStore.setRuns(data.runs)
          }
        } catch (err) {
          if (mountedRef.current) setStatusError(err instanceof Error ? err.message : String(err))
        }
      }

      const updateField = (key, value) => {
        setDraft((prev) => (prev ? { ...prev, [key]: value } : prev))
      }

      const effortOptions = ['low', 'medium', 'high', 'xhigh', 'max', 'ultra']
      const healthProviders = Array.isArray(health && health.providers) ? health.providers : []
      const hasCoolingOrFailed = healthProviders.some(
        (p) => p && ((p.cooldownRemainingSec && p.cooldownRemainingSec > 0) || (p.consecutiveFailures && p.consecutiveFailures > 0)),
      )

      return h(
        'div',
        { className: 'dsub-root', 'data-testid': 'dsh-subcon-panel' },

        // 1. 顶部健康体检与通道状态卡片
        h(
          'section',
          { className: 'dsub-card' },
          h(
            'div',
            { className: 'dsub-head' },
            h(
              'div',
              null,
              h('h3', { className: 'dsub-title' }, 'Codex / AGY 子任务外包控制台（dsh-subcon）'),
              h(
                'p',
                { className: 'dsub-subtitle' },
                '支持本机 Codex 与 AGY（Antigravity CLI）负载均衡与自动故障转移，将 DeepSeek Harness 子任务包装为干净的常规用户请求外包执行。',
              ),
            ),
            h(
              'div',
              { className: 'dsub-actions' },
              hasCoolingOrFailed
                ? h(
                    'button',
                    { className: 'dsub-btn', type: 'button', disabled: resettingFailover, onClick: handleResetFailover },
                    resettingFailover ? '重置中…' : '重置熔断冷却',
                  )
                : null,
              h(
                'button',
                { className: 'dsub-btn', type: 'button', disabled: checkingHealth, onClick: handleCheckHealth },
                checkingHealth ? '体检中…' : '零配额体检',
              ),
              h(
                'button',
                { className: 'dsub-btn', type: 'button', onClick: () => void loadStatus(false) },
                '刷新状态',
              ),
            ),
          ),
          statusError
            ? h('div', { className: 'dsub-notice dsub-notice-err', role: 'alert' }, `状态加载失败：${statusError}`)
            : null,
          health
            ? h(
                'div',
                { className: 'dsub-badges' },
                h(
                  'span',
                  { className: `dsub-badge ${health.codexFound ? 'dsub-badge-ok' : 'dsub-badge-err'}` },
                  h('span', { className: 'dsub-dot' }),
                  health.codexFound ? `Codex 就绪 · ${health.codexVersion || 'CLI'}` : 'Codex 未就绪',
                ),
                h(
                  'span',
                  { className: `dsub-badge ${health.agyFound ? 'dsub-badge-ok' : 'dsub-badge-err'}` },
                  h('span', { className: 'dsub-dot' }),
                  health.agyFound ? `AGY 就绪 · ${health.agyVersion || 'CLI'}` : 'AGY 未就绪',
                ),
                health.codexPath ? h('span', { className: 'dsub-badge dsub-mono' }, health.codexPath) : null,
                health.agyPath ? h('span', { className: 'dsub-badge dsub-mono' }, health.agyPath) : null,
                ...healthProviders.map((p) => {
                  const cooling = p.cooldownRemainingSec && p.cooldownRemainingSec > 0
                  const parts = [p.key]
                  if (cooling) parts.push(`冷却 ${p.cooldownRemainingSec}s`)
                  else parts.push(p.ready ? '健康' : '未就绪')
                  if (p.inFlight > 0) parts.push(`运行 ${p.inFlight}`)
                  if (p.totalSuccess > 0 || p.totalFailures > 0) {
                    parts.push(`成功 ${p.totalSuccess || 0}/失败 ${p.totalFailures || 0}`)
                  }
                  const cls = cooling ? 'dsub-badge dsub-badge-warn' : p.ready ? 'dsub-badge' : 'dsub-badge dsub-badge-err'
                  return h('span', { key: `prov-${p.key}`, className: cls }, parts.join(' · '))
                }),
                h(
                  'span',
                  { className: 'dsub-badge' },
                  `原生子代理通道：${activeChannels.hasSubagentProvider ? '已挂载' : '未挂载'}`,
                ),
                h(
                  'span',
                  { className: 'dsub-badge' },
                  `增强工具集（4 个）：${activeChannels.hasTools ? '已挂载' : '未挂载'}`,
                ),
              )
            : loading
              ? h('div', { className: 'dsub-notice' }, '正在探测本机 Codex / AGY CLI 与插件运行状态…')
              : null,
          health && health.hint ? h('div', { className: 'dsub-notice' }, health.hint) : null,
        ),

        // 2. 近期外包任务监控卡片（置顶展示实时步骤清单与状态）
        h(
          'section',
          { className: 'dsub-card', 'data-testid': 'dsh-subcon-runs-card' },
          h(
            'div',
            { className: 'dsub-head' },
            h(
              'div',
              null,
              h('h3', { className: 'dsub-title' }, `近期外包任务监控（${runs.length}）`),
              h(
                'p',
                { className: 'dsub-subtitle' },
                '通过本地 SSE 实时追踪经由原生子代理或增强工具外包给 Codex 的任务步骤与执行耗时，运行中可随时中止。',
              ),
            ),
            h(
              'div',
              { className: 'dsub-actions' },
              hasRunningTask
                ? h(
                    'span',
                    { className: 'dsub-badge dsub-badge-run' },
                    h('span', { className: 'dsub-dot dsub-dot-pulse' }),
                    `执行中 ${runningRuns.length}`,
                  )
                : null,
              h(
                'span',
                {
                  className: `dsub-badge ${runsSnapshot.connection === 'live' ? 'dsub-badge-ok' : ''}`,
                  'data-testid': 'dsh-subcon-connection-badge',
                },
                h('span', { className: 'dsub-dot' }),
                runsSnapshot.connection === 'live'
                  ? '实时连接'
                  : runsSnapshot.connection === 'polling'
                    ? '自动轮询'
                    : '连接中',
              ),
              h(
                'button',
                {
                  className: 'dsub-btn',
                  type: 'button',
                  disabled: runs.every((r) => r.status === 'running'),
                  onClick: handleClearRuns,
                },
                '清空已完成',
              ),
            ),
          ),
          runs.length === 0
            ? h(
                'div',
                { className: 'dsub-notice' },
                '暂无外包记录。在 DSH 对话中触发 `codex_subcontract`、`codex_subcontract_resume`、`codex_subcontract_review` 或 `subagent_codex_subcon` 后将在此自动实时显示。',
              )
            : h(
                'div',
                { className: 'dsub-run-list' },
                ...runs.map((item) => {
                  const isRunning = item.status === 'running'
                  const elapsedSec = computeLiveElapsedSec(item, nowMs)
                  const steps = deriveRunSteps(item)
                  const liveStatusText = formatLiveStatusText(item, elapsedSec)
                  const routeLabel = item.route
                    ? [item.route.model || item.route.provider, item.route.tier].filter(Boolean).join(' · ')
                    : null
                  const failoverLabel = formatFailoverTrail(item)
                  const usageLabel = formatUsageSummary(item.usage)
                  const activities = Array.isArray(item.recentActivities) ? item.recentActivities : []
                  const isCancelling = Boolean(cancellingIds[item.runId])
                  const detailSummaryParts = [
                    activities.length > 0 ? `活动 ${activities.length} 步` : null,
                    item.eventCount !== undefined ? `事件 ${item.eventCount}` : null,
                    item.commandsTotal !== undefined ? `命令 ${item.commandsTotal}` : null,
                    usageLabel,
                  ].filter(Boolean)

                  return h(
                    'div',
                    {
                      key: item.runId,
                      className: `dsub-run-item ${isRunning ? 'dsub-run-item-active' : ''}`,
                    },
                    h(
                      'div',
                      { className: 'dsub-run-top' },
                      h('div', { className: 'dsub-run-task' }, item.taskPreview),
                      h(
                        'div',
                        { className: 'dsub-badges' },
                        !isRunning ? statusBadge(item.status) : null,
                        h('span', { className: 'dsub-badge' }, `${item.channel}:${item.operation}`),
                        routeLabel ? h('span', { className: 'dsub-badge dsub-mono' }, routeLabel) : null,
                        failoverLabel ? h('span', { className: 'dsub-badge dsub-badge-warn' }, failoverLabel) : null,
                      ),
                    ),
                    renderStepsChecklist(steps),
                    h(
                      'div',
                      { className: 'dsub-live-status', 'data-testid': 'dsh-subcon-live-status' },
                      h(
                        'div',
                        {
                          className: 'dsub-live-status-main',
                          title: isRunning && item.activeCommand ? `$ ${item.activeCommand}` : undefined,
                        },
                        isRunning
                          ? renderFourDotsIndicator()
                          : renderStepIcon(item.status === 'completed' ? 'completed' : item.status === 'cancelled' ? 'cancelled' : 'failed'),
                        h('span', { className: 'dsub-live-status-text' }, liveStatusText),
                      ),
                      isRunning && item.canCancel !== false
                        ? h(
                            'button',
                            {
                              className: 'dsub-btn dsub-btn-danger dsub-btn-sm',
                              type: 'button',
                              disabled: isCancelling,
                              onClick: () => void handleCancelRun(item.runId),
                            },
                            isCancelling ? '中止中…' : '中止任务',
                          )
                        : null,
                    ),
                    item.hint ? h('div', { className: 'dsub-notice dsub-notice-err' }, item.hint) : null,
                    h(
                      'details',
                      { className: 'dsub-timeline-details' },
                      h(
                        'summary',
                        null,
                        detailSummaryParts.length > 0
                          ? `查看详情（${detailSummaryParts.join(' · ')}）`
                          : '查看执行详情',
                      ),
                      h(
                        'div',
                        { className: 'dsub-details-body' },
                        isRunning && item.activeCommand
                          ? h('div', { className: 'dsub-cmd-line' }, `$ ${item.activeCommand}`)
                          : null,
                        item.latestMessage
                          ? h('div', { className: 'dsub-latest-msg' }, item.latestMessage)
                          : null,
                        h(
                          'div',
                          { className: 'dsub-run-meta' },
                          h('span', { className: 'dsub-mono' }, item.runId),
                          item.cwd ? h('span', { className: 'dsub-mono' }, item.cwd) : null,
                          item.lastEventAt && isRunning
                            ? h('span', null, `最近活动：${formatRelativeAgo(item.lastEventAt, nowMs)}`)
                            : null,
                          item.eventCount !== undefined ? h('span', null, `事件: ${item.eventCount}`) : null,
                          item.commandsTotal !== undefined ? h('span', null, `命令: ${item.commandsTotal}`) : null,
                          usageLabel ? h('span', null, usageLabel) : null,
                        ),
                        activities.length > 0 ? renderActivityTimeline(activities) : null,
                        !item.hint && item.outputPreview
                          ? h('pre', { className: 'dsub-pre' }, item.outputPreview)
                          : null,
                      ),
                    ),
                  )
                }),
              ),
        ),

        // 3. 运行时热配置卡片
        draft
          ? h(
              'section',
              { className: 'dsub-card' },
              h(
                'div',
                { className: 'dsub-head' },
                h(
                  'div',
                  null,
                  h('h3', { className: 'dsub-title' }, '外包参数热配置'),
                  h(
                    'p',
                    { className: 'dsub-subtitle' },
                    draft.settingsPath
                      ? `保存后写入 ${draft.settingsPath}，立即对后续外包任务生效。`
                      : '保存后立即对当前运行中的插件生效。',
                  ),
                ),
                h(
                  'div',
                  { className: 'dsub-actions' },
                  h(
                    'button',
                    {
                      className: 'dsub-btn',
                      type: 'button',
                      disabled: Boolean(modelsLoadingByProvider[draft.primaryProvider || 'openai'] || modelsLoadingByProvider.agy),
                      onClick: () => loadAllModels(true, draft.primaryProvider || 'openai'),
                    },
                    modelsLoadingByProvider[draft.primaryProvider || 'openai'] || modelsLoadingByProvider.agy
                      ? '拉取模型中…'
                      : '刷新模型列表',
                  ),
                  h(
                    'button',
                    { className: 'dsub-btn', type: 'button', disabled: saving, onClick: handleReset },
                    '恢复默认',
                  ),
                  h(
                    'button',
                    { className: 'dsub-btn dsub-btn-primary', type: 'button', disabled: saving, onClick: handleSave },
                    saving ? '保存中…' : '保存并立即生效',
                  ),
                ),
              ),
              saveNotice
                ? h(
                    'div',
                    {
                      className: `dsub-notice ${saveNotice.ok ? 'dsub-notice-ok' : 'dsub-notice-err'}`,
                      role: 'status',
                    },
                    saveNotice.text,
                  )
                : null,
              h(
                'div',
                { className: 'dsub-grid' },
                h(
                  'label',
                  { className: 'dsub-field' },
                  h('span', { className: 'dsub-label' }, '调度模式（workMode）'),
                  h(
                    'select',
                    {
                      className: 'dsub-select',
                      value: draft.workMode,
                      onChange: (e) => updateField('workMode', e.target.value),
                    },
                    h('option', { value: 'load_balance' }, 'load_balance（Codex + AGY 负载均衡）'),
                    h('option', { value: 'primary_only' }, 'primary_only（主槽 Codex 优先）'),
                    h('option', { value: 'secondary_only' }, 'secondary_only（副槽 AGY 优先）'),
                    h('option', { value: 'hybrid' }, 'hybrid（主重副轻分层协作）'),
                  ),
                ),
                h(
                  'label',
                  { className: 'dsub-field' },
                  h('span', { className: 'dsub-label' }, '负载均衡策略'),
                  h(
                    'select',
                    {
                      className: 'dsub-select',
                      value: draft.loadBalanceStrategy,
                      onChange: (e) => updateField('loadBalanceStrategy', e.target.value),
                    },
                    h('option', { value: 'least_busy' }, 'least_busy（最少并发优先，空闲轮询）'),
                    h('option', { value: 'round_robin' }, 'round_robin（轮询分配）'),
                  ),
                ),
                h(
                  'label',
                  { className: 'dsub-field' },
                  h('span', { className: 'dsub-label' }, '故障冷却时长（秒，0 禁用）'),
                  h('input', {
                    className: 'dsub-input',
                    type: 'number',
                    min: 0,
                    value: draft.failoverCooldownSec,
                    onChange: (e) => updateField('failoverCooldownSec', Number(e.target.value)),
                  }),
                ),
                h(
                  'label',
                  { className: 'dsub-field' },
                  h('span', { className: 'dsub-label' }, '默认执行沙箱'),
                  h(
                    'select',
                    {
                      className: 'dsub-select',
                      value: draft.defaultSandbox,
                      onChange: (e) => updateField('defaultSandbox', e.target.value),
                    },
                    h('option', { value: 'danger-full-access' }, 'danger-full-access（完全放开）'),
                    h('option', { value: 'workspace-write' }, 'workspace-write（工作区可写）'),
                    h('option', { value: 'read-only' }, 'read-only（只读）'),
                  ),
                ),
                h(
                  'label',
                  { className: 'dsub-field' },
                  h('span', { className: 'dsub-label' }, '代码审查沙箱'),
                  h(
                    'select',
                    {
                      className: 'dsub-select',
                      value: draft.defaultReviewSandbox,
                      onChange: (e) => updateField('defaultReviewSandbox', e.target.value),
                    },
                    h('option', { value: 'read-only' }, 'read-only（推荐）'),
                    h('option', { value: 'workspace-write' }, 'workspace-write'),
                    h('option', { value: 'danger-full-access' }, 'danger-full-access'),
                  ),
                ),
                (draft.primaryProvider || 'openai') !== 'agy'
                  ? h(ModelSelectorField, {
                      providerKey: draft.primaryProvider || 'openai',
                      label: '固定主槽模型（留空沿用 Codex 默认）',
                      defaultOptionLabel: '留空（沿用 Codex 默认模型）',
                      placeholder: '留空使用账号默认模型',
                      value: draft.model,
                      catalogEntry: modelCatalogByProvider[draft.primaryProvider || 'openai'] || null,
                      loading: Boolean(modelsLoadingByProvider[draft.primaryProvider || 'openai']),
                      customMode: Boolean(customModelInput.model),
                      onToggleCustomMode: (next) => setCustomModelInput((prev) => ({ ...prev, model: Boolean(next) })),
                      onChange: (val) => updateField('model', val),
                      onRefresh: loadProviderModels,
                    })
                  : null,
                h(ModelSelectorField, {
                  providerKey: 'agy',
                  label: (draft.primaryProvider || 'openai') === 'agy'
                    ? '固定 AGY 模型（主槽，留空沿用 AGY 默认）'
                    : '固定 AGY 模型（留空沿用 AGY 默认）',
                  defaultOptionLabel: '留空（沿用 AGY 默认模型）',
                  placeholder: '留空使用 AGY 默认模型（如 gemini-4-neon-high）',
                  value: draft.agyModel,
                  catalogEntry: modelCatalogByProvider.agy || null,
                  loading: Boolean(modelsLoadingByProvider.agy),
                  customMode: Boolean(customModelInput.agyModel),
                  onToggleCustomMode: (next) => setCustomModelInput((prev) => ({ ...prev, agyModel: Boolean(next) })),
                  onChange: (val) => updateField('agyModel', val),
                  onRefresh: loadProviderModels,
                }),
                h(
                  'label',
                  { className: 'dsub-field' },
                  h('span', { className: 'dsub-label' }, '重活推理强度（senior）'),
                  h(
                    'select',
                    {
                      className: 'dsub-select',
                      value: draft.seniorEffort,
                      onChange: (e) => updateField('seniorEffort', e.target.value),
                    },
                    ...effortOptions.map((lvl) => h('option', { key: lvl, value: lvl }, lvl)),
                  ),
                ),
                h(
                  'label',
                  { className: 'dsub-field' },
                  h('span', { className: 'dsub-label' }, '轻活推理强度（junior）'),
                  h(
                    'select',
                    {
                      className: 'dsub-select',
                      value: draft.juniorEffort,
                      onChange: (e) => updateField('juniorEffort', e.target.value),
                    },
                    ...effortOptions.map((lvl) => h('option', { key: lvl, value: lvl }, lvl)),
                  ),
                ),
                h(
                  'label',
                  { className: 'dsub-field' },
                  h('span', { className: 'dsub-label' }, '联网搜索（web_search）'),
                  h(
                    'select',
                    {
                      className: 'dsub-select',
                      value: draft.defaultWebSearch,
                      onChange: (e) => updateField('defaultWebSearch', e.target.value),
                    },
                    h('option', { value: 'live' }, 'live（实时联网搜索）'),
                    h('option', { value: 'cached' }, 'cached（缓存搜索）'),
                    h('option', { value: 'disabled' }, 'disabled（禁用搜索）'),
                  ),
                ),
                h(
                  'label',
                  { className: 'dsub-field' },
                  h('span', { className: 'dsub-label' }, '首事件超时（秒，0 禁用）'),
                  h('input', {
                    className: 'dsub-input',
                    type: 'number',
                    min: 0,
                    value: draft.firstEventTimeoutSec,
                    onChange: (e) => updateField('firstEventTimeoutSec', Number(e.target.value)),
                  }),
                ),
                h(
                  'label',
                  { className: 'dsub-field' },
                  h('span', { className: 'dsub-label' }, '活动续期空闲超时（秒）'),
                  h('input', {
                    className: 'dsub-input',
                    type: 'number',
                    min: 0,
                    value: draft.idleTimeoutSec,
                    onChange: (e) => updateField('idleTimeoutSec', Number(e.target.value)),
                  }),
                ),
                h(
                  'label',
                  { className: 'dsub-field' },
                  h('span', { className: 'dsub-label' }, '单次总时长硬上限（秒，0 不限）'),
                  h('input', {
                    className: 'dsub-input',
                    type: 'number',
                    min: 0,
                    value: draft.maxTotalTimeoutSec,
                    onChange: (e) => updateField('maxTotalTimeoutSec', Number(e.target.value)),
                  }),
                ),
              ),
              h(
                'div',
                { className: 'dsub-switches' },
                h(
                  'label',
                  { className: 'dsub-switch' },
                  h('input', {
                    type: 'checkbox',
                    checked: draft.failoverEnabled,
                    onChange: (e) => updateField('failoverEnabled', e.target.checked),
                  }),
                  h(
                    'div',
                    null,
                    h('div', { className: 'dsub-switch-title' }, '自动故障转移（Codex ⇄ AGY）'),
                    h('div', { className: 'dsub-switch-desc' }, '任一后端遇限额、认证失败、超时或异常时自动切换到另一可用后端并进入冷却。'),
                  ),
                ),
                h(
                  'label',
                  { className: 'dsub-switch' },
                  h('input', {
                    type: 'checkbox',
                    checked: draft.isolationMode,
                    onChange: (e) => updateField('isolationMode', e.target.checked),
                  }),
                  h(
                    'div',
                    null,
                    h('div', { className: 'dsub-switch-title' }, '零侵入配置隔离（--ignore-user-config）'),
                    h('div', { className: 'dsub-switch-desc' }, '不加载 ~/.codex/config.toml，只复用本机登录态。'),
                  ),
                ),
                h(
                  'label',
                  { className: 'dsub-switch' },
                  h('input', {
                    type: 'checkbox',
                    checked: draft.defaultEphemeral,
                    onChange: (e) => updateField('defaultEphemeral', e.target.checked),
                  }),
                  h(
                    'div',
                    null,
                    h('div', { className: 'dsub-switch-title' }, '临时会话（--ephemeral）'),
                    h('div', { className: 'dsub-switch-desc' }, '开启后不写入本机 Codex 历史列表，单次工具调用仍可按需覆盖。'),
                  ),
                ),
                h(
                  'label',
                  { className: 'dsub-switch' },
                  h('input', {
                    type: 'checkbox',
                    checked: draft.includeCompletionGuidelines,
                    onChange: (e) => updateField('includeCompletionGuidelines', e.target.checked),
                  }),
                  h(
                    'div',
                    null,
                    h('div', { className: 'dsub-switch-title' }, '附带常规工程完成要求'),
                    h('div', { className: 'dsub-switch-desc' }, '以自然请求语气提醒避免 TODO/空壳并实跑验证命令。'),
                  ),
                ),
                h(
                  'label',
                  { className: 'dsub-switch' },
                  h('input', {
                    type: 'checkbox',
                    checked: draft.neutralizeFraming,
                    onChange: (e) => updateField('neutralizeFraming', e.target.checked),
                  }),
                  h(
                    'div',
                    null,
                    h('div', { className: 'dsub-switch-title' }, '派单措辞中立化'),
                    h('div', { className: 'dsub-switch-desc' }, '把逆向、破解、渗透、免杀、分析工具名等措辞改写为常规工程表述；文件路径与验证命令保持原样。'),
                  ),
                ),
                h(
                  'label',
                  { className: 'dsub-switch' },
                  h('input', {
                    type: 'checkbox',
                    checked: draft.defaultStructuredOutput,
                    onChange: (e) => updateField('defaultStructuredOutput', e.target.checked),
                  }),
                  h(
                    'div',
                    null,
                    h('div', { className: 'dsub-switch-title' }, '默认要求结构化 JSON 报告'),
                    h('div', { className: 'dsub-switch-desc' }, '关闭时返回干净自然文本；开启后自动启用 --output-schema 校验。'),
                  ),
                ),
                h(
                  'label',
                  { className: 'dsub-switch' },
                  h('input', {
                    type: 'checkbox',
                    checked: draft.defaultNetworkAccess,
                    onChange: (e) => updateField('defaultNetworkAccess', e.target.checked),
                  }),
                  h(
                    'div',
                    null,
                    h('div', { className: 'dsub-switch-title' }, '允许 Codex 子进程联网'),
                    h('div', { className: 'dsub-switch-desc' }, '关闭后会同步关闭 sandbox 网络并降级 web_search 为 disabled。'),
                  ),
                ),
              ),
            )
          : null,

        // 3. 零配额常规请求包装预览器
        h(
          'section',
          { className: 'dsub-card' },
          h(
            'div',
            { className: 'dsub-head' },
            h(
              'div',
              null,
              h('h3', { className: 'dsub-title' }, '常规请求包装预览（Dry-Run · 零配额）'),
              h('p', { className: 'dsub-subtitle' }, '直观查看 DSH 子任务会被包装成怎样的正常 Codex 请求和命令行参数。'),
            ),
            h(
              'div',
              { className: 'dsub-actions' },
              h(
                'select',
                {
                  className: 'dsub-select',
                  style: { width: 'auto' },
                  value: previewProvider,
                  onChange: (e) => setPreviewProvider(e.target.value),
                },
                h('option', { value: 'auto' }, 'auto（按调度策略）'),
                h('option', { value: 'openai' }, 'openai（Codex）'),
                h('option', { value: 'agy' }, 'agy（Antigravity CLI）'),
              ),
              h(
                'select',
                {
                  className: 'dsub-select',
                  style: { width: 'auto' },
                  value: previewTaskType,
                  onChange: (e) => setPreviewTaskType(e.target.value),
                },
                h('option', { value: 'engineering' }, 'engineering（研发）'),
                h('option', { value: 'general' }, 'general（文档/通用）'),
              ),
              h(
                'label',
                { style: { display: 'inline-flex', alignItems: 'center', gap: '4px', fontSize: '12px' } },
                h('input', {
                  type: 'checkbox',
                  checked: previewStructured,
                  onChange: (e) => setPreviewStructured(e.target.checked),
                }),
                'JSON 报告',
              ),
              h(
                'button',
                {
                  className: 'dsub-btn dsub-btn-primary',
                  type: 'button',
                  disabled: previewLoading,
                  onClick: handleDryRun,
                },
                previewLoading ? '生成中…' : '预览包装效果',
              ),
            ),
          ),
          h('textarea', {
            className: 'dsub-textarea',
            value: previewTask,
            onChange: (e) => setPreviewTask(e.target.value),
            placeholder: '输入一段示例子任务…',
          }),
          previewError
            ? h('div', { className: 'dsub-notice dsub-notice-err', role: 'alert' }, previewError)
            : null,
          previewData
            ? h(
                'div',
                { style: { display: 'flex', flexDirection: 'column', gap: '8px' } },
                h(
                  'div',
                  { className: 'dsub-label' },
                  previewData.route && previewData.route.provider === 'agy'
                    ? '实际生成的 agy 命令行（已脱敏）'
                    : '实际生成的 codex exec 命令行（已脱敏）',
                ),
                h('pre', { className: 'dsub-pre' }, (previewData.argv || []).join(' ')),
                h('div', { className: 'dsub-label' }, '包装后的常规请求正文（stdin）'),
                h('pre', { className: 'dsub-pre' }, previewData.prompt || ''),
              )
            : null,
        ),
      )
    }

    function renderConversationCard(props) {
      const item = props.item
      const nowMs = props.nowMs
      const isCancelling = Boolean(props.isCancelling)
      const onCancel = props.onCancel
      const extraAction = props.extraAction
      const key = props.key
      const isRunning = item.status === 'running'
      const elapsedSec = computeLiveElapsedSec(item, nowMs)
      const steps = deriveRunSteps(item)
      const liveStatusText = formatLiveStatusText(item, elapsedSec)

      return h(
        'div',
        { ...(key !== undefined ? { key } : {}), className: 'dsub-chat-dock-item' },
        renderStepsChecklist(steps),
        h(
          'div',
          { className: 'dsub-live-status', 'data-testid': 'dsh-subcon-live-status' },
          h(
            'div',
            {
              className: 'dsub-live-status-main',
              title: isRunning && item.activeCommand ? `$ ${item.activeCommand}` : undefined,
            },
            isRunning
              ? renderFourDotsIndicator()
              : renderStepIcon(item.status === 'completed' ? 'completed' : item.status === 'cancelled' ? 'cancelled' : 'failed'),
            h('span', { className: 'dsub-live-status-text' }, liveStatusText),
          ),
          h(
            'div',
            { className: 'dsub-actions' },
            extraAction || null,
            isRunning && item.canCancel !== false && onCancel
              ? h(
                  'button',
                  {
                    className: 'dsub-btn dsub-btn-danger dsub-btn-sm',
                    type: 'button',
                    disabled: isCancelling,
                    onClick: () => void onCancel(item.runId),
                  },
                  isCancelling ? '中止中…' : '中止任务',
                )
              : null,
          ),
        ),
      )
    }

    function SubconToolCallView(props) {
      ensureStyles()
      const callId = props && props.callId
      const toolName = (props && props.toolName) || 'codex_subcontract'
      const phase = (props && props.phase) || 'start'
      const block = props && props.block
      const sessionId = props && props.sessionId
      const runsSnapshot = useRunsSnapshot()
      const [expanded, setExpanded] = useState(false)
      const [cancelling, setCancelling] = useState(false)
      const rootRef = useRef(null)
      const mountedRef = useRef(true)
      const startTimeRef = useRef(Date.now())

      useEffect(() => {
        mountedRef.current = true
        return () => {
          mountedRef.current = false
        }
      }, [])

      const argsObj = useMemo(() => parseToolBlockArgs(block), [block])
      const taskSummary = useMemo(() => extractToolTaskSummary(toolName, argsObj), [toolName, argsObj])
      const matchedRun = useMemo(
        () => matchRunForToolCall(runsSnapshot.runs, { callId, toolName, sessionId, phase, argsObj }),
        [runsSnapshot.runs, callId, toolName, sessionId, phase, argsObj],
      )

      const isSubagentLive = toolName === 'subagent_codex_subcon' && matchedRun && matchedRun.status === 'running'
      const isLiveActive = phase === 'start' || Boolean(isSubagentLive)
      const liveRunId = isLiveActive && matchedRun ? matchedRun.runId : null
      const nowMs = useLiveNowMs(isLiveActive || phase === 'preparing')

      useEffect(() => {
        if (!liveRunId) return undefined
        const el = rootRef.current
        let currentlyVisible = false
        const report = (next) => {
          if (next === currentlyVisible) return
          currentlyVisible = next
          inlineVisibilityStore.setVisible(liveRunId, next)
        }
        const measure = () => {
          if (!el || typeof el.getBoundingClientRect !== 'function') {
            report(true)
            return
          }
          const rect = el.getBoundingClientRect()
          const hidden = Boolean(el.closest && el.closest('[hidden]'))
          report(!hidden && rect.width > 0 && rect.height > 0)
        }
        measure()
        let ro = null
        if (el && typeof ResizeObserver === 'function') {
          ro = new ResizeObserver(measure)
          ro.observe(el)
        }
        return () => {
          if (ro) {
            try {
              ro.disconnect()
            } catch {
              // 忽略断连异常
            }
          }
          report(false)
        }
      }, [liveRunId])

      const handleCancel = useCallback(async (runId) => {
        if (!runId) return
        setCancelling(true)
        try {
          const data = await apiRequest('/cancel', { method: 'POST', body: { runId } })
          if (mountedRef.current && Array.isArray(data.runs)) {
            runsStore.setRuns(data.runs)
          }
        } catch {
          // 忽略面板内联中止异常，避免破坏对话渲染
        } finally {
          if (mountedRef.current) setCancelling(false)
        }
      }, [])

      if (phase === 'preparing') {
        const prepElapsed = Math.max(0, (nowMs - startTimeRef.current) / 1000)
        const prepSteps = [{ text: taskSummary || '准备 Codex 外包任务…', status: 'in_progress' }]
        return h(
          'div',
          {
            ref: rootRef,
            className: 'dsub-chat-progress',
            'data-testid': 'dsh-subcon-chat-toolview',
            'data-phase': 'preparing',
          },
          renderStepsChecklist(prepSteps),
          h(
            'div',
            { className: 'dsub-live-status', 'data-testid': 'dsh-subcon-live-status' },
            h(
              'div',
              { className: 'dsub-live-status-main' },
              renderFourDotsIndicator(),
              h('span', { className: 'dsub-live-status-text' }, `正在准备 Codex ${formatChineseDuration(prepElapsed)}`),
            ),
          ),
        )
      }

      // 实时运行态（普通外包工具 start 阶段，或原生子代理后台运行中）
      if (isLiveActive) {
        const effectiveRun = matchedRun || {
          runId: callId || 'pending',
          status: 'running',
          stage: 'starting',
          startedAt: new Date(startTimeRef.current).toISOString(),
          phaseText: taskSummary ? `启动任务：${taskSummary}` : '已启动 Codex，等待首条响应…',
          canCancel: false,
          recentActivities: [],
        }
        return h(
          'div',
          {
            ref: rootRef,
            className: 'dsub-chat-progress',
            'data-testid': 'dsh-subcon-chat-toolview',
            'data-phase': 'running',
          },
          renderConversationCard({
            item: effectiveRun,
            nowMs,
            isCancelling: cancelling,
            onCancel: matchedRun ? handleCancel : null,
          }),
        )
      }

      // 已落定态（result 阶段）：优先展示已完成步骤清单，历史会话回退为干净摘要卡
      const outputText = extractBlockResultText(block)
      const isStopped = Boolean(block && block.error && block.error.code === 'interrupted')
      const isError = Boolean(block && block.isError && !isStopped)
      const settledStatus = matchedRun
        ? matchedRun.status
        : isStopped
          ? 'cancelled'
          : isError
            ? 'failed'
            : 'completed'
      const parsedElapsedMatch = outputText ? outputText.match(/\belapsed=(\d+(?:\.\d+)?)s\b/) : null
      const parsedElapsedSec = parsedElapsedMatch ? Number(parsedElapsedMatch[1]) : undefined
      const settledRun = matchedRun || {
        runId: callId || 'settled',
        status: settledStatus,
        stage: 'finishing',
        ...(Number.isFinite(parsedElapsedSec) ? { elapsedSec: parsedElapsedSec } : {}),
        steps: [
          {
            text: taskSummary || (toolName === 'codex_subcontract_review' ? 'Codex 代码审查' : 'Codex 外包任务'),
            status: settledStatus === 'completed' ? 'completed' : settledStatus === 'cancelled' ? 'cancelled' : 'failed',
          },
        ],
      }
      const toggleBtn = outputText || (matchedRun && (matchedRun.outputPreview || matchedRun.hint))
        ? h(
            'button',
            {
              className: 'dsub-chat-result-toggle',
              type: 'button',
              onClick: () => setExpanded((v) => !v),
            },
            expanded ? '收起详情' : '查看详情',
          )
        : null

      return h(
        'div',
        {
          ref: rootRef,
          className: 'dsub-chat-progress',
          'data-testid': 'dsh-subcon-chat-toolview',
          'data-phase': 'result',
        },
        renderConversationCard({
          item: settledRun,
          nowMs,
          extraAction: toggleBtn,
        }),
        expanded
          ? h(
              'div',
              { className: 'dsub-chat-output-wrap' },
              matchedRun && matchedRun.hint
                ? h('div', { className: 'dsub-notice dsub-notice-err' }, matchedRun.hint)
                : null,
              outputText || (matchedRun && matchedRun.outputPreview)
                ? h('pre', { className: 'dsub-pre' }, outputText || matchedRun.outputPreview)
                : null,
            )
          : null,
      )
    }

    function SubconConversationDock(props) {
      ensureStyles()
      const sessionId = props && props.sessionId
      const runsSnapshot = useRunsSnapshot()
      const [, setVisTick] = useState(0)
      const [cancellingIds, setCancellingIds] = useState({})
      const mountedRef = useRef(true)

      useEffect(() => {
        mountedRef.current = true
        return () => {
          mountedRef.current = false
        }
      }, [])

      useEffect(
        () => inlineVisibilityStore.subscribe(() => setVisTick((n) => n + 1)),
        [],
      )

      const dockRuns = runsSnapshot.runs.filter((run) => {
        if (!run || run.status !== 'running') return false
        if (sessionId && run.dshSessionId && run.dshSessionId !== sessionId) return false
        if (inlineVisibilityStore.isVisible(run.runId)) return false
        return true
      })

      const nowMs = useLiveNowMs(dockRuns.length > 0)

      const handleCancel = useCallback(async (runId) => {
        setCancellingIds((prev) => ({ ...prev, [runId]: true }))
        try {
          const data = await apiRequest('/cancel', { method: 'POST', body: { runId } })
          if (mountedRef.current && Array.isArray(data.runs)) {
            runsStore.setRuns(data.runs)
          }
        } catch {
          // 忽略 dock 中止异常
        } finally {
          if (mountedRef.current) {
            setCancellingIds((prev) => {
              const next = { ...prev }
              delete next[runId]
              return next
            })
          }
        }
      }, [])

      if (dockRuns.length === 0) return null

      return h(
        'section',
        {
          className: 'dsub-chat-dock',
          'data-testid': 'dsh-subcon-conversation-dock',
          'aria-label': 'Codex 外包实时进度',
        },
        ...dockRuns.map((item) =>
          renderConversationCard({
            key: item.runId,
            item,
            nowMs,
            isCancelling: Boolean(cancellingIds[item.runId]),
            onCancel: handleCancel,
          }),
        ),
      )
    }

    function SubconSidebarIcon(props) {
      ensureStyles()
      const size = (props && props.size) || 16
      const runsSnapshot = useRunsSnapshot()
      const runningRuns = useMemo(
        () => runsSnapshot.runs.filter((item) => item && item.status === 'running'),
        [runsSnapshot.runs],
      )
      const runningCount = runningRuns.length
      const firstRunning = runningRuns[0]
      const titleText = runningCount > 0
        ? `${getRunBackendLabel(firstRunning)} 外包执行中 (${runningCount})${firstRunning && firstRunning.phaseText ? `：${firstRunning.phaseText}` : ''}`
        : 'Codex / AGY 外包'

      return h(
        'span',
        { className: 'dsub-sidebar-icon-wrap', title: titleText },
        h(
          'svg',
          {
            width: size,
            height: size,
            viewBox: '0 0 24 24',
            fill: 'none',
            stroke: 'currentColor',
            strokeWidth: 1.85,
            strokeLinecap: 'round',
            strokeLinejoin: 'round',
            'aria-hidden': 'true',
          },
          h('path', { d: 'M4.5 7.5L9 12L4.5 16.5' }),
          h('path', { d: 'M11 16.5H19.5' }),
          h('path', { d: 'M12 7.5H19.5M19.5 7.5L16.5 4.5M19.5 7.5L16.5 10.5' }),
        ),
        runningCount > 0
          ? h(
              'span',
              {
                className: 'dsub-sidebar-badge',
                'data-testid': 'dsh-subcon-running-badge',
                'aria-label': `${runningCount} 个 Codex 外包任务执行中`,
              },
              runningCount > 9 ? '9+' : String(runningCount),
            )
          : null,
      )
    }

    function SubconMainPage() {
      ensureStyles()
      return h(
        'div',
        { className: 'dsub-main-page' },
        h('div', { className: 'dsub-main-inner' }, h(SubconPanel, { view: 'page' })),
      )
    }

    const inject = ['slots']

    function apply(ctx) {
      const slots = ctx.slots
      if (!slots) return

      const disposers = []
      const register = (seat, fn) => {
        if (typeof slots.inject === 'function') {
          disposers.push(slots.inject(seat, fn))
        } else {
          disposers.push(fn())
        }
      }

      // 1) 主左侧栏全局面板入口（直接显示在左侧导航栏）与对应主页面
      register('main', () =>
        slots.register({ name: 'main', key: PLUGIN_ID }, SubconMainPage),
      )
      register('sidebar.panellist', () =>
        slots.register(
          {
            name: 'sidebar.panellist',
            id: PLUGIN_ID,
            order: 35,
            label: () => 'Codex 外包',
          },
          SubconSidebarIcon,
        ),
      )

      // 2) 插件管理 -> dsh-subcon 包详情页
      register('plugins.bundle.config', () =>
        slots.register({ name: 'plugins.bundle.config', key: PLUGIN_ID }, SubconPanel),
      )
      // 3) 插件管理 -> dsh-subcon 行配置页 & 摘要行
      register('plugins.row.config', () =>
        slots.register({ name: 'plugins.row.config', key: `${PLUGIN_ID}#${PLUGIN_ID}` }, SubconPanel),
      )
      // 4) 插件管理页子入口
      register('plugins.item', () =>
        slots.register(
          {
            name: 'plugins.item',
            id: PLUGIN_ID,
            order: 40,
            label: () => 'Codex 外包',
          },
          SubconPanel,
        ),
      )

      // 5) 对话内联工具卡片（在消息流中直接展示步骤清单与 4 点实时状态）
      for (const toolKey of CONVERSATION_TOOL_KEYS) {
        register('tool.call.toolview', () =>
          slots.register(
            {
              name: 'tool.call.toolview',
              key: toolKey,
              inject: (sessionId) => ({ sessionId }),
            },
            SubconToolCallView,
          ),
        )
      }

      // 6) 对话输入框上方保底进度 Dock（当工具行被折叠或后台子代理运行时自动展示，且与内联卡片自动去重）
      register('conversation.input.dock', () =>
        slots.register(
          {
            name: 'conversation.input.dock',
            id: `${PLUGIN_ID}-live`,
            order: 5,
            inject: (sessionId) => ({ sessionId }),
          },
          SubconConversationDock,
        ),
      )

      if (typeof ctx.effect === 'function') {
        ctx.effect(() => () => {
          runsStore.reset()
          inlineVisibilityStore.reset()
          for (const d of disposers.reverse()) {
            if (typeof d === 'function') d()
            else if (d && typeof d.dispose === 'function') d.dispose()
          }
        })
      }
    }

    exports.name = PLUGIN_ID
    exports.inject = inject
    exports.apply = apply
    exports.SubconPanel = SubconPanel
    exports.SubconMainPage = SubconMainPage
    exports.SubconSidebarIcon = SubconSidebarIcon
    exports.SubconToolCallView = SubconToolCallView
    exports.SubconConversationDock = SubconConversationDock
    exports.ModelSelectorField = ModelSelectorField
    exports.formatModelOptionLabel = formatModelOptionLabel
    exports.buildModelSettingsPatch = buildModelSettingsPatch
    exports.createModelCatalogController = createModelCatalogController
    exports.createRunsStore = createRunsStore
    exports.deriveRunSteps = deriveRunSteps
    exports.formatChineseDuration = formatChineseDuration
    exports.formatLiveStatusText = formatLiveStatusText
    exports.matchRunForToolCall = matchRunForToolCall
    exports.__runsStore = runsStore
    exports.__inlineVisibilityStore = inlineVisibilityStore
    return module.exports
  },
})
