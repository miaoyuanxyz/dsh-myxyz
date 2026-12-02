/**
 * Client half of dsh-myxyz.
 *
 * 1. 去掉最后一轮对话与输入框之间的预留空白（官方没暴露这个设置项）。
 * 2. 把 Claude Style 皮肤的任务状态色倒过来：运行中=蓝色、已完成=灰色
 *    （皮肤默认是运行中灰、已完成蓝，反直觉）。
 * 3. 在左下角「账号菜单」里加一项「重新启动」——与「设置」「意见反馈」
 *     「退出登录」同一行规格。官方 AccountMenu 的条目是硬编码数组、没有给插件
 *     留条目插槽，所以这里在菜单打开的那一刻，把官方条目克隆一份改成我们的动作
 *    插进去；菜单关闭时随门户一起消失，不常驻 DOM。
 * 4. Settings → Memory: "always do" / "never do" rules, edited here and
 *    persisted plus injected by the host half (lib/global-memory.js).
 * 5. Settings → Workspaces: a persona, an experience log and skills per
 *    workspace (host half lib/workspace-profile.js).
 * 6. Settings → Local vision: reports which runtime pieces are missing and
 *    offers a copy-paste setup prompt for an agent.
 *
 * 另外保留一个结构探针（由 host 的 probe.json 开关控制），把真实菜单 DOM
 * 快照回传落盘，用来校准选择器 —— 默认关闭。
 */
