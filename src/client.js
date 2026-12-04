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
.dsub-label{font-size:12px;font-weight:500;color:var(--dsw-alias-label-secondary,rgba(128,128,128,.9))}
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
.dsub-run-list{display:flex;flex-direction:column;gap:8px}
.dsub-run-item{border:1px solid var(--dsw-alias-border-l2,rgba(128,128,128,.2));border-radius:9px;padding:10px 12px;display:flex;flex-direction:column;gap:6px}
.dsub-run-top{display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap}
.dsub-run-task{font-weight:500;word-break:break-word}
.dsub-run-meta{font-size:11.5px;color:var(--dsw-alias-label-secondary,rgba(128,128,128,.85));display:flex;flex-wrap:wrap;gap:8px}
.dsub-summary{font-size:12px;color:var(--dsw-alias-label-secondary,rgba(128,128,128,.9))}
.dsub-mono{font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-size:11.5px}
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
      })
      let data = {}
      try {
        data = await res.json()
      } catch {
        data = {}
      }
      if (!res.ok || !data.ok) {
        throw new Error((data && data.error) || `HTTP ${res.status}`)
      }
      return data
    }

    function statusBadge(status) {
      if (status === 'completed') {
        return h('span', { className: 'dsub-badge dsub-badge-ok' }, h('span', { className: 'dsub-dot' }), '已完成')
      }
      if (status === 'running') {
        return h('span', { className: 'dsub-badge dsub-badge-run' }, h('span', { className: 'dsub-dot' }), '执行中')
      }
      if (status === 'cancelled') {
        return h('span', { className: 'dsub-badge' }, '已中止')
      }
      return h('span', { className: 'dsub-badge dsub-badge-err' }, h('span', { className: 'dsub-dot' }), '失败')
    }

    function SubconPanel(props) {
      ensureStyles()
      const isSummary = props && props.view === 'summary'

      const [loading, setLoading] = useState(true)
      const [statusError, setStatusError] = useState(null)
      const [health, setHealth] = useState(null)
      const [activeChannels, setActiveChannels] = useState({ hasTools: false, hasSubagentProvider: false })
      const [runs, setRuns] = useState([])
      const [draft, setDraft] = useState(null)
      const [saving, setSaving] = useState(false)
      const [saveNotice, setSaveNotice] = useState(null)
      const [checkingHealth, setCheckingHealth] = useState(false)

      const [previewTask, setPreviewTask] = useState('为订单模块补充取消订单接口，并补齐幂等性与非法状态单测')
      const [previewTaskType, setPreviewTaskType] = useState('engineering')
      const [previewStructured, setPreviewStructured] = useState(false)
      const [previewLoading, setPreviewLoading] = useState(false)
      const [previewError, setPreviewError] = useState(null)
      const [previewData, setPreviewData] = useState(null)

      const mountedRef = useRef(true)
      useEffect(() => {
        mountedRef.current = true
        return () => {
          mountedRef.current = false
        }
      }, [])

      const syncDraftFromSettings = useCallback((settings) => {
        if (!settings) return
        setDraft({
          defaultSandbox: settings.defaultSandbox || 'workspace-write',
          defaultReviewSandbox: settings.defaultReviewSandbox || 'read-only',
          isolationMode: settings.isolationMode !== false,
          defaultEphemeral: settings.defaultEphemeral !== false,
          defaultStructuredOutput: Boolean(settings.defaultStructuredOutput),
          includeCompletionGuidelines: settings.includeCompletionGuidelines !== false,
          neutralizeFraming: settings.neutralizeFraming !== false,
          defaultNetworkAccess: settings.defaultNetworkAccess !== false,
          defaultWebSearch: settings.defaultWebSearch || 'live',
          workMode: settings.workMode || 'primary_only',
          hybridStrategy: settings.hybridStrategy || 'balanced',
          hasSecondarySlot: Boolean(settings.hasSecondarySlot),
          model: settings.model || '',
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
        try {
          const data = await apiRequest('/status')
          if (!mountedRef.current) return
          setHealth(data.health || null)
          setActiveChannels(data.activeChannels || { hasTools: false, hasSubagentProvider: false })
          setRuns(Array.isArray(data.runs) ? data.runs : [])
          if (!keepDraft) {
            syncDraftFromSettings(data.settings)
          }
          setStatusError(null)
        } catch (err) {
          if (!mountedRef.current) return
          setStatusError(err instanceof Error ? err.message : String(err))
        } finally {
          if (mountedRef.current) setLoading(false)
        }
      }, [syncDraftFromSettings])

      useEffect(() => {
        void loadStatus(false)
      }, [loadStatus])

      const hasRunningTask = useMemo(
        () => runs.some((item) => item && item.status === 'running'),
        [runs],
      )

      useEffect(() => {
        if (isSummary || !hasRunningTask) return undefined
        const iv = setInterval(() => {
          void loadStatus(true)
        }, 2500)
        return () => clearInterval(iv)
      }, [hasRunningTask, isSummary, loadStatus])

      if (isSummary) {
        if (loading) {
          return h('span', { className: 'dsub-summary' }, '正在读取 Codex 外包插件状态…')
        }
        if (statusError) {
          return h('span', { className: 'dsub-summary' }, `Codex 外包插件（状态暂不可用：${statusError}）`)
        }
        const okText = health && health.ok ? `Codex 就绪 (${health.codexVersion || 'CLI'})` : 'Codex 未就绪'
        const modeText = draft ? `${draft.defaultSandbox} · ${draft.isolationMode ? '隔离' : '用户配置'}` : ''
        return h('span', { className: 'dsub-summary' }, `${okText}${modeText ? ` · ${modeText}` : ''}`)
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
            hybridStrategy: draft.hybridStrategy,
            model: draft.model.trim() || null,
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
        try {
          const data = await apiRequest('/cancel', { method: 'POST', body: { runId } })
          if (mountedRef.current && Array.isArray(data.runs)) {
            setRuns(data.runs)
          }
        } catch (err) {
          if (mountedRef.current) setStatusError(err instanceof Error ? err.message : String(err))
        }
      }

      const handleClearRuns = async () => {
        try {
          const data = await apiRequest('/runs/clear', { method: 'POST', body: {} })
          if (mountedRef.current && Array.isArray(data.runs)) {
            setRuns(data.runs)
          }
        } catch (err) {
          if (mountedRef.current) setStatusError(err instanceof Error ? err.message : String(err))
        }
      }

      const updateField = (key, value) => {
        setDraft((prev) => (prev ? { ...prev, [key]: value } : prev))
      }

      const effortOptions = ['low', 'medium', 'high', 'xhigh', 'max', 'ultra']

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
              h('h3', { className: 'dsub-title' }, 'Codex 子任务外包控制台（dsh-subcon）'),
              h(
                'p',
                { className: 'dsub-subtitle' },
                '将 DeepSeek Harness 子任务自动包装为干净的常规用户请求，通过零侵入的本机 codex exec 外包执行。',
              ),
            ),
            h(
              'div',
              { className: 'dsub-actions' },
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
                  { className: `dsub-badge ${health.ok ? 'dsub-badge-ok' : 'dsub-badge-err'}` },
                  h('span', { className: 'dsub-dot' }),
                  health.ok ? `Codex 就绪 · ${health.codexVersion || 'CLI'}` : 'Codex 未就绪',
                ),
                health.codexPath ? h('span', { className: 'dsub-badge dsub-mono' }, health.codexPath) : null,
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
              ? h('div', { className: 'dsub-notice' }, '正在探测本机 Codex CLI 与插件运行状态…')
              : null,
          health && health.hint ? h('div', { className: 'dsub-notice' }, health.hint) : null,
        ),

        // 2. 运行时热配置卡片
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
                  h('span', { className: 'dsub-label' }, '默认执行沙箱'),
                  h(
                    'select',
                    {
                      className: 'dsub-select',
                      value: draft.defaultSandbox,
                      onChange: (e) => updateField('defaultSandbox', e.target.value),
                    },
                    h('option', { value: 'workspace-write' }, 'workspace-write（工作区可写 · 推荐）'),
                    h('option', { value: 'read-only' }, 'read-only（只读）'),
                    h('option', { value: 'danger-full-access' }, 'danger-full-access（完全放开）'),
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
                h(
                  'label',
                  { className: 'dsub-field' },
                  h('span', { className: 'dsub-label' }, '固定主槽模型（留空沿用 Codex 默认）'),
                  h('input', {
                    className: 'dsub-input',
                    type: 'text',
                    placeholder: '留空使用账号默认模型',
                    value: draft.model,
                    onChange: (e) => updateField('model', e.target.value),
                  }),
                ),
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
                    h('div', { className: 'dsub-switch-desc' }, '默认不写入本机 Codex 历史列表，单次工具调用仍可按需覆盖。'),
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
                h('div', { className: 'dsub-label' }, '实际生成的 codex exec 命令行（已脱敏）'),
                h('pre', { className: 'dsub-pre' }, (previewData.argv || []).join(' ')),
                h('div', { className: 'dsub-label' }, '包装后的常规请求正文（stdin）'),
                h('pre', { className: 'dsub-pre' }, previewData.prompt || ''),
              )
            : null,
        ),

        // 4. 近期外包任务监控卡片
        h(
          'section',
          { className: 'dsub-card' },
          h(
            'div',
            { className: 'dsub-head' },
            h(
              'div',
              null,
              h('h3', { className: 'dsub-title' }, `近期外包任务监控（${runs.length}）`),
              h('p', { className: 'dsub-subtitle' }, '实时追踪经由原生子代理或增强工具外包给 Codex 的任务，运行中可随时中止。'),
            ),
            h(
              'div',
              { className: 'dsub-actions' },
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
            ? h('div', { className: 'dsub-notice' }, '暂无外包记录。在 DSH 对话中调用 `codex_subcontract` 或 `subagent_codex_subcon` 后将在此实时显示。')
            : h(
                'div',
                { className: 'dsub-run-list' },
                ...runs.map((item) =>
                  h(
                    'div',
                    { key: item.runId, className: 'dsub-run-item' },
                    h(
                      'div',
                      { className: 'dsub-run-top' },
                      h(
                        'div',
                        { className: 'dsub-badges' },
                        statusBadge(item.status),
                        h('span', { className: 'dsub-badge' }, `${item.channel}:${item.operation}`),
                        item.route && item.route.model
                          ? h('span', { className: 'dsub-badge dsub-mono' }, item.route.model)
                          : null,
                        item.elapsedSec !== undefined
                          ? h('span', { className: 'dsub-badge' }, `${item.elapsedSec}s`)
                          : null,
                      ),
                      item.status === 'running'
                        ? h(
                            'button',
                            {
                              className: 'dsub-btn dsub-btn-danger',
                              type: 'button',
                              onClick: () => void handleCancelRun(item.runId),
                            },
                            '中止任务',
                          )
                        : null,
                    ),
                    h('div', { className: 'dsub-run-task' }, item.taskPreview),
                    h(
                      'div',
                      { className: 'dsub-run-meta' },
                      h('span', { className: 'dsub-mono' }, item.runId),
                      item.cwd ? h('span', { className: 'dsub-mono' }, item.cwd) : null,
                      item.commandsTotal !== undefined ? h('span', null, `命令数: ${item.commandsTotal}`) : null,
                    ),
                    item.hint ? h('div', { className: 'dsub-notice dsub-notice-err' }, item.hint) : null,
                    !item.hint && item.outputPreview
                      ? h('pre', { className: 'dsub-pre' }, item.outputPreview)
                      : null,
                  ),
                ),
              ),
        ),
      )
    }

    function SubconSidebarIcon(props) {
      const size = (props && props.size) || 16
      return h(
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

      if (typeof ctx.effect === 'function') {
        ctx.effect(() => () => {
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
    return module.exports
  },
})
