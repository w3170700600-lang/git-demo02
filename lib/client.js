window.__ModuleLoader__.load({
  id: `dsh-workspace-move`,
  factory: require => {
    var module = { exports: {} }
    var exports = module.exports
    const React = require('react')
    const h = React.createElement

    const ROUTE = `/dsh-workspace-move/api`
    const LABEL = `移动到工作区…`

    async function readJson(response) {
      const body = await response.json().catch(() => ({ ok: false, error: `bad-response` }))
      if (!body.ok) throw new Error(body.error ?? `request-failed`)
      return body
    }

    async function getState(sessionId) {
      return readJson(await fetch(`${ROUTE}/state?session=${encodeURIComponent(sessionId)}`))
    }

    async function move(sessionId, target) {
      return readJson(await fetch(`${ROUTE}/move`, {
        method: `POST`,
        headers: { 'content-type': `application/json` },
        body: JSON.stringify({ sessionId, ...target }),
      }))
    }

    function sessionIdOf(props) {
      const candidate = props.sessionId ?? props.id ?? props.target?.sessionId
        ?? props.value?.sessionId ?? props.session?.id
      return typeof candidate === `string` && candidate !== '' ? candidate : undefined
    }

    const css = {
      overlay: {
        position: `fixed`, inset: `0`, zIndex: `2147483000`, display: `flex`,
        alignItems: `center`, justifyContent: `center`, background: `rgba(0,0,0,.38)`,
        font: `14px/1.5 var(--dsw-font-family, system-ui, sans-serif)`,
      },
      panel: {
        width: `min(520px, calc(100vw - 48px))`, maxHeight: `calc(100vh - 96px)`, overflow: `auto`,
        background: `var(--dsw-alias-bg-layer, #fff)`, color: `var(--dsw-alias-label-primary, #1b1b1b)`,
        border: `0.5px solid var(--dsw-alias-border-l2, #ddd)`, borderRadius: `14px`,
        padding: `20px 22px`, boxShadow: `0 18px 48px rgba(0,0,0,.28)`,
      },
      title: { fontSize: `16px`, fontWeight: `600`, marginBottom: `8px` },
      meta: { fontSize: `12px`, color: `var(--dsw-alias-label-secondary, #666)`, wordBreak: `break-all`, marginBottom: `16px` },
      label: { display: `block`, fontSize: `12.5px`, fontWeight: `600`, marginBottom: `6px` },
      select: {
        boxSizing: `border-box`, width: `100%`, minHeight: `34px`, padding: `6px 8px`,
        color: `var(--dsw-alias-label-primary, #1b1b1b)`, background: `var(--dsw-alias-bg-base, #fff)`,
        border: `0.5px solid var(--dsw-alias-border-l2, #ccc)`, borderRadius: `8px`, font: `inherit`,
      },
      divider: { display: `flex`, alignItems: `center`, gap: `10px`, margin: `16px 0 12px`, color: `var(--dsw-alias-label-tertiary, #888)`, fontSize: `11.5px` },
      rule: { flex: 1, height: `0.5px`, background: `var(--dsw-alias-border-l2, #ddd)` },
      input: {
        boxSizing: `border-box`, width: `100%`, minHeight: `34px`, padding: `6px 9px`,
        color: `var(--dsw-alias-label-primary, #1b1b1b)`, background: `var(--dsw-alias-bg-base, #fff)`,
        border: `0.5px solid var(--dsw-alias-border-l2, #ccc)`, borderRadius: `8px`, font: `inherit`,
      },
      hint: { fontSize: `11.5px`, lineHeight: `1.55`, color: `var(--dsw-alias-label-tertiary, #777)`, marginTop: `6px` },
      warning: { fontSize: `12px`, lineHeight: `1.55`, color: `var(--dsw-alias-state-warning-primary, #8a6d3b)`, marginTop: `12px` },
      bar: { display: `flex`, justifyContent: `flex-end`, gap: `8px`, marginTop: `18px` },
      button: {
        font: `inherit`, fontSize: `13px`, padding: `7px 14px`, borderRadius: `8px`, cursor: `pointer`,
        border: `0.5px solid var(--dsw-alias-border-l2, #d5d5d5)`, background: `transparent`,
        color: `var(--dsw-alias-label-primary, #1b1b1b)`,
      },
      primary: {
        font: `inherit`, fontSize: `13px`, padding: `7px 14px`, borderRadius: `8px`, cursor: `pointer`,
        border: `0.5px solid transparent`, background: `var(--dsw-alias-label-primary, #1b1b1b)`,
        color: `var(--dsw-alias-bg-base, #fff)`,
      },
    }

    function pickTarget(info) {
      return new Promise(resolveOuter => {
        const overlay = document.createElement(`div`)
        Object.assign(overlay.style, css.overlay)
        const panel = document.createElement(`div`)
        Object.assign(panel.style, css.panel)

        const title = document.createElement(`div`)
        title.textContent = `移动会话${info.displayTitle ? `「${info.displayTitle}」` : ``}`
        Object.assign(title.style, css.title)
        const meta = document.createElement(`div`)
        const current = info.workspaces.find((workspace) => workspace.workspaceId === info.currentWorkspaceId)
        meta.textContent = `当前工作区：${current ? `${current.title} · ${current.path}` : info.cwd}`
        Object.assign(meta.style, css.meta)

        const label = document.createElement(`div`)
        label.textContent = `目标工作区`
        Object.assign(label.style, css.label)
        const select = document.createElement(`select`)
        Object.assign(select.style, css.select)
        const choices = info.workspaces.filter((workspace) => workspace.workspaceId !== info.currentWorkspaceId)
        if (choices.length === 0) {
          const option = document.createElement(`option`)
          option.textContent = `暂无其他工作区`
          option.value = ``
          select.appendChild(option)
          select.disabled = true
        } else {
          for (const workspace of choices) {
            const option = document.createElement(`option`)
            option.value = workspace.workspaceId
            option.textContent = `${workspace.title} · ${workspace.path}`
            select.appendChild(option)
          }
        }

        const divider = document.createElement(`div`)
        Object.assign(divider.style, css.divider)
        const line1 = document.createElement(`span`); Object.assign(line1.style, css.rule)
        const dividerText = document.createElement(`span`); dividerText.textContent = `或新建工作区`
        const line2 = document.createElement(`span`); Object.assign(line2.style, css.rule)
        divider.append(line1, dividerText, line2)

        const pathLabel = document.createElement(`div`)
        pathLabel.textContent = `文件夹路径（可选）`
        Object.assign(pathLabel.style, css.label)
        const pathInput = document.createElement(`input`)
        pathInput.type = `text`
        pathInput.placeholder = `D:\\DSHwork\\玄学`
        pathInput.spellcheck = false
        Object.assign(pathInput.style, css.input)
        const hint = document.createElement(`div`)
        hint.textContent = `填了路径就以它为迁移目标；路径不存在会自动创建。`
        Object.assign(hint.style, css.hint)

        const warning = document.createElement(`div`)
        warning.textContent = `只迁移会话日志和侧栏归属，不移动工作区里的文件。正在运行的会话会拒绝迁移；已加载但空闲的会话会先关闭。`
        Object.assign(warning.style, css.warning)

        const bar = document.createElement(`div`)
        Object.assign(bar.style, css.bar)
        const cancel = document.createElement(`button`)
        cancel.type = `button`; cancel.textContent = `取消`; Object.assign(cancel.style, css.button)
        const confirm = document.createElement(`button`)
        confirm.type = `button`; confirm.textContent = `迁移`; Object.assign(confirm.style, css.primary)

        const close = (value) => {
          overlay.remove()
          document.removeEventListener(`keydown`, onKey)
          resolveOuter(value)
        }
        cancel.onclick = () => close(null)
        confirm.onclick = () => {
          const path = pathInput.value.trim()
          if (path === `` && (select.disabled || select.value === ``)) {
            pathInput.focus()
            return
          }
          close(path !== `` ? { targetPath: path } : { targetWorkspaceId: select.value })
        }
        const onKey = (event) => { if (event.key === `Escape`) close(null) }
        document.addEventListener(`keydown`, onKey)
        overlay.addEventListener(`click`, (event) => { if (event.target === overlay) close(null) })

        bar.append(cancel, confirm)
        panel.append(title, meta, label, select, divider, pathLabel, pathInput, hint, warning, bar)
        overlay.appendChild(panel)
        document.body.appendChild(overlay)
        ;(choices.length > 0 ? select : pathInput).focus()
      })
    }

    function makeEntry() {
      return function MenuEntry(props) {
        const { displayTitle, useMenuOpenState } = props
        const sessionId = sessionIdOf(props)
        const [menuOpen, setMenuOpen] = useMenuOpenState()
        const [busy, setBusy] = React.useState(false)
        const onClick = async () => {
          if (busy) return
          setMenuOpen(false)
          if (sessionId === undefined) {
            window.alert(`拿不到这个会话的 id。收到的字段：${Object.keys(props).join(', ')}`)
            return
          }
          setBusy(true)
          try {
            const info = await getState(sessionId)
            const target = await pickTarget({ ...info, displayTitle: displayTitle ?? `` })
            if (target === null) return
            const result = await move(sessionId, target)
            const moved = `已迁移到「${result.to.title}」：${result.to.path}\n\n原会话备份：${result.backup}`
            if (window.confirm(`${moved}\n\n刷新界面以更新侧栏？`)) window.location.reload()
          } catch (error) {
            const reason = error instanceof Error ? error.message : String(error)
            window.alert(`迁移失败：${reason}（会话 ${sessionId}）`)
          } finally {
            setBusy(false)
          }
        }
        return h(`button`, {
          type: `button`, role: `menuitem`, disabled: busy,
          onClick,
          style: {
            display: `block`, width: `100%`, textAlign: `left`, background: `transparent`, border: 0,
            font: `inherit`, padding: `7px 12px`, cursor: busy ? `progress` : `pointer`,
            color: `var(--dsw-alias-label-primary, #1b1b1b)`, borderRadius: `6px`,
          },
        }, busy ? `正在读取…` : LABEL)
      }
    }

    const inject = [`slots`]
    function apply(ctx) {
      ctx.slots.inject(`sidebar.workspaces.session.menu.item`, () => ctx.slots.register(
        { name: `sidebar.workspaces.session.menu.item`, id: `dsh-workspace-move`, order: 650 },
        makeEntry(),
      ))
    }

    exports.apply = apply
    exports.inject = inject
    return module.exports
  },
})