window.__ModuleLoader__.load({
  id: 'dsh-myxyz',
  factory(require) {
    const React = require('react')
    const h = React.createElement
    const API = '/dsh-myxyz/api'
    const PROBE_KEY = 'dsh-myxyz.probe'
    const MARKER = 'data-dsh-restart-menu'
    /** Language for labels injected outside the locale system. */
    const LANG = typeof navigator !== 'undefined' && String(navigator.language || '').toLowerCase().startsWith('zh') ? 'zh' : 'en'
    /** 左下角账号菜单的触发器：官方 AccountMenu 的按钮（登录/未登录都在）。 */
    const TRIGGER = 'button[aria-haspopup="menu"][data-signed-out][data-collapsed]'
    /** 官方菜单门户：挂在 body 上、带 data-menu-material。 */
    const MENU = '[role="menu"][data-menu-material]'
    /** 菜单展开后的发现窗口。 */
    const DISCOVERY_MS = 800
    const LABEL = LANG === 'zh' ? '重新启动' : 'Restart'
    const BUSY_LABEL = LANG === 'zh' ? '正在重新启动…' : 'Restarting…'
    const FAIL_LABEL = LANG === 'zh' ? '重启失败（见日志）' : 'Restart failed (see logs)'

    // ---------------------------------------------------------------- 样式
    // 聊天视图在一轮对话结束后，会给末尾的 [data-chat-turn-spacer] 写入一个
    // 内联 height 作为「底部留白」。副作用是任务结束后最后一条消息和输入框
    // 之间会空出一大段。DSH 没有暴露控制它的设置项，这里强制归零。
    const CSS = [
      '/* dsh-myxyz: 去掉最后一条消息与输入框之间的预留空白 */',
      '[data-chat-turn-spacer] {',
      '  height: 0 !important;',
      '}',
      '/* dsh-myxyz: Claude Style 任务状态色互换——运行中用蓝、已完成用灰 */',
      'body[data-dsh-claude-style] {',
      '  --dsh-claude-status-running: #2a78d6 !important;',
      '  --dsh-claude-status-unread: #898781 !important;',
      '}',
      '',
      '/* dsh-myxyz: Settings → Workspaces and → Local vision */',
      '.dsh-wb-list { display: flex; flex-direction: column; border: 0.5px solid var(--dsw-alias-border-l2); border-radius: var(--dsw-radius-lg); background: var(--dsw-alias-bg-layer-1); overflow: hidden; }',
      '.dsh-wb-row { display: flex; align-items: center; gap: 10px; padding: 10px 14px; border-top: 0.5px solid var(--dsw-alias-border-l2); }',
      '.dsh-wb-row:first-child { border-top: none; }',
      '.dsh-wb-row:hover { background: var(--dsw-alias-interactive-bg-hover); }',
      '.dsh-wb-main { display: flex; flex-direction: column; gap: 2px; flex: 1; min-width: 0; }',
      '.dsh-wb-name { font-size: 13px; line-height: 20px; font-weight: 600; color: var(--dsw-alias-label-primary); }',
      '.dsh-wb-path { font-size: 11px; line-height: 16px; color: var(--dsw-alias-label-tertiary); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }',
      '.dsh-wb-badges { display: flex; flex-wrap: wrap; gap: 4px; flex: none; }',
      '.dsh-wb-badge { padding: 1px 6px; border-radius: var(--dsw-radius-sm); background: var(--dsw-alias-bg-layer-2); color: var(--dsw-alias-label-tertiary); font-size: 11px; line-height: 16px; }',
      '.dsh-wb-badge.on { background: color-mix(in srgb, var(--dsw-alias-state-business-primary) 16%, transparent); color: var(--dsw-alias-state-business-primary); }',
      '.dsh-wb-editor { display: flex; flex-direction: column; gap: 8px; }',
      '.dsh-wb-code { box-sizing: border-box; width: 100%; min-height: 240px; padding: 10px 12px; border: 0.5px solid var(--dsw-alias-border-l4); border-radius: var(--dsw-radius-md); background: var(--dsw-alias-bg-layer-1); color: var(--dsw-alias-label-primary); font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-size: 12px; line-height: 18px; resize: vertical; }',
      '.dsh-wb-code:focus { outline: none; border-color: var(--dsw-alias-state-business-primary); }',
      '.dsh-wb-tabs { display: flex; flex-wrap: wrap; gap: 6px; }',
      '.dsh-wb-tab { box-sizing: border-box; height: 28px; padding: 0 10px; border: 0.5px solid var(--dsw-alias-border-l3); border-radius: var(--dsw-radius-md); background: transparent; color: var(--dsw-alias-label-secondary); font: inherit; font-size: 12px; cursor: pointer; }',
      '.dsh-wb-tab.active { border-color: var(--dsw-alias-state-business-primary); color: var(--dsw-alias-state-business-primary); }',
      '.dsh-wb-tools { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; }',
      '.dsh-wb-check { display: flex; align-items: center; gap: 8px; padding: 8px 0; border-bottom: 0.5px solid var(--dsw-alias-border-l2); font-size: 13px; line-height: 20px; }',
      '.dsh-wb-check:last-child { border-bottom: none; }',
      '.dsh-wb-check .ok { color: var(--dsw-alias-state-business-primary); }',
      '.dsh-wb-check .no { color: var(--dsw-alias-state-error-primary); }',
      '.dsh-wb-detail { display: flex; flex-direction: column; gap: 12px; padding: 14px 16px; border: 0.5px solid var(--dsw-alias-border-l2); border-radius: var(--dsw-radius-lg); background: var(--dsw-alias-bg-layer-1); }',
      '.dsh-wb-prompt { box-sizing: border-box; width: 100%; min-height: 140px; padding: 10px 12px; border: 0.5px solid var(--dsw-alias-border-l2); border-radius: var(--dsw-radius-md); background: var(--dsw-alias-bg-layer-2); color: var(--dsw-alias-label-secondary); font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-size: 11px; line-height: 17px; resize: vertical; }',
      '.dsh-wb-plan { display: flex; flex-direction: column; gap: 6px; }',
      '.dsh-wb-plan-row { display: flex; align-items: baseline; gap: 8px; font-size: 12px; line-height: 18px; }',
      '.dsh-wb-plan-name { flex: 1; min-width: 0; color: var(--dsw-alias-label-secondary); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }',
      '.dsh-wb-plan-size { flex: none; color: var(--dsw-alias-label-tertiary); font-variant-numeric: tabular-nums; }',
      '.dsh-wb-plan-total { display: flex; align-items: baseline; gap: 8px; padding-top: 6px; border-top: 0.5px solid var(--dsw-alias-border-l2); font-size: 13px; }',
      '.dsh-wb-plan-total b { color: var(--dsw-alias-label-primary); font-variant-numeric: tabular-nums; }',
      '.dsh-wb-opts { display: flex; flex-wrap: wrap; gap: 14px; align-items: center; }',
      '.dsh-wb-opt { display: flex; align-items: center; gap: 6px; font-size: 12px; color: var(--dsw-alias-label-secondary); }',
      '.dsh-wb-opt select { height: 28px; padding: 0 6px; border: 0.5px solid var(--dsw-alias-border-l3); border-radius: var(--dsw-radius-sm); background: var(--dsw-alias-bg-layer-1); color: var(--dsw-alias-label-primary); font: inherit; font-size: 12px; }',
      '.dsh-wb-warn { margin: 0; padding: 8px 10px; border-radius: var(--dsw-radius-md); background: color-mix(in srgb, var(--dsw-alias-state-warn-primary) 12%, transparent); color: var(--dsw-alias-label-secondary); font-size: 12px; line-height: 18px; }',
      '.dsh-wb-bar { position: relative; height: 8px; border-radius: 999px; background: var(--dsw-alias-bg-layer-2); overflow: hidden; }',
      '.dsh-wb-bar-fill { position: absolute; inset: 0 auto 0 0; border-radius: 999px; background: var(--dsw-alias-state-business-primary); transition: width .3s ease; }',
      '.dsh-wb-bar-fill.indeterminate { width: 30% !important; animation: dshwb-slide 1.2s ease-in-out infinite; }',
      '@keyframes dshwb-slide { 0% { left: -30% } 100% { left: 100% } }',
      '.dsh-wb-metrics { display: flex; flex-wrap: wrap; gap: 12px; font-size: 12px; color: var(--dsw-alias-label-tertiary); font-variant-numeric: tabular-nums; }',
      '.dsh-wb-log { box-sizing: border-box; width: 100%; max-height: 180px; overflow-y: auto; margin: 0; padding: 8px 10px; border: 0.5px solid var(--dsw-alias-border-l2); border-radius: var(--dsw-radius-md); background: var(--dsw-alias-bg-layer-2); color: var(--dsw-alias-label-tertiary); font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-size: 11px; line-height: 17px; white-space: pre-wrap; word-break: break-all; }',
      '.dsh-wb-phase { display: inline-flex; align-items: center; padding: 1px 8px; border-radius: 999px; background: var(--dsw-alias-bg-layer-2); color: var(--dsw-alias-label-secondary); font-size: 11px; line-height: 18px; }',
      '.dsh-wb-phase.done { background: color-mix(in srgb, var(--dsw-alias-state-business-primary) 16%, transparent); color: var(--dsw-alias-state-business-primary); }',
      '.dsh-wb-phase.failed { background: color-mix(in srgb, var(--dsw-alias-state-error-primary) 14%, transparent); color: var(--dsw-alias-state-error-primary); }',
      '.dsh-wb-toggle { display: flex; align-items: center; gap: 6px; border: 0; background: transparent; color: var(--dsw-alias-label-tertiary); font: inherit; font-size: 12px; cursor: pointer; padding: 4px 0; }',
      '.dsh-wb-toggle:hover { color: var(--dsw-alias-label-primary); }',
      '',
      '/* dsh-myxyz: 设置 → 全局记忆 */',
      '.dsh-gm-section { display: flex; flex-direction: column; gap: 14px; max-width: 720px; color: var(--dsw-alias-label-primary); }',
      '.dsh-gm-head { display: flex; flex-direction: column; gap: 6px; }',
      '.dsh-gm-title { margin: 0; font-size: 18px; line-height: 26px; font-weight: 600; }',
      '.dsh-gm-intro { margin: 0; font-size: 13px; line-height: 20px; color: var(--dsw-alias-label-tertiary); }',
      '.dsh-gm-group { display: flex; flex-direction: column; gap: 8px; padding: 14px 16px 12px; border: 0.5px solid var(--dsw-alias-border-l2); border-radius: var(--dsw-radius-lg); background: var(--dsw-alias-bg-layer-1); }',
      '.dsh-gm-group-head { display: flex; align-items: center; gap: 8px; }',
      '.dsh-gm-dot { flex: none; width: 7px; height: 7px; border-radius: 50%; }',
      '.dsh-gm-dot.must { background: var(--dsw-alias-state-business-primary); }',
      '.dsh-gm-dot.forbidden { background: var(--dsw-alias-state-error-primary); }',
      '.dsh-gm-group-title { margin: 0; font-size: 14px; line-height: 22px; font-weight: 600; }',
      '.dsh-gm-group-hint { font-size: 12px; line-height: 18px; color: var(--dsw-alias-label-tertiary); }',
      '.dsh-gm-list { display: flex; flex-direction: column; margin: 0; padding: 0; list-style: none; }',
      '.dsh-gm-row { display: flex; align-items: flex-start; gap: 10px; padding: 8px 0; border-bottom: 0.5px solid var(--dsw-alias-border-l2); }',
      '.dsh-gm-row:last-child { padding-bottom: 2px; border-bottom: none; }',
      '.dsh-gm-text { flex: 1; min-width: 0; font-size: 13px; line-height: 20px; white-space: pre-wrap; word-break: break-word; }',
      '.dsh-gm-row-actions { display: flex; flex: none; align-items: center; gap: 2px; opacity: 0; transition: opacity .12s ease; }',
      '.dsh-gm-row:hover .dsh-gm-row-actions, .dsh-gm-row:focus-within .dsh-gm-row-actions, .dsh-gm-row.editing .dsh-gm-row-actions { opacity: 1; }',
      '@media (hover: none) { .dsh-gm-row-actions { opacity: 1; } }',
      '.dsh-gm-link { padding: 4px 6px; border: 0; border-radius: var(--dsw-radius-sm); background: transparent; color: var(--dsw-alias-label-tertiary); font: inherit; font-size: 12px; line-height: 18px; cursor: pointer; }',
      '@media (hover: hover) { .dsh-gm-link:hover { background: var(--dsw-alias-interactive-bg-hover); color: var(--dsw-alias-label-primary); } }',
      '.dsh-gm-link.danger { color: var(--dsw-alias-state-error-primary); }',
      '.dsh-gm-link:focus-visible { outline: none; box-shadow: 0 0 0 2px var(--dsw-focus-ring-color, var(--dsw-alias-state-business-primary)); }',
      '.dsh-gm-add { display: flex; align-items: center; gap: 8px; padding-top: 2px; }',
      '.dsh-gm-input, .dsh-gm-textarea { box-sizing: border-box; flex: 1; min-width: 0; border: 0.5px solid var(--dsw-alias-border-l4); border-radius: var(--dsw-radius-md); background: var(--dsw-alias-bg-layer-1); color: var(--dsw-alias-label-primary); font: inherit; font-size: 13px; }',
      '.dsh-gm-input { height: 32px; padding: 0 10px; }',
      '.dsh-gm-textarea { min-height: 60px; padding: 7px 10px; line-height: 20px; resize: vertical; }',
      '.dsh-gm-input::placeholder, .dsh-gm-textarea::placeholder { color: var(--dsw-alias-label-dimmed); }',
      '.dsh-gm-input:focus, .dsh-gm-textarea:focus { outline: none; border-color: var(--dsw-alias-state-business-primary); box-shadow: 0 0 0 2px color-mix(in srgb, var(--dsw-alias-state-business-primary) 18%, transparent); }',
      '.dsh-gm-btn { box-sizing: border-box; display: inline-flex; align-items: center; justify-content: center; height: 32px; padding: 0 14px; border: 0; border-radius: var(--dsw-radius-md); background: var(--dsw-alias-button-primary-fill); color: var(--dsw-alias-label-primary-foreground); font: inherit; font-size: 13px; cursor: pointer; }',
      '.dsh-gm-btn:disabled { opacity: .4; cursor: default; }',
      '@media (hover: hover) { .dsh-gm-btn:hover:not(:disabled) { background: var(--dsw-alias-button-primary-hover); } }',
      '.dsh-gm-btn.secondary { border: 0.5px solid var(--dsw-alias-border-l3); background: transparent; color: var(--dsw-alias-label-primary); }',
      '.dsh-gm-btn:focus-visible { outline: none; box-shadow: 0 0 0 2px var(--dsw-focus-ring-color, var(--dsw-alias-state-business-primary)); }',
      '.dsh-gm-status { margin: 0; font-size: 12px; line-height: 18px; color: var(--dsw-alias-label-secondary); }',
      '.dsh-gm-status.error { color: var(--dsw-alias-state-error-primary); }',
      '.dsh-gm-empty { margin: 0; font-size: 13px; line-height: 20px; color: var(--dsw-alias-label-tertiary); }',
      '.dsh-gm-note { margin: 6px 0 0; font-size: 12px; line-height: 18px; color: var(--dsw-alias-label-tertiary); word-break: break-all; }',
      '.dsh-gm-error { display: flex; flex-direction: column; align-items: flex-start; gap: 8px; padding: 8px 0; }',
      '',
      
    ].join('\n')

    function installStyle() {
      const existing = document.querySelector('style[data-dsh-plugin="dsh-myxyz"]')
      if (existing !== null) return () => {}
      const style = document.createElement('style')
      style.setAttribute('data-dsh-plugin', 'dsh-myxyz')
      style.textContent = CSS
      document.head.appendChild(style)
      return () => {
        style.remove()
      }
    }

    /**
     * 调用本插件自己的 host 路由。
     * @param {string} path - 相对路径，如 '/probe'。
     * @param {RequestInit} [init] - fetch 选项。
     * @returns {Promise<any>} 解析后的 JSON，失败时为 null。
     */
    async function call(path, init) {
      try {
        const response = await fetch(API + path, { credentials: 'same-origin', cache: 'no-store', ...init })
        if (!response.ok) return null
        return await response.json()
      } catch {
        return null
      }
    }

    /**
     * 发一次重启请求。已经有一次重启在路上时 host 回 409 —— 那是「正在重启」，
     * 不是失败。
     * @returns {Promise<{ ok: boolean } | null>} 结果。
     */
    async function requestRestart() {
      try {
        const response = await fetch(API + '/restart', {
          method: 'POST',
          credentials: 'same-origin',
          cache: 'no-store',
        })
        if (response.status === 202 || response.status === 409) return { ok: true }
        return null
      } catch {
        return null
      }
    }

    /**
     * 元素的关键属性，避免把整棵 DOM 带回去。
     * @param {Element | null} el - 元素。
     * @returns {object | null} 描述。
     */
    function describe(el) {
      if (el === null) return null
      const rect = el.getBoundingClientRect()
      return {
        tag: el.tagName.toLowerCase(),
        cls: typeof el.className === 'string' ? el.className : String(el.getAttribute('class') || ''),
        attrs: Array.from(el.attributes).map(a => [a.name, a.value.slice(0, 120)]),
        text: (el.textContent || '').trim().slice(0, 80),
        rect: { x: Math.round(rect.x), y: Math.round(rect.y), w: Math.round(rect.width), h: Math.round(rect.height) },
      }
    }

    /**
     * 截断 outerHTML。
     * @param {Element | null} el - 元素。
     * @param {number} limit - 上限字符数。
     * @returns {string | null} HTML。
     */
    function html(el, limit) {
      return el === null ? null : el.outerHTML.slice(0, limit)
    }

    /**
     * 列出候选的菜单触发器（结构探针用）。
     * @returns {Element[]} 可见的 aria-haspopup=menu 按钮。
     */
    function triggers() {
      return Array.from(document.querySelectorAll('button[aria-haspopup="menu"]')).filter((el) => {
        const rect = el.getBoundingClientRect()
        return rect.width > 0 && rect.height > 0
      })
    }

    /**
     * 选一个最像「左下角个人信息」的触发器（结构探针用）。
     * @param {Element[]} list - 候选。
     * @returns {Element | null} 选中的触发器。
     */
    function pickTrigger(list) {
      const skin = document.querySelector('.dsh-claude-account-btn')
      if (skin !== null) return skin
      const host = document.querySelector(TRIGGER)
      if (host !== null) return host
      const sorted = [...list].sort((a, b) => b.getBoundingClientRect().bottom - a.getBoundingClientRect().bottom)
      return sorted[0] ?? null
    }

    /**
     * 等一段时间。
     * @param {number} ms - 毫秒。
     * @returns {Promise<void>} 完成。
     */
    function sleep(ms) { return new Promise((resolve) => { setTimeout(resolve, ms) }) }

    /**
     * 取菜单里承载条目的视口（第一个 role=presentation 的子元素）。
     * @param {Element} menu - 菜单根节点。
     * @returns {Element | null} 条目视口。
     */
    function viewportOf(menu) {
      return Array.from(menu.children).find(child => child.getAttribute('role') === 'presentation') ?? null
    }

    /**
     * 画一个「重新启动」用的环形箭头，尺寸与官方菜单图标一致。
     * @returns {SVGElement} 图标。
     */
    function restartIcon() {
      const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg')
      for (const [name, value] of Object.entries({
        width: '16', height: '16', viewBox: '0 0 16 16', fill: 'none',
        stroke: 'currentColor', 'stroke-width': '1.4', 'stroke-linecap': 'round',
      })) svg.setAttribute(name, value)
      const arc = document.createElementNS('http://www.w3.org/2000/svg', 'path')
      arc.setAttribute('d', 'M13 8a5 5 0 1 1-1.6-3.7')
      const head = document.createElementNS('http://www.w3.org/2000/svg', 'path')
      head.setAttribute('d', 'M13.2 2.2v3.2H10')
      svg.appendChild(arc)
      svg.appendChild(head)
      return svg
    }

    /**
     * 复制一条官方条目，改成我们自己的动作行。
     *
     * 克隆而不是手写：官方的内边距、圆角、hover、焦点环、以及皮肤给条目加的
     * data-dsh-claude-part 装饰都在克隆体里，外观因此和「设置」严格一致。
     * @param {Element} seedWrap - 官方条目的外层包装。
     * @param {() => void} onPress - 点击回调。
     * @returns {Element | null} 新条目。
     */
    function buildItem(seedWrap, onPress) {
      const wrap = seedWrap.cloneNode(true)
      wrap.removeAttribute('id')
      wrap.setAttribute(MARKER, '1')
      const button = wrap.querySelector('button[role="menuitem"]')
      if (button === null) return null
      button.removeAttribute('aria-keyshortcuts')
      button.removeAttribute('id')
      button.setAttribute('aria-label', LABEL)
      const spans = Array.from(button.children)
      const labelSpan = spans.find(s => s.tagName === 'SPAN' && !s.hasAttribute('aria-hidden')) ?? null
      const iconSpan = spans.find(s => s.tagName === 'SPAN' && s.hasAttribute('aria-hidden')) ?? null
      // 官方条目可能带快捷键提示（设置那条有 Ctrl+,）；克隆体不需要。
      for (const span of spans) {
        if (span !== labelSpan && span !== iconSpan) span.remove()
      }
      if (labelSpan !== null) labelSpan.textContent = LABEL
      if (iconSpan !== null) {
        for (const child of Array.from(iconSpan.children)) child.remove()
        iconSpan.appendChild(restartIcon())
      }
      button.addEventListener('click', (event) => {
        event.preventDefault()
        event.stopPropagation()
        onPress()
      })
      return wrap
    }

    /**
     * 启动账号菜单里的注入。
     * @returns {() => void} 清理函数。
     */
    function startMenuEntry() {
      if (typeof document === 'undefined' || typeof MutationObserver !== 'function') return () => {}
      /** @type {{ trigger: Element, menu: Element, wrap: Element } | null} */
      let active = null
      let discovery = null // { observer, timeout }
      let frame = null

      /** 拆掉当前打开的菜单里的条目，但不动别人的 DOM。 */
      function cleanup() {
        if (frame !== null) { window.cancelAnimationFrame(frame); frame = null }
        if (active !== null) {
          active.wrap.remove()
          active = null
        }
      }

      /** 停止发现窗口。 */
      function stopDiscovery() {
        if (discovery === null) return
        discovery.observer.disconnect()
        if (discovery.timeout !== null) window.clearTimeout(discovery.timeout)
        discovery = null
      }

      /**
       * 菜单已挂上时插一条。结构不符就安静返回，等下一次点击。
       * @param {Element} trigger - 账号菜单触发器。
       */
      function probe(trigger) {
        if (active !== null && active.trigger === trigger && active.wrap.isConnected) return
        if (!trigger.isConnected || trigger.getAttribute('aria-expanded') !== 'true') return
        const menus = document.querySelectorAll(MENU)
        if (menus.length !== 1) return
        const menu = menus[0]
        if (menu.parentElement !== document.body) return
        const viewport = viewportOf(menu)
        if (viewport === null) return
        const seed = viewport.firstElementChild
        if (seed === null) return
        if (viewport.querySelector(`[${MARKER}]`) !== null) return
        cleanup()
        let pressed = false
        const wrap = buildItem(seed, () => { void press() })
        if (wrap === null) return

        /** 点击动作：立刻改文案、发请求，失败恢复。 */
        async function press() {
          if (pressed) return
          pressed = true
          const button = wrap.querySelector('button[role="menuitem"]')
          const labelSpan = button === null ? null : Array.from(button.children)
            .find(s => s.tagName === 'SPAN' && !s.hasAttribute('aria-hidden')) ?? null
          const original = labelSpan === null ? null : labelSpan.textContent
          if (labelSpan !== null) labelSpan.textContent = BUSY_LABEL
          if (button !== null) button.setAttribute('aria-disabled', 'true')
          const result = await requestRestart()
          if (result !== null && result.ok === true) return // 应用马上就要退出了
          pressed = false
          if (labelSpan !== null) labelSpan.textContent = FAIL_LABEL
          window.setTimeout(() => {
            if (labelSpan !== null && labelSpan.isConnected) labelSpan.textContent = original ?? LABEL
            if (button !== null) button.removeAttribute('aria-disabled')
          }, 4000)
        }

        // 官方条目在「设置」之后插进来：设置 / 重新启动 / 意见反馈 / 退出登录
        seed.insertAdjacentElement('afterend', wrap)
        active = { trigger, menu, wrap }
        // 菜单关闭、或被 React 重绘移走时收掉自己的节点。
        const observer = new MutationObserver(() => {
          if (!trigger.isConnected || trigger.getAttribute('aria-expanded') !== 'true' || !wrap.isConnected) {
            observer.disconnect()
            if (active !== null && active.wrap === wrap) active = null
            wrap.remove()
          }
        })
        observer.observe(document.body, { childList: true })
        observer.observe(trigger, { attributes: true, attributeFilter: ['aria-expanded'] })
        frame = window.requestAnimationFrame(() => { frame = null })
      }

      /**
       * 点击账号触发器后，等门户挂到 body 上再插。
       * @param {Element} trigger - 账号菜单触发器。
       */
      function armDiscovery(trigger) {
        stopDiscovery()
        const observer = new MutationObserver(() => {
          if (!trigger.isConnected || trigger.getAttribute('aria-expanded') !== 'true') { stopDiscovery(); return }
          probe(trigger)
          if (active !== null && active.trigger === trigger) stopDiscovery()
        })
        try {
          observer.observe(document.body, { childList: true })
        } catch {
          observer.disconnect()
          return
        }
        const timeout = window.setTimeout(stopDiscovery, DISCOVERY_MS)
        discovery = { observer, timeout }
        // 有些版本点击时门户已经提交了，先直接试一次。
        probe(trigger)
      }

      const onClick = (event) => {
        const trigger = event.target?.closest?.(TRIGGER)
        if (trigger === undefined || trigger === null) return
        armDiscovery(trigger)
      }

      const onKey = (event) => {
        if (event.key !== 'Enter' && event.key !== ' ') return
        const trigger = event.target?.closest?.(TRIGGER)
        if (trigger === undefined || trigger === null) return
        armDiscovery(trigger)
      }

      let attached = false
      let disposed = false

      /** Attach the capture listeners once the host confirms a desktop shell. */
      function attach() {
        if (attached || disposed) return
        attached = true
        document.addEventListener('click', onClick, true)
        document.addEventListener('keydown', onKey, true)
      }

      // A web or headless profile has no Electron main process to restart, so
      // injecting the entry there would only add a menu item that always fails.
      // Ask the host first; it answers from its own process shape.
      void (async () => {
        const hostState = await call('/state')
        if (hostState !== null && hostState.desktop === true) attach()
      })()

      return () => {
        disposed = true
        if (attached) {
          document.removeEventListener('click', onClick, true)
          document.removeEventListener('keydown', onKey, true)
        }
        stopDiscovery()
        cleanup()
      }
    }

    /**
     * 结构探针：采一次真实菜单 DOM 快照并上传（默认关闭）。
     * @returns {Promise<void>} 完成。
     */
    async function probeMenu() {
      const report = {
        at: new Date().toISOString(),
        href: location.href,
        markers: {
          skinButton: document.querySelectorAll('.dsh-claude-account-btn').length,
          skinInject: document.querySelectorAll('.dsh-claude-account-inject').length,
          menus: document.querySelectorAll('[role="menu"]').length,
          accountTrigger: document.querySelectorAll(TRIGGER).length,
        },
        triggers: triggers().map(describe),
      }
      const trigger = pickTrigger(triggers())
      report.picked = describe(trigger)
      if (trigger !== null) {
        try { trigger.click() } catch { /* 点不开就只留结构快照 */ }
        await sleep(700)
        report.opened = {
          expanded: trigger.getAttribute('aria-expanded'),
          menus: Array.from(document.querySelectorAll('[role="menu"]')).map(el => ({
            desc: describe(el),
            items: Array.from(el.querySelectorAll('[role="menuitem"]')).map(item => (item.textContent || '').trim()),
            html: html(el, 6000),
          })),
          injected: (document.querySelector(`[${MARKER}]`)?.outerHTML ?? null),
        }
        try {
          document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
          document.body.click()
        } catch { /* 关不掉不影响上报 */ }
      }
      await call('/diag', { method: 'POST', body: JSON.stringify(report) })
    }

    // ------------------------------------------------- 设置 → 全局记忆（本机）

    /** 全局记忆页的字典命名空间。 */
    const MEMORY_NS = 'myxyz.memory'

    /** 中文文案。 */
    const MEMORY_ZH = {
      nav: '全局记忆',
      title: '全局记忆',
      intro: '这里是你亲手设定的长期规则，对所有工作区、所有会话生效；保存后从下一次模型请求起生效。',
      must: '必须做',
      mustHint: '每次都要遵守',
      forbidden: '禁止做',
      forbiddenHint: '任何情况下都不要做',
      mustPlaceholder: '例如：改动文件前先备份原文件',
      forbiddenPlaceholder: '例如：不要删除还没确认的临时文件',
      add: '添加',
      edit: '编辑',
      save: '保存',
      cancel: '取消',
      delete: '删除',
      confirmDelete: '确认删除',
      empty: '还没有内容',
      saved: '已保存，下一条消息起生效',
      loading: '加载中…',
      error: '读取失败',
      retry: '重试',
      fileNote: '规则文件：',
      errEmpty: '内容不能为空',
      errTooLong: '单条规则最多 2000 字',
      errTooMany: '每个分类最多 100 条',
      errDuplicate: '这条规则已经存在',
      errNotFound: '这条规则已被删除，请刷新',
      errSave: '保存失败，请重试',
    }

    /** 英文文案。 */
    const MEMORY_EN = {
      nav: 'Global memory',
      title: 'Global memory',
      intro: 'Long-term rules you set here apply to every workspace and every session; they take effect from the next model request.',
      must: 'Must do',
      mustHint: 'Always follow',
      forbidden: 'Must not do',
      forbiddenHint: 'Never do this',
      mustPlaceholder: 'e.g. Back up the original file before editing it',
      forbiddenPlaceholder: 'e.g. Never delete temporary files you have not confirmed',
      add: 'Add',
      edit: 'Edit',
      save: 'Save',
      cancel: 'Cancel',
      delete: 'Delete',
      confirmDelete: 'Confirm delete',
      empty: 'Nothing here yet',
      saved: 'Saved — applies from your next message',
      loading: 'Loading…',
      error: 'Could not load the rules',
      retry: 'Retry',
      fileNote: 'Rules file: ',
      errEmpty: 'The rule cannot be empty',
      errTooLong: 'A rule can be at most 2000 characters',
      errTooMany: 'Each group holds at most 100 rules',
      errDuplicate: 'That rule already exists',
      errNotFound: 'That rule was already deleted — reload',
      errSave: 'Could not save — retry',
    }

    /**
     * 提交一次增删改；失败也返回解析后的 JSON（带 reason）。
     * @param {object} body - { op, kind?, id?, text? }。
     * @returns {Promise<any>} host 响应，网络失败时为 null。
     */
    async function postMemory(body) {
      try {
        const response = await fetch(API + '/memory', {
          method: 'POST',
          credentials: 'same-origin',
          cache: 'no-store',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify(body),
        })
        return await response.json()
      } catch {
        return null
      }
    }

    /**
     * 设置里的「全局记忆」页：两个篮子（必须做 / 禁止做）各自增删改。
     * @param {{ t?: (key: string) => string }} props - 槽位注入的文案函数。
     * @returns {object} 页面元素。
     */
    function GlobalMemorySection(props) {
      const t = props !== undefined && props !== null && typeof props.t === 'function'
        ? props.t
        : (key) => MEMORY_ZH[key] ?? key
      const [data, setData] = React.useState(null)
      const [failed, setFailed] = React.useState(false)
      const [busy, setBusy] = React.useState(false)
      const [draft, setDraft] = React.useState({ must: '', forbidden: '' })
      const [editing, setEditing] = React.useState(null)
      const [confirming, setConfirming] = React.useState(null)
      const [status, setStatus] = React.useState(null)
      const timer = React.useRef(null)

      /**
       * 从 host 拉一次完整列表。
       * @returns {Promise<void>} 完成。
       */
      async function load() {
        const result = await call('/memory')
        if (result !== null && result.ok === true) {
          setData({ must: result.must, forbidden: result.forbidden, file: result.file })
          setFailed(false)
        } else {
          setFailed(true)
        }
      }

      React.useEffect(() => { void load() }, [])
      React.useEffect(() => () => {
        if (timer.current !== null) window.clearTimeout(timer.current)
      }, [])

      /**
       * 把 host 的失败码翻成文案。
       * @param {string | undefined} reason - 失败码。
       * @returns {string} 文案。
       */
      function reasonText(reason) {
        switch (reason) {
          case 'empty': return t('errEmpty')
          case 'too-long': return t('errTooLong')
          case 'too-many': return t('errTooMany')
          case 'duplicate': return t('errDuplicate')
          case 'not-found': return t('errNotFound')
          default: return t('errSave')
        }
      }

      /**
       * 执行一次写操作并同步列表。
       * @param {string} op - add / update / remove。
       * @param {object} extra - 其余字段。
       * @returns {Promise<boolean>} 是否成功。
       */
      async function submit(op, extra) {
        if (busy) return false
        setBusy(true)
        setStatus(null)
        const result = await postMemory({ op, ...extra })
        setBusy(false)
        if (result !== null && result.ok === true) {
          setData({ must: result.must, forbidden: result.forbidden, file: result.file })
          setStatus({ ok: true, text: t('saved') })
          return true
        }
        setStatus({ ok: false, text: reasonText(result === null ? undefined : result.reason) })
        return false
      }

      /**
       * 添加一条。
       * @param {'must' | 'forbidden'} kind - 篮子。
       * @returns {Promise<void>} 完成。
       */
      async function add(kind) {
        if (busy || draft[kind].trim() === '') return
        const ok = await submit('add', { kind, text: draft[kind] })
        if (ok) setDraft((previous) => ({ ...previous, [kind]: '' }))
      }

      /** 保存正在编辑的一条。 */
      async function saveEdit() {
        if (editing === null || busy || editing.text.trim() === '') return
        const ok = await submit('update', { kind: editing.kind, id: editing.id, text: editing.text })
        if (ok) setEditing(null)
      }

      /**
       * 删除一条。
       * @param {string} id - 条目 id。
       * @returns {Promise<void>} 完成。
       */
      async function remove(id) {
        const ok = await submit('remove', { id })
        if (ok && editing !== null && editing.id === id) setEditing(null)
      }

      /**
       * 删除按钮：第一次点变成「确认删除」，4 秒内再点才真删。
       * @param {string} id - 条目 id。
       */
      function askDelete(id) {
        if (confirming === id) {
          if (timer.current !== null) window.clearTimeout(timer.current)
          timer.current = null
          setConfirming(null)
          void remove(id)
          return
        }
        setConfirming(id)
        if (timer.current !== null) window.clearTimeout(timer.current)
        timer.current = window.setTimeout(() => {
          timer.current = null
          setConfirming(null)
        }, 4000)
      }

      /**
       * 一条规则的渲染（普通态 / 编辑态）。
       * @param {'must' | 'forbidden'} kind - 篮子。
       * @param {{ id: string, text: string }} item - 条目。
       * @returns {object} 行元素。
       */
      function renderRow(kind, item) {
        const editingThis = editing !== null && editing.id === item.id
        if (editingThis) {
          return h('li', { className: 'dsh-gm-row editing', key: item.id },
            h('textarea', {
              className: 'dsh-gm-textarea',
              value: editing.text,
              rows: 2,
              maxLength: 2000,
              autoFocus: true,
              onChange: (event) => { setEditing({ ...editing, text: event.target.value }) },
              onKeyDown: (event) => {
                if (event.key === 'Escape') setEditing(null)
                if (event.key === 'Enter' && !event.shiftKey) {
                  event.preventDefault()
                  void saveEdit()
                }
              },
            }),
            h('div', { className: 'dsh-gm-row-actions' },
              h('button', {
                type: 'button',
                className: 'dsh-gm-btn',
                disabled: busy || editing.text.trim() === '',
                onClick: () => { void saveEdit() },
              }, t('save')),
              h('button', {
                type: 'button',
                className: 'dsh-gm-btn secondary',
                onClick: () => { setEditing(null) },
              }, t('cancel')),
            ),
          )
        }
        return h('li', { className: 'dsh-gm-row', key: item.id },
          h('span', { className: 'dsh-gm-text' }, item.text),
          h('div', { className: 'dsh-gm-row-actions' },
            h('button', {
              type: 'button',
              className: 'dsh-gm-link',
              onClick: () => {
                setConfirming(null)
                setEditing({ kind, id: item.id, text: item.text })
              },
            }, t('edit')),
            h('button', {
              type: 'button',
              className: 'dsh-gm-link danger',
              onClick: () => { askDelete(item.id) },
            }, confirming === item.id ? t('confirmDelete') : t('delete')),
          ),
        )
      }

      /**
       * 一个分类的卡片。
       * @param {'must' | 'forbidden'} kind - 篮子。
       * @returns {object} 分组元素。
       */
      function renderGroup(kind) {
        const items = data[kind]
        return h('section', { className: 'dsh-gm-group', key: kind },
          h('div', { className: 'dsh-gm-group-head' },
            h('span', { className: 'dsh-gm-dot ' + kind, 'aria-hidden': true }),
            h('h3', { className: 'dsh-gm-group-title' }, t(kind)),
            h('span', { className: 'dsh-gm-group-hint' }, t(kind + 'Hint')),
          ),
          items.length === 0
            ? h('p', { className: 'dsh-gm-empty' }, t('empty'))
            : h('ul', { className: 'dsh-gm-list' }, items.map((item) => renderRow(kind, item))),
          h('div', { className: 'dsh-gm-add' },
            h('input', {
              className: 'dsh-gm-input',
              type: 'text',
              value: draft[kind],
              maxLength: 2000,
              placeholder: t(kind + 'Placeholder'),
              onChange: (event) => {
                const value = event.target.value
                setDraft((previous) => ({ ...previous, [kind]: value }))
              },
              onKeyDown: (event) => {
                if (event.key === 'Enter') {
                  event.preventDefault()
                  void add(kind)
                }
              },
            }),
            h('button', {
              type: 'button',
              className: 'dsh-gm-btn',
              disabled: busy || draft[kind].trim() === '',
              onClick: () => { void add(kind) },
            }, t('add')),
          ),
        )
      }

      if (failed) {
        return h('div', { className: 'dsh-gm-section' },
          h('div', { className: 'dsh-gm-head' },
            h('h2', { className: 'dsh-gm-title' }, t('title')),
            h('p', { className: 'dsh-gm-intro' }, t('intro')),
          ),
          h('div', { className: 'dsh-gm-error' },
            h('p', { className: 'dsh-gm-empty' }, t('error')),
            h('button', {
              type: 'button',
              className: 'dsh-gm-btn secondary',
              onClick: () => { void load() },
            }, t('retry')),
          ),
        )
      }

      return h('div', { className: 'dsh-gm-section' },
        h('div', { className: 'dsh-gm-head' },
          h('h2', { className: 'dsh-gm-title' }, t('title')),
          h('p', { className: 'dsh-gm-intro' }, t('intro')),
        ),
        status !== null
          ? h('p', {
            className: status.ok ? 'dsh-gm-status' : 'dsh-gm-status error',
            role: 'status',
          }, status.text)
          : null,
        data === null
          ? h('p', { className: 'dsh-gm-empty' }, t('loading'))
          : h(React.Fragment, null,
            renderGroup('must'),
            renderGroup('forbidden'),
            h('p', { className: 'dsh-gm-note' }, t('fileNote') + (data.file ?? '')),
          ),
      )
    }

    /**
     * 把「全局记忆」挂进设置导航。
     * @param {object} ctx - client 插件上下文。
     * @returns {void}
     */
    function installMemorySettings(ctx) {
      if (ctx === undefined || ctx === null || ctx.slots === undefined || ctx.locale === undefined) return
      const t = ctx.locale.bind(MEMORY_NS)
      ctx.effect(
        () => ctx.locale.register(MEMORY_NS, { zh: MEMORY_ZH, en: MEMORY_EN }),
        'dsh-myxyz: global memory dictionaries',
      )
      ctx.slots.inject('settings.section', () => ctx.slots.register({
        name: 'settings.section',
        id: 'myxyz-memory',
        order: 12,
        label: () => t('nav'),
        locale: MEMORY_NS,
      }, GlobalMemorySection))
    }
// ------------------------------------------------- 设置 → 工作区（人格 / 经验 / 技能）

    /** 工作区页的字典命名空间。 */
    const WS_NS = 'myxyz.workspaces'

    /** 中文文案。 */
    const WS_ZH = {
      nav: '工作区',
      title: '工作区',
      intro: '每个工作区有自己的人格、经验库和技能。这些文件由 DSH 原生加载：AGENTS.md 进入系统提示，.dsh/skills 进入技能目录。只有本工作区能看到它们。',
      empty: '还没有已注册的工作区。先在侧边栏打开一个文件夹。',
      loading: '读取中…',
      refresh: '刷新',
      back: '返回列表',
      init: '一键初始化',
      persona: '人格',
      experience: '经验库',
      skills: '技能',
      noSkills: '还没有工作区技能',
      newSkill: '新建技能',
      skillName: '技能名（小写字母与连字符）',
      handoff: '生成交接',
      project: '项目名',
      save: '保存',
      cancel: '取消',
      saved: '已保存',
      created: '已创建：',
      failed: '操作失败',
      handoffs: '交接记录',
    }

    /** 英文文案。 */
    const WS_EN = {
      nav: 'Workspaces',
      title: 'Workspaces',
      intro: 'Every workspace keeps its own persona, experience log and skills. DeepSeek Harness loads them natively: AGENTS.md goes into the system prompt and .dsh/skills into the skill catalog. They apply to this folder only.',
      empty: 'No workspace registered yet. Open a folder in the sidebar first.',
      loading: 'Loading…',
      refresh: 'Refresh',
      back: 'Back',
      init: 'Initialize',
      persona: 'Persona',
      experience: 'Experience',
      skills: 'Skills',
      noSkills: 'No workspace skills yet',
      newSkill: 'New skill',
      skillName: 'skill-name (lowercase and dashes)',
      handoff: 'Create handoff',
      project: 'Project name',
      save: 'Save',
      cancel: 'Cancel',
      saved: 'Saved',
      created: 'Created: ',
      failed: 'Operation failed',
      handoffs: 'Handoffs',
    }

    /**
     * Settings → Workspaces: list every registered workspace, then edit its
     * persona, experience log, handoff notes and skills in place.
     * @param {{ t?: (key: string) => string }} props - Slot translation function.
     * @returns {object} Section element.
     */
    function WorkspacesSection(props) {
      const t = props !== undefined && props !== null && typeof props.t === 'function'
        ? props.t
        : (key) => WS_ZH[key] ?? key
      const [list, setList] = React.useState(null)
      const [failed, setFailed] = React.useState(false)
      const [current, setCurrent] = React.useState(null)
      const [detail, setDetail] = React.useState(null)
      const [editing, setEditing] = React.useState(null)
      const [draft, setDraft] = React.useState('')
      const [status, setStatus] = React.useState(null)
      const [busy, setBusy] = React.useState(false)
      const [skillName, setSkillName] = React.useState('')
      const [project, setProject] = React.useState('')

      /**
       * Reload the workspace list.
       * @returns {Promise<void>} Done.
       */
      async function loadList() {
        const result = await call('/workspaces')
        if (result !== null && Array.isArray(result.workspaces)) {
          setList(result.workspaces)
          setFailed(false)
        } else {
          setList([])
          setFailed(true)
        }
      }

      React.useEffect(() => { void loadList() }, [])

      /**
       * Open one workspace's detail panel.
       * @param {object} workspace - Row from the list.
       * @returns {Promise<void>} Done.
       */
      async function openWorkspace(workspace) {
        setCurrent(workspace)
        setEditing(null)
        setStatus(null)
        const result = await call('/workspaces?path=' + encodeURIComponent(workspace.path))
        setDetail(result !== null && result.ok ? result : null)
      }

      /**
       * Load one document into the editor. A missing file opens empty, so
       * saving it creates the file.
       * @param {string} file - Document name.
       * @returns {Promise<void>} Done.
       */
      async function openDoc(file) {
        if (current === null) return
        const result = await call('/workspaces?path=' + encodeURIComponent(current.path) + '&file=' + encodeURIComponent(file))
        setEditing(file)
        setDraft(result !== null && typeof result.content === 'string' ? result.content : '')
      }

      /**
       * Send one mutation and refresh the detail panel.
       * @param {object} body - Operation body, path is added here.
       * @returns {Promise<boolean>} Whether the host accepted it.
       */
      async function run(body) {
        if (current === null) return false
        setBusy(true)
        setStatus(null)
        try {
          const result = await call('/workspaces', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ ...body, path: current.path }),
          })
          if (result !== null && result.ok === true) {
            if (result.state !== undefined && result.state !== null) {
              setDetail(result.state)
              const created = result.state.created
              if (Array.isArray(created) && created.length > 0) {
                setStatus({ ok: true, text: t('created') + created.join(', ') })
              }
            }
            await loadList()
            return true
          }
          setStatus({ ok: false, text: result !== null && typeof result.reason === 'string' ? result.reason : t('failed') })
          return false
        } finally {
          setBusy(false)
        }
      }

      /**
       * Save the open document.
       * @returns {Promise<void>} Done.
       */
      async function save() {
        if (editing === null) return
        const ok = await run({ op: 'save', file: editing, content: draft })
        if (ok) {
          setStatus({ ok: true, text: t('saved') })
          setEditing(null)
        }
      }

      if (current !== null) {
        const skillRows = detail !== null && Array.isArray(detail.skills) ? detail.skills : []
        const handoffRows = detail !== null && Array.isArray(detail.handoffs) ? detail.handoffs : []
        return h('section', { className: 'dsh-gm-section' },
          h('div', { className: 'dsh-gm-head' },
            h('h2', { className: 'dsh-gm-title' }, current.title || current.path),
            h('p', { className: 'dsh-gm-intro' }, current.path)),
          h('div', { className: 'dsh-wb-tools' },
            h('button', {
              type: 'button',
              className: 'dsh-gm-btn secondary',
              onClick: () => { setCurrent(null); setDetail(null); setEditing(null); setStatus(null) },
            }, t('back')),
            h('button', {
              type: 'button',
              className: 'dsh-gm-btn',
              disabled: busy,
              onClick: () => { void run({ op: 'init' }) },
            }, t('init')),
            h('button', {
              type: 'button',
              className: 'dsh-gm-btn secondary',
              onClick: () => { void openWorkspace(current) },
            }, t('refresh'))),
          status !== null
            ? h('p', { className: status.ok ? 'dsh-gm-status' : 'dsh-gm-status error', role: 'status' }, status.text)
            : null,
          editing !== null
            ? h('div', { className: 'dsh-wb-editor' },
              h('div', { className: 'dsh-gm-group-hint' }, editing),
              h('textarea', {
                className: 'dsh-wb-code',
                value: draft,
                spellCheck: false,
                onChange: (event) => setDraft(event.target.value),
              }),
              h('div', { className: 'dsh-wb-tools' },
                h('button', {
                  type: 'button',
                  className: 'dsh-gm-btn',
                  disabled: busy,
                  onClick: () => { void save() },
                }, t('save')),
                h('button', {
                  type: 'button',
                  className: 'dsh-gm-btn secondary',
                  onClick: () => { setEditing(null) },
                }, t('cancel'))))
            : detail === null
              ? h('p', { className: 'dsh-gm-empty' }, t('loading'))
              : h(React.Fragment, null,
                h('div', { className: 'dsh-wb-tabs' },
                  h('button', {
                    type: 'button',
                    className: 'dsh-wb-tab',
                    onClick: () => { void openDoc('AGENTS.md') },
                  }, t('persona') + (detail.persona.exists ? ' ✓' : ' +')),
                  h('button', {
                    type: 'button',
                    className: 'dsh-wb-tab',
                    onClick: () => { void openDoc('经验库.md') },
                  }, t('experience') + (detail.experience.exists ? ' ✓' : ' +'))),
                h('div', { className: 'dsh-gm-group' },
                  h('div', { className: 'dsh-gm-group-head' },
                    h('h3', { className: 'dsh-gm-group-title' }, t('skills')),
                    h('span', { className: 'dsh-gm-group-hint' }, '.dsh/skills')),
                  skillRows.length === 0
                    ? h('p', { className: 'dsh-gm-empty' }, t('noSkills'))
                    : h('ul', { className: 'dsh-gm-list' }, skillRows.map((skill) => h('li', { key: skill.name, className: 'dsh-gm-row' },
                      h('span', { className: 'dsh-gm-text' }, skill.name + (skill.description === '' ? '' : ' — ' + skill.description))))),
                  h('div', { className: 'dsh-gm-add' },
                    h('input', {
                      className: 'dsh-gm-input',
                      placeholder: t('skillName'),
                      value: skillName,
                      onChange: (event) => setSkillName(event.target.value),
                    }),
                    h('button', {
                      type: 'button',
                      className: 'dsh-gm-btn',
                      disabled: busy || skillName.trim() === '',
                      onClick: () => { void run({ op: 'newskill', name: skillName.trim() }).then(() => setSkillName('')) },
                    }, t('newSkill')))),
                handoffRows.length > 0
                  ? h('div', { className: 'dsh-gm-group' },
                    h('div', { className: 'dsh-gm-group-head' },
                      h('h3', { className: 'dsh-gm-group-title' }, t('handoffs'))),
                    h('ul', { className: 'dsh-gm-list' }, handoffRows.map((row) => h('li', { key: row.name, className: 'dsh-gm-row' },
                      h('span', { className: 'dsh-gm-text' }, row.name)))))
                  : null,
                h('div', { className: 'dsh-gm-add' },
                  h('input', {
                    className: 'dsh-gm-input',
                    placeholder: t('project'),
                    value: project,
                    onChange: (event) => setProject(event.target.value),
                  }),
                  h('button', {
                    type: 'button',
                    className: 'dsh-gm-btn secondary',
                    disabled: busy || project.trim() === '',
                    onClick: () => { void run({ op: 'handoff', project: project.trim() }).then(() => setProject('')) },
                  }, t('handoff')))))
      }

      return h('section', { className: 'dsh-gm-section' },
        h('div', { className: 'dsh-gm-head' },
          h('h2', { className: 'dsh-gm-title' }, t('title')),
          h('p', { className: 'dsh-gm-intro' }, t('intro'))),
        list === null
          ? h('p', { className: 'dsh-gm-empty' }, t('loading'))
          : list.length === 0
            ? h('p', { className: 'dsh-gm-empty' }, failed ? t('failed') : t('empty'))
            : h('div', { className: 'dsh-wb-list' }, list.map((workspace) => h('div', {
              key: workspace.id,
              className: 'dsh-wb-row',
              role: 'button',
              tabIndex: 0,
              onClick: () => { void openWorkspace(workspace) },
              onKeyDown: (event) => { if (event.key === 'Enter') void openWorkspace(workspace) },
            },
            h('div', { className: 'dsh-wb-main' },
              h('span', { className: 'dsh-wb-name' }, workspace.title || workspace.path),
              h('span', { className: 'dsh-wb-path' }, workspace.path)),
            h('div', { className: 'dsh-wb-badges' },
              h('span', { className: 'dsh-wb-badge' + (workspace.hasPersona ? ' on' : '') }, t('persona')),
              h('span', { className: 'dsh-wb-badge' + (workspace.hasExperience ? ' on' : '') }, t('experience')),
              h('span', { className: 'dsh-wb-badge' + (workspace.skillCount > 0 ? ' on' : '') }, t('skills') + ' ' + workspace.skillCount))))),
        h('div', { className: 'dsh-wb-tools' },
          h('button', {
            type: 'button',
            className: 'dsh-gm-btn secondary',
            onClick: () => { void loadList() },
          }, t('refresh'))))
    }

    /**
     * Mount the workspace page in the Settings navigation.
     * @param {object} ctx - Client plugin context.
     * @returns {void}
     */
    function installWorkspaceSettings(ctx) {
      if (ctx === undefined || ctx === null || ctx.slots === undefined || ctx.locale === undefined) return
      const t = ctx.locale.bind(WS_NS)
      ctx.effect(
        () => ctx.locale.register(WS_NS, { zh: WS_ZH, en: WS_EN }),
        'dsh-myxyz: workspace dictionaries',
      )
      ctx.slots.inject('settings.section', () => ctx.slots.register({
        name: 'settings.section',
        id: 'workspaces',
        order: 13,
        label: () => t('nav'),
        locale: WS_NS,
      }, WorkspacesSection))
    }

    // ------------------------------------------------- 设置 → 本地视觉

    /** 本地视觉页的字典命名空间。 */
    const VISION_NS = 'myxyz.vision'

    /** 中文文案。 */
    const VISION_ZH = {
      nav: '本地视觉',
      title: '本地视觉',
      intro: 'vision_read 用本机模型读图，让纯文本模型也能看图、读截图、认界面。需要 llama.cpp 运行时和一份 Qwen3-VL 权重，共约 2.8 GB——它们不进插件包，在下面一键下载。',
      runtime: 'llama.cpp 运行时',
      model: '视觉模型（Qwen3-VL-4B）',
      ocr: 'OCR 引擎（可选，截图强烈建议）',
      ready: '已就绪',
      missing: '缺失',
      target: '本机平台',
      plan: '将下载',
      total: '合计',
      mmproj: '投影权重',
      source: '下载源',
      withOcr: '同时装 OCR（需本机有 Python 3）',
      install: '开始安装',
      installing: '安装中…',
      cancel: '取消安装',
      redownload: '重新下载（覆盖已有文件）',
      refresh: '重新检查',
      warnSize: '模型约 2.8 GB，按 10 MB/s 估算需 5 分钟左右；下载支持断点续传，中断后再点「开始安装」会接着下。',
      unsupported: '这个平台没有对应的 llama.cpp 预编译包，一键安装不可用。可以用下面的提示词让 AI 帮你从源码构建，或自行放置文件后点「重新检查」。',
      phaseStart: '准备中',
      phaseRuntime: '下载运行时',
      phaseModel: '下载模型',
      phaseOcr: '配置 OCR',
      phaseDone: '已完成',
      phaseFailed: '失败',
      phaseCancelled: '已取消',
      speed: '速度',
      eta: '剩余',
      log: '日志',
      agentRoute: '或：把安装提示发给 AI，让它在会话里装',
      copy: '复制安装提示',
      copied: '已复制，粘贴到任意会话即可。',
      copyFailed: '复制失败，请手动选中下面的文字。',
      prompt: '安装提示',
      root: '安装目录',
      done: '本地视觉已就绪。现在可以在任意会话里用 vision_read 读图；纯文字截图用 mode=ocr 最准。',
      ocrSkipped: 'OCR 没装上（不影响读图，ocr 模式会自动回退到视觉模型）。',
    }

    /** 英文文案。 */
    const VISION_EN = {
      nav: 'Local vision',
      title: 'Local vision',
      intro: 'vision_read reads images with a model on this machine, so a text-only model can still see photos, screenshots and interfaces. It needs a llama.cpp runtime and a Qwen3-VL checkpoint, about 2.8 GB together. Neither ships in the plugin; download them below.',
      runtime: 'llama.cpp runtime',
      model: 'Vision model (Qwen3-VL-4B)',
      ocr: 'OCR engine (optional, recommended for screenshots)',
      ready: 'Ready',
      missing: 'Missing',
      target: 'This machine',
      plan: 'Will download',
      total: 'Total',
      mmproj: 'Projector',
      source: 'Mirror',
      withOcr: 'Also install OCR (needs Python 3 on this machine)',
      install: 'Install',
      installing: 'Installing…',
      cancel: 'Cancel',
      redownload: 'Download again (overwrite existing files)',
      refresh: 'Re-check',
      warnSize: 'The model is about 2.8 GB, roughly 5 minutes at 10 MB/s. Downloads resume, so pressing Install again after an interruption continues where it stopped.',
      unsupported: 'There is no prebuilt llama.cpp package for this platform, so one-click install is unavailable. Use the prompt below to have an agent build it, or place the files yourself and press Re-check.',
      phaseStart: 'Preparing',
      phaseRuntime: 'Downloading runtime',
      phaseModel: 'Downloading model',
      phaseOcr: 'Setting up OCR',
      phaseDone: 'Done',
      phaseFailed: 'Failed',
      phaseCancelled: 'Cancelled',
      speed: 'Speed',
      eta: 'Left',
      log: 'Log',
      agentRoute: 'Or: send the setup prompt to an agent and let it install in a session',
      copy: 'Copy setup prompt',
      copied: 'Copied. Paste it into any session.',
      copyFailed: 'Copy failed — select the text below manually.',
      prompt: 'Setup prompt',
      root: 'Install directory',
      done: 'Local vision is ready. Use vision_read in any session; mode=ocr is the most accurate for text-heavy screenshots.',
      ocrSkipped: 'OCR did not install (image reading still works; ocr mode falls back to the vision model).',
    }

    /**
     * Human-readable byte count. Sub-megabyte values are shown in KB, because
     * mirror speeds routinely land there and `0.0 MB` hides the comparison.
     * @param {number} bytes - Byte count.
     * @returns {string} Formatted size, or an em dash for zero/unknown.
     */
    function fmtBytes(bytes) {
      const n = Number(bytes)
      if (!Number.isFinite(n) || n <= 0) return '—'
      const kb = n / 1024
      if (kb < 1024) return `${Math.round(kb)} KB`
      const mb = kb / 1024
      if (mb < 1024) return `${mb.toFixed(mb < 10 ? 1 : 0)} MB`
      return `${(mb / 1024).toFixed(2)} GB`
    }

    /**
     * Human-readable seconds.
     * @param {number | null} seconds - Duration.
     * @returns {string} `42s`, `3m 10s`, `1h 05m`, or an em dash.
     */
    function fmtEta(seconds) {
      const s = Number(seconds)
      if (!Number.isFinite(s) || s <= 0) return '—'
      if (s < 60) return `${Math.round(s)}s`
      const m = Math.floor(s / 60)
      if (m < 60) return `${m}m ${String(Math.round(s % 60)).padStart(2, '0')}s`
      return `${Math.floor(m / 60)}h ${String(m % 60).padStart(2, '0')}m`
    }

    /** Remembered across renders: was an install running on the previous poll? */
    let visionWasRunning = false

    /**
     * Settings → Local vision: readiness checks, a one-click installer with live
     * progress, and a copy-paste prompt as the fallback path.
     * @param {{ t?: (key: string) => string }} props - Slot translation function.
     * @returns {object} Section element.
     */
    function VisionSection(props) {
      const t = props !== undefined && props !== null && typeof props.t === 'function'
        ? props.t
        : (key) => VISION_ZH[key] ?? key
      const [status, setStatus] = React.useState(null)
      const [plan, setPlan] = React.useState(null)
      const [prog, setProg] = React.useState(null)
      const [mmproj, setMmproj] = React.useState('q8')
      const [source, setSource] = React.useState(LANG === 'zh' ? 'modelscope' : 'hf')
      const [withOcr, setWithOcr] = React.useState(true)
      const [force, setForce] = React.useState(false)
      const [showPrompt, setShowPrompt] = React.useState(false)
      const [note, setNote] = React.useState(null)

      /**
       * Re-read readiness from the host.
       * @returns {Promise<void>} Done.
       */
      async function loadStatus() {
        const result = await call('/vision')
        if (result !== null && result.ok) setStatus(result)
      }

      React.useEffect(() => { void loadStatus() }, [])

      /**
       * Re-read the download plan; it changes with the mirror and projector choice.
       * @returns {Promise<void>} Done.
       */
      async function loadPlan() {
        const result = await call(`/vision/plan?source=${encodeURIComponent(source)}&mmproj=${encodeURIComponent(mmproj)}`)
        if (result !== null && result.ok) setPlan(result)
      }

      React.useEffect(() => { void loadPlan() }, [source, mmproj])

      // Poll progress. One local request every 1.5s is cheap, and it keeps the
      // page correct after a reload in the middle of a long download.
      React.useEffect(() => {
        let timer = 0
        let alive = true
        /**
         * Fetch progress once and reschedule.
         * @returns {Promise<void>} Done.
         */
        async function tick() {
          const result = await call('/vision/progress')
          if (!alive) return
          if (result !== null && result.ok) {
            setProg(result)
            if (result.running && !visionWasRunning) visionWasRunning = true
            if (!result.running && visionWasRunning) {
              visionWasRunning = false
              void loadStatus()
              void loadPlan()
            }
          }
          timer = window.setTimeout(() => { void tick() }, 1500)
        }
        void tick()
        return () => { alive = false; window.clearTimeout(timer) }
      }, [])

      const running = prog !== null && prog.running === true
      const phase = prog === null ? 'idle' : String(prog.phase ?? 'idle')
      const found = status !== null && status.found !== undefined ? status.found : {}
      const ready = status !== null && status.ready === true
      const supported = plan === null || plan.supported !== false

      /**
       * Start an install.
       * @returns {Promise<void>} Done.
       */
      async function start() {
        setNote(null)
        const result = await call('/vision/install', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ runtime: true, model: true, ocr: withOcr, mmproj, source, force }),
        })
        if (result === null || result.ok !== true) {
          setNote({ ok: false, text: result !== null && typeof result.reason === 'string' ? result.reason : 'install refused' })
        }
      }

      /**
       * Cancel the running install.
       * @returns {Promise<void>} Done.
       */
      async function cancel() {
        await call('/vision/cancel', { method: 'POST' })
      }

      /**
       * Copy the agent-facing setup prompt.
       * @returns {Promise<void>} Done.
       */
      async function copyPrompt() {
        const text = status === null ? '' : (LANG === 'zh' ? status.promptZh : status.promptEn)
        try {
          await navigator.clipboard.writeText(text)
          setNote({ ok: true, text: t('copied') })
        } catch {
          setNote({ ok: false, text: t('copyFailed') })
        }
      }

      /**
       * One readiness row.
       * @param {string} label - What is being checked.
       * @param {boolean} ok - Whether it was found.
       * @returns {object} Row element.
       */
      function check(label, ok) {
        return h('div', { className: 'dsh-wb-check' },
          h('span', { className: ok ? 'ok' : 'no' }, ok ? '✓' : '✗'),
          h('span', { style: { flex: 1 } }, label),
          h('span', { className: 'dsh-gm-group-hint' }, ok ? t('ready') : t('missing')))
      }

      const promptText = status === null ? '' : (LANG === 'zh' ? status.promptZh : status.promptEn)
      const barPct = prog === null ? 0 : Math.max(0, Math.min(100, Number(prog.percent) || 0))
      const indeterminate = running && barPct <= 0

      return h('section', { className: 'dsh-gm-section' },
        h('div', { className: 'dsh-gm-head' },
          h('h2', { className: 'dsh-gm-title' }, t('title')),
          h('p', { className: 'dsh-gm-intro' }, t('intro'))),

        status === null
          ? h('p', { className: 'dsh-gm-empty' }, t('loading') ?? '…')
          : h(React.Fragment, null,

            h('div', { className: 'dsh-gm-group' },
              check(t('runtime'), found.hasServer === true),
              check(t('model'), found.hasModel === true && found.hasProjector === true),
              check(t('ocr'), status.ocrReady === true),
              h('p', { className: 'dsh-gm-note' }, `${t('root')}: ${status.paths?.root ?? '—'}`),
              h('p', { className: 'dsh-gm-note' }, `${t('target')}: ${plan?.target?.label ?? status.platform ?? '—'}`)),

            ready
              ? h('p', { className: 'dsh-gm-status' }, t('done'))
              : null,

            // Progress panel: shown while running, and kept after the end so the
            // user can read what happened.
            prog !== null && phase !== 'idle'
              ? h('div', { className: 'dsh-gm-group' },
                h('div', { className: 'dsh-gm-group-head' },
                  h('span', {
                    className: 'dsh-wb-phase' + (phase === 'done' ? ' done' : '')
                      + (phase === 'failed' || phase === 'cancelled' ? ' failed' : ''),
                  }, t('phase' + phase.charAt(0).toUpperCase() + phase.slice(1)) || phase),
                  h('span', { className: 'dsh-gm-group-hint', style: { flex: 1 } }, prog.step ?? '')),
                h('div', { className: 'dsh-wb-bar' },
                  h('div', {
                    className: 'dsh-wb-bar-fill' + (indeterminate ? ' indeterminate' : ''),
                    style: { width: `${barPct}%` },
                  })),
                h('div', { className: 'dsh-wb-metrics' },
                  h('span', null, `${barPct}%`),
                  h('span', null, `${fmtBytes(prog.bytesDone)} / ${fmtBytes(prog.bytesTotal)}`),
                  h('span', null, `${t('speed')} ${fmtBytes(prog.speedBps)}/s`),
                  h('span', null, `${t('eta')} ${fmtEta(prog.etaSeconds)}`)),
                prog.error
                  ? h('p', { className: 'dsh-gm-status error' }, String(prog.error))
                  : null,
                Array.isArray(prog.log) && prog.log.length > 0
                  ? h('pre', { className: 'dsh-wb-log' }, prog.log.join('\n'))
                  : null,
                running
                  ? h('div', { className: 'dsh-wb-tools' },
                    h('button', { type: 'button', className: 'dsh-gm-btn secondary', onClick: () => { void cancel() } }, t('cancel')))
                  : null)
              : null,

            // Install controls: hidden while running, and only offered when this
            // platform has a prebuilt runtime to fetch.
            !running && supported
              ? h('div', { className: 'dsh-gm-group' },
                h('div', { className: 'dsh-gm-group-head' },
                  h('h3', { className: 'dsh-gm-group-title' }, t('plan'))),
                plan === null
                  ? h('p', { className: 'dsh-gm-empty' }, '…')
                  : h(React.Fragment, null,
                    h('div', { className: 'dsh-wb-plan' },
                      plan.items.map((item) => h('div', { key: item.label, className: 'dsh-wb-plan-row' },
                        h('span', { className: 'dsh-wb-plan-name' }, item.label),
                        h('span', { className: 'dsh-wb-plan-size' }, fmtBytes(item.bytes))))),
                    h('div', { className: 'dsh-wb-plan-total' },
                      h('span', null, t('total')),
                      h('b', null, plan.totalLabel)),
                    h('div', { className: 'dsh-wb-opts' },
                      h('label', { className: 'dsh-wb-opt' },
                        h('span', null, t('mmproj')),
                        h('select', {
                          value: mmproj,
                          onChange: (event) => setMmproj(event.target.value),
                        },
                        h('option', { value: 'q8' }, 'Q8_0 · 433 MB'),
                        h('option', { value: 'f16' }, 'F16 · 797 MB'))),
                      h('label', { className: 'dsh-wb-opt' },
                        h('span', null, t('source')),
                        h('select', {
                          value: source,
                          onChange: (event) => setSource(event.target.value),
                        },
                        h('option', { value: 'modelscope' }, 'ModelScope'),
                        h('option', { value: 'hf' }, 'Hugging Face'),
                        h('option', { value: 'hf-mirror' }, 'hf-mirror.com'))),
                      h('label', { className: 'dsh-wb-opt' },
                        h('input', {
                          type: 'checkbox',
                          checked: withOcr,
                          onChange: (event) => setWithOcr(event.target.checked),
                        }),
                        h('span', null, t('withOcr')))),
                    h('p', { className: 'dsh-wb-warn' }, t('warnSize')),
                    h('div', { className: 'dsh-wb-tools' },
                      h('button', {
                        type: 'button',
                        className: 'dsh-gm-btn',
                        onClick: () => { void start() },
                      }, ready ? t('redownload') : t('install')),
                      h('button', {
                        type: 'button',
                        className: 'dsh-gm-btn secondary',
                        onClick: () => { void loadStatus(); void loadPlan() },
                      }, t('refresh')))))
              : null,

            !supported
              ? h('p', { className: 'dsh-wb-warn' }, t('unsupported'))
              : null,

            note !== null
              ? h('p', { className: note.ok ? 'dsh-gm-status' : 'dsh-gm-status error', role: 'status' }, note.text)
              : null,

            h('button', {
              type: 'button',
              className: 'dsh-wb-toggle',
              onClick: () => setShowPrompt(!showPrompt),
            }, (showPrompt ? '− ' : '+ ') + t('agentRoute')),

            showPrompt
              ? h('div', { className: 'dsh-gm-group' },
                h('div', { className: 'dsh-gm-group-head' },
                  h('h3', { className: 'dsh-gm-group-title' }, t('prompt'))),
                h('textarea', { className: 'dsh-wb-prompt', readOnly: true, value: promptText }),
                h('div', { className: 'dsh-wb-tools' },
                  h('button', {
                    type: 'button',
                    className: 'dsh-gm-btn secondary',
                    disabled: promptText === '',
                    onClick: () => { void copyPrompt() },
                  }, t('copy'))))
              : null))
    }

    /**
     * Mount the local-vision page in the Settings navigation.
     * @param {object} ctx - Client plugin context.
     * @returns {void}
     */
    function installVisionSettings(ctx) {
      if (ctx === undefined || ctx === null || ctx.slots === undefined || ctx.locale === undefined) return
      const t = ctx.locale.bind(VISION_NS)
      ctx.effect(
        () => ctx.locale.register(VISION_NS, { zh: VISION_ZH, en: VISION_EN }),
        'dsh-myxyz: vision dictionaries',
      )
      ctx.slots.inject('settings.section', () => ctx.slots.register({
        name: 'settings.section',
        id: 'local-vision',
        order: 14,
        label: () => t('nav'),
        locale: VISION_NS,
      }, VisionSection))
    }
    /**
     * 启动：样式 + 账号菜单入口 + （可选）结构探针。
     * @returns {() => void} 清理函数。
     */
    function start() {
      const disposers = [installStyle(), startMenuEntry()]
      let disposed = false
      void (async () => {
        const flag = await call('/probe')
        if (disposed || flag === null) return
        const run = Number(flag.run) || 0
        if (run <= 0) return
        let last = 0
        try { last = Number(localStorage.getItem(PROBE_KEY)) || 0 } catch { /* 存储不可用时每次都跑 */ }
        if (last >= run) return
        try { localStorage.setItem(PROBE_KEY, String(run)) } catch { /* 忽略 */ }
        await probeMenu()
      })()
      return () => {
        disposed = true
        for (const dispose of disposers) dispose()
      }
    }



    // ===========================================================================
    // 声音提醒 —— 合并自 dsh-notify-sound-plus v2.1.0（MIT，作者 SciF-Lin）
    //
    // 原插件是独立安装的；本插件把它的行为整体并了进来，
    // 之后从插件市场删掉原插件即可，行为不变。
    //
    // 客户端职责（判定全在宿主，见 lib/notify-sound.js）：
    //   ① 轮询 /dsh-notify/state，宿主说该提示（sound != 'none'）就合成/播放那个声音；
    //   ② 宿主说 notify=true 时弹系统通知；
    //   ③ 在「设置 → 通用」放一行「声音提醒」（模式下拉 + 试听 + 齿轮进完整设置）。
    //
    // 唯一改动：不再注册对话输入框左下角的静音喇叭（用户 2026-11-29 要求不显示）。
    // ===========================================================================
    function createNotifySound(require) {

    var module = { exports: {} }
    var exports = module.exports
    var React = require('react')
    var h = React.createElement

    var ROUTE = '/dsh-notify'
    var POLL_MS = 900
    // Slot id is ours, not the upstream plugin's, so registering this bundle never
    // collides with a still-installed dsh-notify-sound-plus. Both would then draw
    // a sound row in General settings, which is why the README asks you to
    // disable the standalone plugin rather than run two copies.
    var PLUGIN_ID = 'dsh-myxyz-notify'
    // Attribution kept on purpose: the settings panel links to the original author.
    var REPO_URL = 'https://github.com/SciF-Lin/dsh-notify-sound-plus'

    // ============================================== 官方图标（路径内联，零依赖）
    // 为什么内联而不是 require 官方 ui-primitives 的图标组件：
    // 一是 primitives 在真实宿主里并不总能解析到（拿不到就只能画个文字符号，
    // 齿轮变成 ⚙ 字形，和官方完全不是一回事）；二是即便拿得到，图标组件的
    // 解析结果也会随宿主版本漂移。直接内联官方 artwork 的 path，任何宿主、
    // 任何版本画出来都完全一致。
    //
    // 数据来源：@deepseek-ai/dsh-client-ui-primitives 的 *OutlineArtwork
    //   · viewBox 一律 "0 0 16 16"，path 只带 stroke="currentColor"
    //   · 笔画宽度：Regular = 1，Medium = ICON_MEDIUM_STROKE = 1.3
    var ICON_PATHS = {
      // IconSettingsOutlineArtwork（齿轮；Medium 1.3px，与侧边栏「通用设置」同一个）
      settings: [
        { d: 'M8 9.75012C8.9665 9.75012 9.75 8.96662 9.75 8.00012C9.75 7.03362 8.9665 6.25012 8 6.25012C7.0335 6.25012 6.25 7.03362 6.25 8.00012C6.25 8.96662 7.0335 9.75012 8 9.75012Z' },
        { d: 'M13.0107 7.79377C12.9505 7.89401 12.9205 7.94413 12.9205 7.99951C12.9205 8.0549 12.9505 8.10502 13.0106 8.20528L13.9849 9.83006C14.045 9.93029 14.0751 9.9804 14.0751 10.0358C14.0751 10.0911 14.045 10.1413 13.9849 10.2415L13.0037 11.8777C12.9468 11.9726 12.9184 12.0201 12.8725 12.0461C12.8267 12.072 12.7713 12.072 12.6607 12.072H10.6704C10.5598 12.072 10.5045 12.072 10.4586 12.098C10.4128 12.1239 10.3843 12.1714 10.3274 12.2662L9.33825 13.9142C9.28133 14.009 9.25287 14.0564 9.20703 14.0823C9.16118 14.1083 9.10588 14.1083 8.99529 14.1083H7.00486C6.89426 14.1083 6.83896 14.1083 6.79312 14.0823C6.74727 14.0564 6.71881 14.009 6.6619 13.9142L5.67273 12.2662C5.61581 12.1714 5.58735 12.1239 5.54151 12.098C5.49566 12.072 5.44036 12.072 5.32977 12.072H3.33945C3.2288 12.072 3.17347 12.072 3.12761 12.0461C3.08176 12.0201 3.0533 11.9726 2.9964 11.8777L2.0152 10.2415C1.9551 10.1413 1.92505 10.0911 1.92505 10.0358C1.92505 9.9804 1.9551 9.93029 2.0152 9.83006L2.98951 8.20528C3.04963 8.10502 3.07969 8.0549 3.07969 7.99951C3.07968 7.94413 3.04961 7.89401 2.98946 7.79377L2.01529 6.17011C1.95514 6.06987 1.92507 6.01975 1.92507 5.96437C1.92506 5.90899 1.95512 5.85886 2.01524 5.7586L2.9964 4.1224C3.0533 4.0275 3.08176 3.98005 3.12761 3.95408C3.17347 3.92811 3.2288 3.92811 3.33945 3.92811H5.32977C5.44036 3.92811 5.49566 3.92811 5.54151 3.90216C5.58735 3.87621 5.61581 3.82879 5.67273 3.73397L6.6619 2.08599C6.71881 1.99116 6.74727 1.94375 6.79312 1.9178C6.83896 1.89185 6.89426 1.89185 7.00486 1.89185H8.99529C9.10588 1.89185 9.16118 1.89185 9.20703 1.9178C9.25287 1.94375 9.28133 1.99116 9.33825 2.08599L10.3274 3.73397C10.3843 3.82879 10.4128 3.87621 10.4586 3.90216C10.5045 3.92811 10.5598 3.92811 10.6704 3.92811H12.6607C12.7713 3.92811 12.8267 3.92811 12.8725 3.95408C12.9184 3.98005 12.9468 4.0275 13.0037 4.1224L13.9849 5.7586C14.045 5.85886 14.0751 5.90899 14.0751 5.96437C14.0751 6.01975 14.045 6.06987 13.9849 6.17011L13.0107 7.79377Z', miterlimit: 10 },
      ],
      // IconPlayOutlineArtwork（试听）
      play: [
        { d: 'M8 14.5C11.5899 14.5 14.5 11.5899 14.5 8C14.5 4.41015 11.5899 1.5 8 1.5C4.41015 1.5 1.5 4.41015 1.5 8C1.5 11.5899 4.41015 14.5 8 14.5Z' },
        { d: 'M10.3329 7.91346C10.3996 7.95195 10.3996 8.04818 10.3329 8.08667L6.78304 10.1362C6.71638 10.1747 6.63304 10.1266 6.63304 10.0496L6.63304 5.95055C6.63304 5.87357 6.71638 5.82546 6.78304 5.86395L10.3329 7.91346Z' },
      ],
      // IconChevronDownOutlineArtwork（下拉箭头）
      chevronDown: [
        { d: 'M4 6L7.29289 9.29289C7.68342 9.68342 8.31658 9.68342 8.70711 9.29289L12 6' },
      ],
      // IconCloseOutlineArtwork（关闭）
      close: [
        { d: 'M2.5 2.5L13.5 13.5' },
        { d: 'M13.5 2.5L2.5 13.5' },
      ],
      // IconCheckOutlineArtwork（下拉里选中项右侧的勾）
      check: [
        { d: 'M2.25 8.5L5.49732 11.7473C5.90519 12.1552 6.57263 12.1344 6.95426 11.7018L13.75 4' },
      ],
    }
    var ICON_MEDIUM_STROKE = 1.3

    /** 渲染一个官方轮廓图标。size 默认 16（官方 artwork 的原生尺寸）。 */
    function SvgIcon(props) {
      var paths = ICON_PATHS[props.name] || []
      var size = props.size || 16
      var kids = []
      for (var i = 0; i < paths.length; i++) {
        kids.push(h('path', {
          key: i,
          d: paths[i].d,
          stroke: 'currentColor',
          strokeMiterlimit: paths[i].miterlimit,
        }))
      }
      return h('svg', {
        className: props.className,
        width: size,
        height: size,
        viewBox: '0 0 16 16',
        fill: 'none',
        xmlns: 'http://www.w3.org/2000/svg',
        'aria-hidden': 'true',
        focusable: 'false',
        strokeWidth: props.strokeWidth || ICON_MEDIUM_STROKE,
      }, kids)
    }

    // ============================================================ 合成音色表
    // 每个音符 { f: 频率Hz, t: 起始秒, d: 持续秒, p: 峰值, w: 波形 }
    //
    // 四种默认音刻意在**四个维度上同时拉开**，而不是只换几个音高 —— 只换音高
    // 最容易听混（旧版 done 与 error 都是「下行双音 + 正弦」，实际很难分辨）：
    //
    //   事件     音区        音色      走向        节奏/长短
    //   完成    很高(G6)    正弦      单响        一击 + 长余韵
    //   提问    中高        三角      上行        两音
    //   授权    中          方波      同音重复    三等距短脉冲
    //   出错    偏低        锯齿      下行        两音 + 长尾
    //
    // 音区错开约一个八度，音色四种全不同，节奏型互不重复 —— 任一听觉维度都能区分。
    // 频率都留在 260Hz 以上，笔记本小喇叭也能放出低频段那两声。
    var TONES = {
      // 完成：很高音区的单响铃（和弦同时发声）+ 泛音，最长余韵，全程只有一个起音
      // 基频取 C6 而不是更高的音，避免这个最常触发的事件听起来刺耳
      'default:done': [
        { f: 1046.5, t: 0.0, d: 0.9, p: 0.4, w: 'sine' },
        { f: 1567.98, t: 0.0, d: 0.6, p: 0.14, w: 'sine' },
        { f: 2093.0, t: 0.0, d: 0.4, p: 0.07, w: 'sine' },
      ],
      // 提问：中高音区两音上行（三角波），像把尾音抬起来的问句
      'default:question': [
        { f: 880.0, t: 0.0, d: 0.12, p: 0.4, w: 'triangle' },
        { f: 1318.51, t: 0.14, d: 0.5, p: 0.42, w: 'triangle' },
      ],
      // 授权：中音区同一个音连敲三下（方波），靠节奏而不是音高辨认
      'default:approval': [
        { f: 587.33, t: 0.0, d: 0.08, p: 0.4, w: 'square' },
        { f: 587.33, t: 0.15, d: 0.08, p: 0.4, w: 'square' },
        { f: 587.33, t: 0.3, d: 0.08, p: 0.4, w: 'square' },
      ],
      // 出错：偏低音区下行长音（锯齿波），唯一带粗糙感的负向音色
      'default:error': [
        { f: 466.16, t: 0.0, d: 0.22, p: 0.32, w: 'sawtooth' },
        { f: 349.23, t: 0.2, d: 0.75, p: 0.36, w: 'sawtooth' },
      ],
      'preset:chime': [
        { f: 1567.98, t: 0.0, d: 0.22, p: 0.46, w: 'sine' },
        { f: 1046.5, t: 0.13, d: 0.6, p: 0.44, w: 'sine' },
      ],
      'preset:bell': [
        { f: 1760.0, t: 0.0, d: 0.5, p: 0.38, w: 'sine' },
        { f: 2637.02, t: 0.01, d: 0.34, p: 0.2, w: 'sine' },
        { f: 1318.51, t: 0.02, d: 0.7, p: 0.16, w: 'sine' },
      ],
      'preset:soft': [
        { f: 659.25, t: 0.0, d: 0.3, p: 0.26, w: 'sine' },
        { f: 987.77, t: 0.2, d: 0.55, p: 0.24, w: 'sine' },
      ],
      'preset:alert': [
        { f: 987.77, t: 0.0, d: 0.12, p: 0.42, w: 'square' },
        { f: 987.77, t: 0.2, d: 0.12, p: 0.42, w: 'square' },
        { f: 987.77, t: 0.4, d: 0.2, p: 0.42, w: 'square' },
      ],
      // 水滴：极短的高音一点，几乎不占时间
      'preset:drop': [
        { f: 2093.0, t: 0.0, d: 0.07, p: 0.4, w: 'sine' },
        { f: 1567.98, t: 0.05, d: 0.18, p: 0.22, w: 'sine' },
      ],
      // 叩门：低音区两记短促叩击
      'preset:knock': [
        { f: 261.63, t: 0.0, d: 0.09, p: 0.44, w: 'triangle' },
        { f: 261.63, t: 0.17, d: 0.09, p: 0.44, w: 'triangle' },
      ],
      // 上扬：四音快速上行，收在长音上
      'preset:rise': [
        { f: 523.25, t: 0.0, d: 0.09, p: 0.32, w: 'triangle' },
        { f: 659.25, t: 0.08, d: 0.09, p: 0.34, w: 'triangle' },
        { f: 783.99, t: 0.16, d: 0.09, p: 0.36, w: 'triangle' },
        { f: 1046.5, t: 0.24, d: 0.42, p: 0.38, w: 'triangle' },
      ],
      // 低鸣：单声低沉长音，最不打扰的一种
      'preset:hum': [
        { f: 261.63, t: 0.0, d: 0.85, p: 0.3, w: 'sine' },
        { f: 523.25, t: 0.0, d: 0.5, p: 0.1, w: 'sine' },
      ],
    }

    var EVENT_META = [
      { kind: 'done', label: '任务完成' },
      { kind: 'question', label: '需要回答' },
      { kind: 'approval', label: '需要授权' },
      { kind: 'error', label: '运行出错' },
    ]

    // ================================================================ 样式
    var CSS = [
      '.dshns-row{border-bottom:.5px solid var(--dsw-alias-border-l2);padding:16px 0;display:flex;flex-direction:column;gap:10px}',
      '.dshns-head{display:flex;align-items:center;gap:8px;flex-wrap:wrap}',
      '.dshns-title{color:var(--dsw-alias-label-primary);font-size:14px;line-height:22px;flex:1;min-width:120px}',
      // 标题前的喇叭符号：作为一个独立 span，既不进可读文本（aria-hidden），
      // 也不影响断言/搜索标题文字。
      '.dshns-titleIcon{display:inline-block;vertical-align:-2px;margin-right:6px}',
      '.dshns-mode{flex:none}',
      '.dshns-btn{border:none;border-radius:var(--dsw-radius-md);background:var(--dsw-alias-bg-module-platform);color:var(--dsw-alias-label-primary);font:inherit;font-size:13px;padding:6px 12px;cursor:pointer;display:inline-flex;align-items:center;gap:6px}',
      '.dshns-btn:hover{background:var(--dsw-alias-interactive-bg-hover)}',
      '.dshns-btn:disabled{opacity:.5;cursor:default}',
      // —— 下拉：外观逐条对齐官方 Menu.module.css ——
      '.dshns-dd{position:relative;display:inline-flex;flex:none}',
      '.dshns-ddTrigger{display:inline-flex;align-items:center;justify-content:space-between;gap:6px;min-width:112px;height:28px;padding:0 6px 0 10px;border:none;border-radius:var(--dsw-radius-sm);background:var(--dsw-alias-bg-module-platform);color:var(--dsw-alias-label-primary);font:inherit;font-size:13px;line-height:20px;cursor:pointer}',
      '.dshns-ddTrigger:hover:not(:disabled){background:var(--dsw-alias-interactive-bg-hover)}',
      '.dshns-ddTrigger:disabled{opacity:.4;cursor:not-allowed}',
      '.dshns-ddLabel{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;text-align:left}',
      '.dshns-ddCard{box-sizing:border-box;position:absolute;top:calc(100% + 4px);right:0;z-index:100;display:flex;flex-direction:column;padding:4px;min-width:144px;max-width:360px;border-radius:var(--dsw-radius-lg);background:var(--dsw-menu-surface-fill,var(--dsw-alias-bg-overlay));backdrop-filter:var(--dsw-menu-backdrop-filter);box-shadow:var(--dsw-elevation-prominent);--dsw-elevation-stroke-color:var(--dsw-alias-border-l1);--dsh-scrollbar-thumb:var(--dsw-alias-scrollbar-bg-l2);--dsh-scrollbar-thumb-hover:var(--dsw-alias-scrollbar-hover-l2)}',
      '.dshns-ddItem{display:flex;align-items:center;gap:6px;width:100%;min-height:34px;padding:6px 8px;border:none;border-radius:var(--dsw-radius-md);background:transparent;cursor:pointer;font:inherit;font-size:13px;line-height:20px;color:var(--dsw-alias-label-primary);text-align:left}',
      '.dshns-ddItem:hover{background:var(--dsw-alias-interactive-bg-hover)}',
      '.dshns-ddItemLabel{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}',
      '.dshns-ddCheck{flex:none;color:var(--dsw-alias-label-primary)}',
      // —— 开关：尺寸与配色照抄官方 Switch.module.css ——
      '.dshns-switch{box-sizing:border-box;position:relative;flex:0 0 auto;width:36px;height:20px;padding:2px;border:0;border-radius:999px;background:var(--dsw-alias-border-l3);cursor:pointer}',
      '.dshns-switch[aria-checked="true"]{background:var(--dsw-alias-brand-primary)}',
      '.dshns-switch:disabled{cursor:default;opacity:.5}',
      '.dshns-switch:focus-visible{outline:2px solid var(--dsw-alias-state-business-primary);outline-offset:2px}',
      '.dshns-thumb{display:block;width:16px;height:16px;border-radius:50%;background:var(--dsw-alias-label-primary-foreground);transition:transform 120ms ease}',
      '.dshns-switch[aria-checked="false"] .dshns-thumb{background:var(--dsw-alias-switch-thumb)}',
      '.dshns-switch[aria-checked="true"] .dshns-thumb{transform:translateX(16px)}',
      '.dshns-chk{display:inline-flex;align-items:center;gap:5px;color:var(--dsw-alias-label-secondary);font-size:12px;cursor:pointer;flex:none}',
      '.dshns-hint{color:var(--dsw-alias-label-secondary);font-size:12px;line-height:18px}',
      // 图标动作按钮（播放 / 齿轮）：28×28 方形，安静色，hover 转主色 + 浅底
      '.dshns-iconbtn{display:inline-flex;align-items:center;justify-content:center;width:28px;height:28px;padding:0;flex:none;border:none;border-radius:var(--dsw-radius-sm);background:transparent;color:var(--dsw-alias-label-secondary);cursor:pointer}',
      '.dshns-iconbtn:hover:not(:disabled){background:var(--dsw-alias-interactive-bg-hover);color:var(--dsw-alias-label-primary)}',
      '.dshns-iconbtn:disabled{opacity:.4;cursor:not-allowed}',
      '.dshns-vol{display:flex;align-items:center;gap:10px}',
      '.dshns-vol>input{flex:1;max-width:240px}',
      '.dshns-range{flex:1;max-width:200px}',
      '.dshns-volv{color:var(--dsw-alias-label-secondary);font-size:12px;width:36px;text-align:right;flex:none}',
      '.dshns-customs{display:flex;flex-direction:column;gap:4px}',
      '.dshns-custom{display:flex;align-items:center;gap:8px;font-size:12px;color:var(--dsw-alias-label-secondary)}',
      '.dshns-customname{flex:1;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;max-width:240px}',
      '.dshns-x{border:none;background:transparent;color:var(--dsw-alias-state-error-primary);font:inherit;font-size:12px;cursor:pointer;padding:2px 6px}',
      '.dshns-msg{font-size:12px;color:var(--dsw-alias-state-warn-primary)}',
      // 独立设置界面：尺寸与样式**逐条对齐官方设置面板**
      // （见 ui-settings-general 的 .panel / .overlay / .mask：
      //   overlay fixed inset 0 + z-index 1000 + 居中 + 24px 边距；
      //   panel 800×800（高度随视口收缩）、radius-panel、bg-layer-2、elevation-prominent）
      '.dshns-panel{display:flex;flex-direction:column;gap:0;width:100%}',
      // 分组标题：与官方设置页一致的弱化小标题
      '.dshns-pSection{color:var(--dsw-alias-label-secondary);font-size:12px;font-weight:600;letter-spacing:.02em;margin:18px 0 2px}',
      '.dshns-pSection:first-child{margin-top:2px}',
      '.dshns-pGroup{display:flex;flex-direction:column}',
      // Setting-Cell：左标题(+说明) / 右控件 / 行间发丝线
      // （尺寸照抄官方 ui-settings-general 与 locale 的 LanguageRow）
      '.dshns-srow{display:flex;align-items:center;gap:8px;padding:16px 0;border-bottom:.5px solid var(--dsw-alias-border-l2)}',
      '.dshns-srow:last-child{border-bottom:none}',
      '.dshns-srowText{display:flex;flex-direction:column;flex:1;gap:4px;min-width:0;padding-right:48px}',
      '.dshns-srowTitle{color:var(--dsw-alias-label-primary);font-size:14px;line-height:22px;font-weight:400}',
      '.dshns-srowDesc{color:var(--dsw-alias-label-secondary);font-size:12px;line-height:18px}',
      '.dshns-srowCtl{display:flex;align-items:center;gap:8px;flex:none}',
      '.dshns-overlay{position:fixed;inset:0;z-index:1001;display:flex;align-items:center;justify-content:center;padding:max(24px,var(--dsh-frame-overlay-top,24px)) 24px}',
      '.dshns-mask{position:absolute;inset:var(--dsh-frame-chrome-top,0px) 0 0;background:var(--dsw-alias-bg-mask-1);backdrop-filter:var(--dsw-mask-blur)}',
      '.dshns-sheet{position:relative;z-index:1;box-sizing:border-box;display:flex;flex-direction:column;width:600px;max-width:calc(100vw - 48px);height:min(800px,calc(100vh - 2 * max(24px,var(--dsh-frame-overlay-top,24px))));border-radius:var(--dsw-radius-panel);background:var(--dsw-alias-bg-layer-2);box-shadow:var(--dsw-elevation-prominent);overflow:hidden}',
      '.dshns-sheetHead{display:flex;align-items:center;justify-content:space-between;gap:8px;padding:22px 14px 12px 24px;flex:none}',
      '.dshns-sheetTitle{margin:0;color:var(--dsw-alias-label-primary);font-size:16px;line-height:24px;font-weight:500}',
      '.dshns-close{flex:none;display:inline-flex;align-items:center;justify-content:center;width:28px;height:28px;border:none;border-radius:var(--dsw-radius-sm);background:transparent;color:var(--dsw-alias-label-secondary);cursor:pointer;font:inherit}',
      '.dshns-close:hover{background:var(--dsw-alias-interactive-bg-hover)}',
      '.dshns-sheetBody{flex:1;min-height:0;overflow:auto;padding:0 24px 24px;--dsh-scrollbar-thumb:var(--dsw-alias-scrollbar-bg-l2);--dsh-scrollbar-thumb-hover:var(--dsw-alias-scrollbar-hover-l2)}',
      // 页脚：常驻在滚动区之外，顶部一条发丝线跟上方的设置行区分开
      '.dshns-sheetFoot{flex:none;padding:12px 24px 14px;border-top:.5px solid var(--dsw-alias-border-l2)}',
      '.dshns-repo{display:flex;flex-direction:column;gap:2px}',
      '.dshns-repoLink{color:var(--dsw-alias-brand-primary);font-size:12px;line-height:18px;text-decoration:none}',
      '.dshns-repoLink:hover{text-decoration:underline}',
      '.dshns-repoUrl{color:var(--dsw-alias-label-tertiary);font-size:11px;line-height:16px}',
      '.dshns-mute{border:none;background:transparent;color:var(--dsw-alias-label-secondary);cursor:pointer;padding:4px;border-radius:var(--dsw-radius-sm);display:inline-flex;align-items:center;line-height:0}',
      '.dshns-mute:hover{background:var(--dsw-alias-interactive-bg-hover);color:var(--dsw-alias-label-primary)}',
      '.dshns-mute[data-muted="1"]{color:var(--dsw-alias-state-warn-primary)}',
    ].join('')

    // ============================================================ 运行期单例
    // 两个 slot（设置行 / 喇叭按钮）共享同一个 runtime，这样静音状态在两边一致。
    var runtime = null

    function createRuntime() {
      var listeners = new Set()
      var state = {
        ready: false,
        muted: false,
        settings: null,     // 宿主下发的设置
        sounds: { builtin: [], custom: [] },
        lastSeq: 0,
        primed: false,
        error: '',
        lastTitle: '',
        lastSession: '',
        notifyPermission: 'default',
      }
      var audioCtx = null
      var masterGain = null
      var ctxBlocked = false
      var pendingSound = null
      var timer = null
      var disposed = false
      var urlCache = {}

      function emit() {
        for (var fn of Array.from(listeners)) {
          try { fn() } catch (err) {}
        }
      }

      function set(patch) {
        var changed = false
        for (var k in patch) {
          if (state[k] !== patch[k]) { state[k] = patch[k]; changed = true }
        }
        if (changed) emit()
      }

      function subscribe(fn) {
        listeners.add(fn)
        return function () { listeners.delete(fn) }
      }

      // ------------------------------------------------------------ 音频
      function ensureAudio() {
        try {
          var Ctor = window.AudioContext || window.webkitAudioContext
          if (!Ctor) return null
          if (!audioCtx) {
            audioCtx = new Ctor()
            masterGain = audioCtx.createGain()
            masterGain.gain.value = volumeOf()
            masterGain.connect(audioCtx.destination)
          }
          if (audioCtx.state === 'suspended') {
            var p = audioCtx.resume()
            if (p && typeof p.then === 'function') p.then(null, function () {})
          }
          return audioCtx
        } catch (err) { return null }
      }

      function volumeOf() {
        var v = state.settings && typeof state.settings.volume === 'number' ? state.settings.volume : 0.6
        return Math.min(1, Math.max(0, v))
      }

      function note(ctx, dest, n, startAt, vol) {
        try {
          var osc = ctx.createOscillator()
          var g = ctx.createGain()
          osc.type = n.w || 'sine'
          osc.frequency.setValueAtTime(n.f, startAt)
          var peak = Math.max(0.0001, n.p * vol)
          g.gain.setValueAtTime(0.0001, startAt)
          g.gain.exponentialRampToValueAtTime(peak, startAt + 0.008)
          g.gain.exponentialRampToValueAtTime(0.0001, startAt + n.d)
          osc.connect(g)
          g.connect(dest)
          osc.start(startAt)
          osc.stop(startAt + n.d + 0.03)
        } catch (err) {}
      }

      /**
       * 「应用在前台运行时不提示」只能由页面判断：只有页面知道窗口是否可见且有焦点。
       * 宿主那一层已经判完静音/模式/小鲸鱼，这一层只补这一个条件。
       */
      function focusedNow() {
        try {
          return document.visibilityState === 'visible' && document.hasFocus()
        } catch (err) { return false }
      }

      /** 播放一个声音 id。所有失败都静默（通知音绝不能反过来炸掉界面）。 */
      function play(soundId, opts) {
        if (!soundId || soundId === 'none') return
        var force = !!(opts && opts.force)
        if (!force && state.settings && state.settings.muteWhenFocused && focusedNow()) return
        if (soundId.indexOf('custom:') === 0) {
          playCustom(soundId.slice('custom:'.length))
          return
        }
        var melody = TONES[soundId]
        if (!melody) return
        var ctx = ensureAudio()
        if (!ctx) return
        if (ctx.state !== 'running') { ctxBlocked = true; pendingSound = soundId; return }
        ctxBlocked = false
        var vol = volumeOf()
        var now = ctx.currentTime + 0.02
        for (var i = 0; i < melody.length; i++) note(ctx, masterGain, melody[i], now + melody[i].t, vol)
      }

      function playCustom(id) {
        try {
          var url = urlCache[id] || (ROUTE + '/audio/' + encodeURIComponent(id))
          var el = new window.Audio(url)
          el.volume = volumeOf()
          var p = el.play()
          if (p && typeof p.catch === 'function') {
            p.catch(function () { ctxBlocked = true; pendingSound = 'custom:' + id })
          }
        } catch (err) {}
      }

      // ------------------------------------------------------- 系统通知
      /** 当前环境是否支持系统通知。 */
      function notificationsSupported() {
        try { return typeof window.Notification === 'function' } catch (err) { return false }
      }

      function permission() {
        try { return notificationsSupported() ? String(window.Notification.permission || 'default') : 'unsupported' } catch (err) { return 'unsupported' }
      }

      /** 请求通知权限（必须在用户手势里调用，否则浏览器直接拒绝）。 */
      function requestPermission() {
        if (!notificationsSupported()) return Promise.resolve('unsupported')
        try {
          var r = window.Notification.requestPermission()
          if (r && typeof r.then === 'function') {
            return r.then(function (v) { emit(); return v }, function () { emit(); return permission() })
          }
        } catch (err) {}
        emit()
        return Promise.resolve(permission())
      }

      var NOTIFY_TEXT = {
        done: { title: '任务完成', body: '本轮任务已完成' },
        question: { title: '需要你回答', body: '正在等待你的回答' },
        approval: { title: '需要你授权', body: '正在等待你的授权' },
        error: { title: '运行出错', body: '本轮以错误结束' },
      }

      /**
       * 弹一条系统通知。
       * 权限没给就静默跳过（不反复弹权限框骚扰用户）。
       * @param {'done'|'question'|'approval'|'error'} kind
       * @param {boolean} force 试听用：绕过权限检查之外的开关（权限仍必须已授予）
       */
      function notifySystem(kind, force) {
        if (!notificationsSupported()) return false
        if (permission() !== 'granted') return false
        var meta = NOTIFY_TEXT[kind] || NOTIFY_TEXT.done
        try {
          var title = meta.title
          var body = meta.body
          // 带上会话名，多个会话同时跑时能分清是哪一个
          var st = state.settings
          if (state.lastTitle) body = state.lastTitle + ' · ' + body
          var n = new window.Notification(title, {
            body: body,
            tag: PLUGIN_ID + ':' + kind + ':' + (state.lastSession || ''),
            silent: false,
          })
          try {
            n.onclick = function () {
              try { window.focus() } catch (err) {}
              try { n.close() } catch (err) {}
            }
          } catch (err) {}
          // 系统通知有时限，几秒后自己收掉，避免堆积
          if (force) {
            try { window.setTimeout(function () { try { n.close() } catch (err) {} }, 4000) } catch (err) {}
          }
          return true
        } catch (err) {
          return false
        }
      }

      /** 第一次真实手势时解锁自动播放，并补播被挡下的那一次。 */
      function unlock() {
        try {
          var ctx = ensureAudio()
          if (ctx && ctx.state === 'running' && ctxBlocked) {
            ctxBlocked = false
            var s = pendingSound
            pendingSound = null
            // 补播是用户手势触发的，此时不该再被「应用在前台运行时不提示」挡掉
            if (s) play(s, { force: true })
          }
        } catch (err) {}
      }

      var gestures = ['pointerdown', 'keydown', 'touchstart']
      for (var gi = 0; gi < gestures.length; gi++) {
        try { window.addEventListener(gestures[gi], unlock, { passive: true, capture: true }) }
        catch (err) { try { window.addEventListener(gestures[gi], unlock, true) } catch (e2) {} }
      }

      // ------------------------------------------------------------ 网络
      function fetchJson(url, opts) {
        var o = { cache: 'no-store', credentials: 'same-origin' }
        if (opts) for (var k in opts) o[k] = opts[k]
        return window.fetch(url, o).then(function (r) {
          if (!r || !r.ok) throw new Error('HTTP ' + (r ? r.status : '?'))
          return r.json()
        })
      }

      function refreshSettings() {
        return fetchJson(ROUTE + '/settings.json').then(function (d) {
          if (disposed) return
          set({ settings: d.settings, muted: !!d.muted, ready: true, error: '' })
          if (masterGain) { try { masterGain.gain.value = volumeOf() } catch (err) {} }
        }).then(null, function (e) {
          if (!disposed) set({ error: '读取设置失败：' + (e && e.message ? e.message : e) })
        })
      }

      function refreshSounds() {
        return fetchJson(ROUTE + '/sounds.json').then(function (d) {
          if (disposed) return
          var custom = Array.isArray(d.custom) ? d.custom : []
          urlCache = {}
          for (var i = 0; i < custom.length; i++) {
            if (custom[i].url) urlCache[custom[i].id.replace(/^custom:/, '')] = custom[i].url
          }
          set({ sounds: { builtin: d.builtin || [], custom: custom } })
        }).then(null, function (e) {})
      }

      function saveSettings(patch) {
        // 乐观更新：先改本地，失败再回滚重取
        var prev = state.settings
        var next = mergeSettings(prev, patch)
        set({ settings: next })
        return fetchJson(ROUTE + '/settings.json', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(patch),
        }).then(function (d) {
          if (!disposed && d && d.settings) set({ settings: d.settings })
          if (masterGain) { try { masterGain.gain.value = volumeOf() } catch (err) {} }
        }).then(null, function (e) {
          if (disposed) return
          set({ settings: prev, error: '保存失败：' + (e && e.message ? e.message : e) })
        })
      }

      function setMuted(muted) {
        set({ muted: !!muted })
        return fetchJson(ROUTE + '/mute.json', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ muted: !!muted }),
        }).then(function (d) {
          if (!disposed && d && typeof d.muted === 'boolean') set({ muted: d.muted })
        }).then(null, function () {})
      }

      function toggleMuted() { return setMuted(!state.muted) }

      function uploadSound(file) {
        return new Promise(function (resolve, reject) {
          var reader = new window.FileReader()
          reader.onerror = function () { reject(new Error('读取文件失败')) }
          reader.onload = function () {
            var result = String(reader.result || '')
            var comma = result.indexOf(',')
            var b64 = comma >= 0 ? result.slice(comma + 1) : result
            fetchJson(ROUTE + '/audio', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({
                name: file.name ? file.name.replace(/\.[^.]+$/, '') : '自定义音效',
                mime: file.type || 'audio/mpeg',
                dataBase64: b64,
              }),
            }).then(function (d) {
              return refreshSounds().then(function () { resolve(d && d.sound) })
            }).then(null, reject)
          }
          reader.readAsDataURL(file)
        })
      }

      function deleteSound(id) {
        var raw = String(id || '').replace(/^custom:/, '')
        return fetchJson(ROUTE + '/audio/' + encodeURIComponent(raw), { method: 'DELETE' })
          .then(function () { return refreshSounds() })
          .then(null, function (e) { set({ error: '删除失败：' + (e && e.message ? e.message : e) }) })
      }

      // ------------------------------------------------------------ 轮询
      function poll() {
        if (disposed) return
        fetchJson(ROUTE + '/state').then(function (st) {
          if (disposed || !st) return
          var seq = Number(st.seq) || 0
          // 顺带同步静音/模式：多标签页或别处改过，这里要跟上
          if (typeof st.muted === 'boolean' && st.muted !== state.muted) set({ muted: st.muted })
          if (st.mode && state.settings && st.mode !== state.settings.mode) {
            set({ settings: mergeSettings(state.settings, { mode: st.mode }) })
          }
          if (!state.primed) {
            // 首次只对齐水位：刷新页面不该把旧通知再提示一遍
            state.primed = true
            state.lastSeq = seq
            return
          }
          if (seq <= state.lastSeq) return
          state.lastSeq = seq
          // 记下会话信息，系统通知里带上它好分辨是哪个会话
          if (st.title) state.lastTitle = String(st.title)
          if (st.session) state.lastSession = String(st.session)
          if (st.kind) state.lastKind = String(st.kind)
          // 宿主已经把「该不该提示」判好了，这里只认 sound / notify
          if (st.sound && st.sound !== 'none') play(st.sound)
          if (st.notify === true && st.kind) notifySystem(st.kind, false)
        }).then(null, function () {})
      }

      function start() {
        refreshSettings().then(refreshSounds).then(function () {
          if (disposed) return
          set({ notifyPermission: permission() })
          poll()
          timer = window.setInterval(poll, POLL_MS)
        })
      }

      function dispose() {
        disposed = true
        if (timer) { window.clearInterval(timer); timer = null }
        for (var i = 0; i < gestures.length; i++) {
          try { window.removeEventListener(gestures[i], unlock, true) } catch (err) {}
        }
        try { if (audioCtx && audioCtx.close) audioCtx.close() } catch (err) {}
        audioCtx = null
        masterGain = null
        listeners.clear()
      }

      return {
        state: state,
        subscribe: subscribe,
        emit: emit,
        set: set,
        start: start,
        dispose: dispose,
        play: play,
        unlock: unlock,
        refreshSettings: refreshSettings,
        refreshSounds: refreshSounds,
        saveSettings: saveSettings,
        setMuted: setMuted,
        toggleMuted: toggleMuted,
        uploadSound: uploadSound,
        deleteSound: deleteSound,
        notifySystem: notifySystem,
        requestPermission: requestPermission,
        notificationsSupported: notificationsSupported,
        permission: permission,
      }
    }

    function mergeSettings(base, patch) {
      var out = {
        mode: base && base.mode ? base.mode : 'on',
        volume: base && typeof base.volume === 'number' ? base.volume : 0.6,
        muteWhenFocused: !!(base && base.muteWhenFocused),
        events: {},
        system: { enabled: !!(base && base.system && base.system.enabled), events: {} },
      }
      var kinds = ['done', 'question', 'approval', 'error']
      for (var i = 0; i < kinds.length; i++) {
        var k = kinds[i]
        var b = base && base.events && base.events[k] ? base.events[k] : {}
        out.events[k] = { on: b.on !== false, sound: b.sound || ('default:' + k) }
        var sb = base && base.system && base.system.events ? base.system.events[k] : undefined
        // 默认与宿主 defaultSettings 保持一致：
        // 需要你回答 / 需要你授权 / 任务完成 三类弹，error 不弹
        out.system.events[k] = typeof sb === 'boolean' ? sb : (k !== 'error')
      }
      if (!patch || typeof patch !== 'object') return out
      if (patch.mode) out.mode = patch.mode
      if (typeof patch.volume === 'number') out.volume = Math.min(1, Math.max(0, patch.volume))
      if (typeof patch.muteWhenFocused === 'boolean') out.muteWhenFocused = patch.muteWhenFocused
      if (patch.events) {
        for (var j = 0; j < kinds.length; j++) {
          var kk = kinds[j]
          var p = patch.events[kk]
          if (!p || typeof p !== 'object') continue
          if (typeof p.on === 'boolean') out.events[kk].on = p.on
          if (typeof p.sound === 'string' && p.sound) out.events[kk].sound = p.sound
        }
      }
      if (patch.system && typeof patch.system === 'object') {
        if (typeof patch.system.enabled === 'boolean') out.system.enabled = patch.system.enabled
        if (patch.system.events && typeof patch.system.events === 'object') {
          for (var s = 0; s < kinds.length; s++) {
            var sk = kinds[s]
            if (typeof patch.system.events[sk] === 'boolean') out.system.events[sk] = patch.system.events[sk]
          }
        }
      }
      return out
    }

    // ============================================================ 共享 hooks
    function useRuntime() {
      var pair = React.useState(0)
      var bump = pair[1]
      React.useEffect(function () {
        if (!runtime) return undefined
        var off = runtime.subscribe(function () { bump(function (n) { return n + 1 }) })
        return off
      }, [])
      return runtime
    }

    // 事件元数据与模式选项提到模块作用域：两个组件（摘要行 / 设置面板）共用。
    var MODE_OPTIONS = [
      { id: 'on', label: '开启提醒', hint: '所有事件均提醒' },
      { id: 'off', label: '关闭提醒', hint: '所有事件均不提醒' },
      { id: 'smart', label: '智能判断', hint: '与小鲸鱼挂件协助提醒（未开启事件由本插件提醒）' },
    ]

    function modeLabelOf(mode) {
      for (var i = 0; i < MODE_OPTIONS.length; i++) {
        if (MODE_OPTIONS[i].id === mode) return MODE_OPTIONS[i].label
      }
      return MODE_OPTIONS[0].label
    }
    function modeHintOf(mode) {
      for (var i = 0; i < MODE_OPTIONS.length; i++) {
        if (MODE_OPTIONS[i].id === mode) return MODE_OPTIONS[i].hint
      }
      return MODE_OPTIONS[0].hint
    }

    // ============================================ 官方风格下拉（自绘，零依赖）
    /**
     * 单选下拉。外观**逐条对齐**官方 Menu（`Menu.module.css`）：
     *   · 触发器：药丸按钮（同官方 Pill 的尺寸观感）
     *   · 卡片：padding 4px、radius-lg、prominent 立体阴影、菜单材质底色
     *   · 选项行：min-height 34px / padding 6px 8px / radius-md / 13px 文字
     *   · hover 用 interactive-bg-hover；**选中项不打底色，而是在右侧打勾**
     *     （官方 `.selected{background:transparent}` + 尾部 check 就是这么设计的）
     *
     * 之前这里在拿不到官方组件时退回原生 <select>，弹层是操作系统的蓝色高亮列表，
     * 和官方完全是两种东西 —— 现在改成自绘，任何宿主下都是同一个样子。
     *
     * @param props.items     [{ id, label }]
     * @param props.value     当前选中 id
     * @param props.onChange  (id) => void
     */
    function Dropdown(props) {
      var openPair = React.useState(false)
      var open = openPair[0]
      var setOpen = openPair[1]
      var rootRef = React.useRef(null)
      var items = props.items || []
      var current = null
      for (var i = 0; i < items.length; i++) if (items[i].id === props.value) current = items[i]

      // 展开期间才挂全局监听：点外面收起
      React.useEffect(function () {
        if (!open) return undefined
        function onDown(e) {
          var el = rootRef.current
          var t = e && e.target
          if (el && t && el.contains && el.contains(t)) return
          setOpen(false)
        }
        try { document.addEventListener('mousedown', onDown) } catch (err) {}
        return function () {
          try { document.removeEventListener('mousedown', onDown) } catch (err) {}
        }
      }, [open])

      var rows = []
      for (var j = 0; j < items.length; j++) {
        rows.push(h('button', {
          key: items[j].id,
          className: 'dshns-ddItem',
          type: 'button',
          role: 'option',
          'aria-selected': items[j].id === props.value ? 'true' : 'false',
          onClick: (function (id) {
            return function () {
              setOpen(false)
              if (id !== props.value) props.onChange(id)
            }
          })(items[j].id),
        },
          h('span', { className: 'dshns-ddItemLabel' }, items[j].label),
          items[j].id === props.value ? h(SvgIcon, { name: 'check', size: 14, className: 'dshns-ddCheck' }) : null,
        ))
      }

      return h('div', {
        className: 'dshns-dd' + (props.className ? ' ' + props.className : ''),
        ref: rootRef,
        // Esc 只收起这一层：stopPropagation 挡住冒泡，设置弹窗那层就不会跟着关。
        // 官方 Menu 也是「只有最上层响应 Esc」的语义（靠 modal layer 栈）。
        onKeyDown: function (e) {
          if (e && e.key === 'Escape' && open) {
            try { e.stopPropagation() } catch (err) {}
            try { e.preventDefault() } catch (err) {}
            setOpen(false)
          }
        },
      },
        h('button', {
          className: 'dshns-ddTrigger',
          type: 'button',
          disabled: !!props.disabled,
          title: props.title,
          'aria-haspopup': 'listbox',
          'aria-expanded': open ? 'true' : 'false',
          onClick: function () { setOpen(!open) },
        },
          h('span', { className: 'dshns-ddLabel' }, current ? current.label : (props.placeholder || '请选择')),
          h(SvgIcon, { name: 'chevronDown', size: 14, strokeWidth: 1.3 }),
        ),
        open ? h('div', { className: 'dshns-ddCard', role: 'listbox' }, rows) : null,
      )
    }

    /**
     * 图标动作按钮（无文字）—— 播放与齿轮共用同一个实现。
     *
     * 规格统一，避免两个按钮长得不一样：28×28 方形、28px 高度、16px 图标槽、
     * 常规色 label-secondary、hover 转 label-primary + 浅底（同官方 Modal 关闭键）。
     */
    function IconAction(props) {
      return h('button', {
        className: 'dshns-iconbtn',
        type: 'button',
        title: props.title,
        'aria-label': props.title,
        onClick: props.onClick,
      }, h(SvgIcon, { name: props.icon, size: 16, strokeWidth: ICON_MEDIUM_STROKE }))
    }

    /** 试听按钮：与齿轮同规格的图标动作。 */
    function PreviewButton(props) {
      return h(IconAction, {
        title: props.title || '试听',
        icon: 'play',
        onClick: props.onClick,
      })
    }

    /**
     * 齿轮按钮：打开独立设置界面。
     * 用官方 IconSettingsOutline 的 Medium 笔画（1.3px）——就是侧边栏
     * 「通用设置」那一行用的同一个图标，两处外观完全一致。
     */
    function GearButton(props) {
      return h(IconAction, {
        title: props.title || '设置',
        icon: 'settings',
        onClick: props.onClick,
      })
    }

    /**
     * 开关。自绘并**照抄官方 Switch 的规格**（`Switch.module.css`）：
     * 36×20 胶囊轨道、2px 内边距、16×16 圆形滑块、选中 16px 位移；
     * 关 = border-l3 底 + switch-thumb 滑块，开 = brand-primary 底 + 白滑块。
     * 用 `role="switch"` + `aria-checked`，和官方一样让语义与视觉来自同一个状态。
     */
    function Toggle(props) {
      return h('button', {
        className: 'dshns-switch',
        type: 'button',
        role: 'switch',
        'aria-checked': props.checked ? 'true' : 'false',
        disabled: !!props.disabled,
        title: props.title,
        'aria-label': props.label || props.title || '开关',
        onClick: function () { props.onChange(!props.checked) },
      }, h('span', { className: 'dshns-thumb' }))
    }

    /**
     * 一行设置（官方 Setting-Cell 模式）：左边标题 + 可选说明，右边控件，行间发丝线。
     * 与「通用设置」里「权限 / 语言 / 字号大小」那些行同构 —— 界面统一性的关键。
     */
    function SettingRow(props) {
      return h('div', { className: 'dshns-srow' },
        h('div', { className: 'dshns-srowText' },
          h('div', { className: 'dshns-srowTitle' }, props.title),
          props.desc ? h('div', { className: 'dshns-srowDesc' }, props.desc) : null,
        ),
        h('div', { className: 'dshns-srowCtl' }, props.children),
      )
    }

    /**
     * 承载独立设置界面的容器。
     *
     * 为什么不用官方 primitives 的 `Modal`：它是 **380px 窄卡片**
     * （`.dialog{width:min(380px,100%)}`），而设置类界面在 DSH 里用的是
     * 800×800 的面板（见 ui-settings-general 的 `.panel`）。两者宽高比完全不同，
     * 塞进去既不像官方、内容也会被压扁。
     *
     * 所以这里自绘 overlay + sheet，但**尺寸与视觉 token 逐条照抄官方设置面板**，
     * 外观与「通用设置」那个窗口一致；关闭由我们自己接管（点 X / 点遮罩 / Esc 都能关），
     * 不依赖嵌套弹层的内部行为。
     */
    function Panel(props) {
      // Esc 关闭：只在打开期间挂 document 监听，卸载即摘掉
      React.useEffect(function () {
        function onKey(e) {
          if (e && e.key === 'Escape' && !e.shiftKey) {
            try { e.preventDefault() } catch (err) {}
            props.onClose()
          }
        }
        try { document.addEventListener('keydown', onKey) } catch (err) {}
        return function () {
          try { document.removeEventListener('keydown', onKey) } catch (err) {}
        }
      }, [])

      return h('div', { className: 'dshns-overlay', role: 'presentation' },
        h('div', {
          className: 'dshns-mask',
          'aria-hidden': 'true',
          onClick: function () { props.onClose() },
        }),
        h('div', {
          className: 'dshns-sheet',
          role: 'dialog',
          'aria-modal': 'true',
          'aria-label': props.title,
        },
          h('div', { className: 'dshns-sheetHead' },
            h('h2', { className: 'dshns-sheetTitle' }, props.title),
            h('button', {
              className: 'dshns-close',
              type: 'button',
              'aria-label': '关闭',
              title: '关闭',
              onClick: function () { props.onClose() },
            }, h(SvgIcon, { name: 'close', size: 16 })),
          ),
          h('div', { className: 'dshns-sheetBody' }, props.children),
          props.footer ? h('div', { className: 'dshns-sheetFoot' }, props.footer) : null,
        ),
      )
    }

    // ================================================== 独立设置界面（齿轮打开）
    function SettingsPanel(props) {
      var rt = props.rt
      var s = rt.state
      var settings = s.settings
      var fileRef = React.useRef(null)
      var msgPair = React.useState('')
      var msg = msgPair[0]
      var setMsg = msgPair[1]
      if (!settings) return null

      var sys = settings.system || { enabled: false, events: {} }

      function setEvent(kind, patch) {
        var ev = {}
        ev[kind] = patch
        rt.saveSettings({ events: ev })
      }

      // 声音候选：内置 + 自定义
      var options = []
      for (var i = 0; i < s.sounds.builtin.length; i++) {
        options.push({ id: s.sounds.builtin[i].id, label: s.sounds.builtin[i].name })
      }
      for (var j = 0; j < s.sounds.custom.length; j++) {
        options.push({ id: s.sounds.custom[j].id, label: '自定义 · ' + s.sounds.custom[j].name })
      }
      function valueOf(kind) {
        var cur = settings.events[kind].sound
        for (var k = 0; k < options.length; k++) if (options[k].id === cur) return cur
        // 选中的自定义音已被删除 → 回落默认，避免下拉显示空白
        return 'default:' + kind
      }

      var perm = s.notifyPermission || 'default'
      var permText = perm === 'granted' ? '已开启'
        : perm === 'denied' ? '已拒绝，需在系统设置中恢复'
          : perm === 'unsupported' ? '当前环境不支持'
            : '未开启'

      var eventRows = EVENT_META.map(function (meta) {
        var ev = settings.events[meta.kind]
        return h(SettingRow, { key: meta.kind, title: meta.label },
          h(Toggle, {
            checked: ev.on !== false,
            disabled: settings.mode === 'off',
            label: meta.label,
            title: settings.mode === 'off' ? '模式为「关闭提醒」时不可单独开启' : '是否提醒',
            onChange: function (v) { setEvent(meta.kind, { on: v }) },
          }),
          h(Dropdown, {
            items: options,
            value: valueOf(meta.kind),
            disabled: settings.mode === 'off' || ev.on === false,
            title: '选择声音',
            align: 'end',
            onChange: function (id) {
              setEvent(meta.kind, { sound: id })
              // 换完立刻试听，不用再去点播放按钮确认选对了
              rt.play(id, { force: true })
            },
          }),
          h(PreviewButton, {
            title: '试听',
            onClick: function () { rt.play(valueOf(meta.kind), { force: true }) },
          }),
        )
      })

      // 系统通知只保留总开关（按需简化）：哪些事件弹由宿主默认值决定，
      // 不在界面上再暴露逐事件开关。
      var customLines = []
      for (var c = 0; c < s.sounds.custom.length; c++) {
        var item = s.sounds.custom[c]
        customLines.push(h('div', { className: 'dshns-custom', key: item.id },
          h('span', { className: 'dshns-customname' }, item.name),
          h('span', null, Math.max(1, Math.round(item.bytes / 1024)) + ' KB'),
          h('button', {
            className: 'dshns-x',
            type: 'button',
            onClick: function () {
              rt.deleteSound(item.id).then(function () { setMsg('已删除「' + item.name + '」') })
            },
          }, '删除'),
        ))
      }

      var footer = h('div', { className: 'dshns-repo' },
        h('a', {
          className: 'dshns-repoLink',
          href: REPO_URL,
          target: '_blank',
          rel: 'noreferrer noopener',
          title: REPO_URL,
        }, '欢迎访问GitHub仓库送上star与issue！'),
        h('span', { className: 'dshns-repoUrl' }, 'github.com/SciF-Lin/dsh-notify-sound-plus'),
      )

      // 注意：模式不在这里 —— 它已经在「通用设置」那一行（二级页面）上显示了，
      // 弹窗里重复一份只会让人怀疑两处会不会不同步。
      return h(Panel, { title: '声音提醒设置', onClose: props.onClose, footer: footer },
        h('div', { className: 'dshns-panel' },
          // —— 提醒 ——
          h('div', { className: 'dshns-pSection' }, '提醒'),
          h('div', { className: 'dshns-pGroup' }, eventRows),
          h('div', { className: 'dshns-pGroup' },
            h(SettingRow, { title: '音量' },
              h('input', {
                className: 'dshns-range',
                type: 'range', min: 0, max: 1, step: 0.05,
                value: settings.volume,
                title: '音量',
                onChange: function (e) { rt.saveSettings({ volume: Number(e.target.value) }) },
              }),
              h('span', { className: 'dshns-volv' }, Math.round(settings.volume * 100) + '%'),
            ),
            h(SettingRow, {
              title: '前台运行时不提醒',
              desc: '仅在后台运行时提醒',
            },
              h(Toggle, {
                checked: !!settings.muteWhenFocused,
                label: '前台运行时不提醒',
                title: '仅在后台运行时提醒',
                onChange: function (v) { rt.saveSettings({ muteWhenFocused: v }) },
              }),
            ),
          ),

          // —— 系统通知 ——（只保留总开关）
          h('div', { className: 'dshns-pSection' }, '系统通知'),
          h('div', { className: 'dshns-pGroup' },
            h(SettingRow, {
              title: '系统通知',
              desc: '需要回答 / 授权 / 任务完成时 系统通知 · 权限：' + permText,
            },
              h(Toggle, {
                checked: !!sys.enabled,
                label: '系统通知',
                title: '通过系统通知提醒',
                onChange: function (v) {
                  rt.saveSettings({ system: { enabled: v } })
                  // 打开总开关时顺手申请权限（必须在用户手势里发起）
                  if (v && perm !== 'granted') {
                    rt.requestPermission().then(function (r) {
                      setMsg(r === 'granted' ? '已开启通知权限' : '未获得通知权限，系统通知将无法使用')
                    })
                  }
                },
              }),
            ),
          ),

          // —— 自定义音频 ——
          h('div', { className: 'dshns-pSection' }, '自定义音频'),
          h('div', { className: 'dshns-pGroup' },
            h(SettingRow, {
              title: '上传音频',
              desc: 'mp3 / wav / ogg / m4a，单个 ≤ 2MB',
            },
              h('button', {
                className: 'dshns-btn',
                type: 'button',
                onClick: function () { if (fileRef.current) fileRef.current.click() },
              }, '选择文件'),
              h('input', {
                ref: fileRef,
                type: 'file',
                accept: 'audio/*',
                style: { display: 'none' },
                onChange: function (e) {
                  var f = e.target.files && e.target.files[0]
                  if (!f) return
                  setMsg('正在上传…')
                  rt.uploadSound(f).then(function (sound) {
                    setMsg(sound ? '已添加「' + sound.name + '」，可在上方声音列表中选择' : '已添加')
                  }).then(null, function (err) {
                    setMsg('上传失败：' + (err && err.message ? err.message : err))
                  })
                  e.target.value = ''
                },
              }),
            ),
            customLines.length
              ? h(SettingRow, { title: '已上传', desc: '删除后，使用该项的事件将回落到默认声音' },
                h('div', { className: 'dshns-customs' }, customLines))
              : null,
          ),

          (msg || s.error) ? h('div', { className: 'dshns-msg' }, msg || s.error) : null,
        ),
      )
    }

    // ================================== 通用设置里的摘要行（模式 + 试听 + 齿轮）

    /**
     * 声音提醒那一行的图标：内联 SVG，不用 emoji（emoji 在不同字体下大小、
     * 基线、颜色都不可控，放进设置项里会和其他行对不齐）。
     * @returns {object} 图标元素。
     */
    function BellIcon() {
      return h('svg', {
        className: 'dshns-titleIcon',
        width: 14,
        height: 14,
        viewBox: '0 0 24 24',
        'aria-hidden': 'true',
        fill: 'none',
        stroke: 'currentColor',
        strokeWidth: 1.8,
        strokeLinecap: 'round',
        strokeLinejoin: 'round',
      },
      h('path', { key: 'bell', d: 'M18 8a6 6 0 1 0-12 0c0 7-3 8-3 8h18s-3-1-3-8' }),
      h('path', { key: 'clapper', d: 'M13.7 21a2 2 0 0 1-3.4 0' }))
    }

    function SoundRow() {
      var rt = useRuntime()
      var openPair = React.useState(false)
      var panelOpen = openPair[0]
      var setPanelOpen = openPair[1]
      if (!rt) return null
      var s = rt.state
      var settings = s.settings

      if (!settings) {
        return h('div', { className: 'dshns-row' },
          h('div', { className: 'dshns-title' }, BellIcon(), '声音提醒'),
          h('div', { className: 'dshns-hint' }, s.error || '正在读取设置…'),
        )
      }

      var doneSound = settings.events.done.sound

      return h('div', { className: 'dshns-row' },
        h('div', { className: 'dshns-head' },
          h('div', { className: 'dshns-title' }, BellIcon(), '声音提醒'),
          h(Dropdown, {
            items: MODE_OPTIONS.map(function (m) { return { id: m.id, label: m.label } }),
            value: settings.mode,
            className: 'dshns-mode',
            title: modeHintOf(settings.mode),
            align: 'end',
            onChange: function (m) { rt.saveSettings({ mode: m }) },
          }),
          h(PreviewButton, {
            title: '试听',
            onClick: function () { rt.play(doneSound, { force: true }) },
          }),
          h(GearButton, {
            title: '声音提醒设置',
            onClick: function () { setPanelOpen(true) },
          }),
        ),
        h('div', { className: 'dshns-hint' }, modeHintOf(settings.mode)),
        panelOpen ? h(SettingsPanel, { rt: rt, onClose: function () { setPanelOpen(false) } }) : null,
      )
    }

    // ================================================= 对话输入框左下角喇叭
    function MuteButton() {
      var rt = useRuntime()
      if (!rt) return null
      var muted = rt.state.muted
      var kids = [
        h('path', { key: 'body', d: 'M3 9v6h4l5 4V5L7 9H3z', fill: 'currentColor' }),
      ]
      if (muted) {
        kids.push(h('path', {
          key: 'x', d: 'M16 9l5 5M21 9l-5 5',
          stroke: 'currentColor', strokeWidth: 1.8, fill: 'none', strokeLinecap: 'round',
        }))
      } else {
        kids.push(h('path', {
          key: 'w1', d: 'M15.5 8.6a4.6 4.6 0 010 6.8',
          stroke: 'currentColor', strokeWidth: 1.8, fill: 'none', strokeLinecap: 'round',
        }))
        kids.push(h('path', {
          key: 'w2', d: 'M18.2 6a8.2 8.2 0 010 12',
          stroke: 'currentColor', strokeWidth: 1.8, fill: 'none', strokeLinecap: 'round',
        }))
      }
      var label = muted ? '已关闭提示音' : '已开启提示音'
      return h('button', {
        className: 'dshns-mute',
        type: 'button',
        'data-muted': muted ? '1' : '0',
        title: label,
        'aria-label': label,
        onClick: function () { rt.toggleMuted() },
      }, h('svg', { width: 16, height: 16, viewBox: '0 0 24 24', 'aria-hidden': 'true' }, kids))
    }

    // ================================================================= apply
    var disposers = []
    var styleOff = null

    function apply(ctx) {
      // 幂等：HMR / 重复 apply 时先把上一个实例拆干净，避免定时器叠加
      if (runtime) {
        try { runtime.dispose() } catch (err) {}
        runtime = null
      }

      // 注入样式（自建 <style>，带上插件标记便于清理与排查）
      try {
        if (!styleOff) {
          var tag = document.createElement('style')
          tag.setAttribute('data-plugin', PLUGIN_ID)
          tag.setAttribute('data-plugin-css', PLUGIN_ID + '/client.css')
          tag.textContent = CSS
          document.head.appendChild(tag)
          styleOff = function () { try { tag.remove() } catch (err) {} }
        }
      } catch (err) {}

      runtime = createRuntime()

      var offStyle = styleOff
      ctx.effect(function () {
        return function () {
          for (var i = 0; i < disposers.length; i++) { try { disposers[i]() } catch (err) {} }
          disposers.length = 0
          if (runtime) { try { runtime.dispose() } catch (err) {} runtime = null }
          if (offStyle) { offStyle(); if (styleOff === offStyle) styleOff = null }
        }
      }, PLUGIN_ID + ': teardown')

      runtime.start()

      // ① 通用设置里的一行
      ctx.slots.inject('settings.general.item', function () {
        return ctx.slots.register({
          name: 'settings.general.item',
          id: PLUGIN_ID,
          order: 12,
          inject: function () { return { api: runtime } },
        }, SoundRow)
      })

      // ② 对话输入框左下角的静音喇叭：按用户要求不再显示（2026-11-29）。
      //    MuteButton 组件与 .dshns-mute 样式保留但不再挂载；临时静音仍可通过
      //    window.__DSH_NOTIFY__.mute(true/false) 或 POST /dsh-notify/mute.json 使用。

      // 调试入口：出问题时不用翻源码就能看状态、试听。
      // runtime 用 getter 暴露 —— 直接存快照会在 teardown 后留一个已释放的旧对象。
      try {
        window.__DSH_NOTIFY__ = {
          version: '2.1.0',
          get runtime() { return runtime },
          get state() { return runtime ? runtime.state : null },
          play: function (id) { if (runtime) runtime.play(id, { force: true }) },
          mute: function (m) { if (runtime) runtime.setMuted(m !== false) },
          dispose: function () { if (runtime) runtime.dispose() },
        }
      } catch (err) {}
    }

    exports.name = PLUGIN_ID
    // cordis 服务依赖：apply() 里同步调用 ctx.slots.inject，若不声明，
    // cordis 的 ctx 代理会抛 `cannot get property "slots" without inject`，
    // 而且 apply 也不会等 slots 服务就绪。只用 slots（数据走 fetch，不用 connection）。
    exports.inject = ['slots']
    exports.apply = apply
    return module.exports
    }

    // 声音提醒实例只建一次：HMR 重复 apply 时复用同一个实例（它自己会先拆旧定时器）。
    const notifySound = createNotifySound(require)

    return {
      inject: ['slots', 'locale'],
      apply(ctx) {
        if (ctx !== undefined && ctx !== null && typeof ctx.effect === 'function') {
          ctx.effect(start, 'dsh-myxyz: chat tail + account menu entry')
          installMemorySettings(ctx)
          installWorkspaceSettings(ctx)
          installVisionSettings(ctx)
          // 声音提醒：任何异常都不能拖垮其余入口
          try {
            notifySound.apply(ctx)
          } catch (error) {
            console.error('[dsh-myxyz] notify sound unavailable:', error)
          }
        } else {
          start()
        }
      },
    }
  },
})
