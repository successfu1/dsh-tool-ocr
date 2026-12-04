// dsh-tool-ocr — browser half: the OCR settings card.
//
// The card is contributed to two seats of the Plugins page, so it is reachable
// from the bundle's page and from the plugin row that the profile actually
// runs (`<package>#tool-ocr`):
//
//   * `plugins.row.config`  — the row's own configuration page;
//   * `plugins.bundle.config` — the package page, for when the row is not in
//     the installed list yet.
//
// Everything the card shows comes from the Host route `/dsh-tool-ocr/settings`:
// the Host owns the field list, the bounds, the validation, the persistence,
// and the copy. The copy lives in the plugin's `locale/<tag>.json` files, and
// the card sends the interface language it is in — so a new interface language
// is a new locale file, not a new branch in this bundle.
//
// The module is a classic client bundle (client-modules protocol): it registers
// a factory with `window.__ModuleLoader__` and returns apply().
window.__ModuleLoader__.load({
  id: '@successfu1/dsh-tool-ocr',
  factory: (require) => {
    const PACKAGE = '@successfu1/dsh-tool-ocr'
    const ENDPOINT = '/dsh-tool-ocr/settings'
    const ROW_ID = 'tool-ocr'
    // Only the two states that render before the Host has answered need copy
    // here; every label below comes from the Host in the interface language.
    const BOOT_COPY = {
      en: { loading: 'Loading settings…', unavailable: 'Settings are unavailable: the OCR plugin does not answer on this Host.' },
      ru: { loading: 'Загружаю настройки…', unavailable: 'Настройки недоступны: плагин OCR не отвечает на этом хосте.' },
      zh: { loading: '正在加载设置…', unavailable: '设置不可用：OCR 插件未在此主机上响应。' },
    }

    const React = require('react')
    const h = React.createElement

    // `useId` arrived in React 18; the host ships 18, and the fallback keeps a
    // stray older runtime rendering labels instead of blanking the slot.
    const useStableId = typeof React.useId === 'function' ? React.useId : () => 'ocr-card'

    // --- pure helpers (also used by the offline test suite) ------------------

    /** Boot copy for a language, falling back to English. */
    function bootCopy(language) {
      const tag = String(language ?? '').split('-')[0].toLowerCase()
      return BOOT_COPY[tag] ?? BOOT_COPY.en
    }

    /**
     * A translator over the copy the Host served.
     *
     * @param strings - `{ key: text }` from the route, already in the right language.
     * @param language - language used for the boot states only.
     * @returns `(key) => text`, falling back to the key so a missing entry is visible.
     */
    function translator(strings, language) {
      const boot = bootCopy(language)
      return (key) => {
        const value = strings?.[key]
        if (typeof value === 'string' && value !== '') return value
        if (typeof boot[key] === 'string') return boot[key]
        return key
      }
    }

    /** The one-line summary the Plugins list shows for this row. */
    function summaryText(values, t) {
      const read = typeof t === 'function' ? t : key => key
      const language = values?.language === undefined || values.language === ''
        ? read('summaryAuto')
        : values.language
      const vlm = values?.['vlm.enabled'] === true ? read('vlmOn') : read('vlmOff')
      return `${read('summaryAccuracy')}: ${values?.accuracy ?? '—'} · ${read('summaryLanguage')}: ${language} · ${vlm}`
    }

    /** Fields the card renders, in the order the Host served them. */
    function fieldList(state) {
      return Array.isArray(state?.fields) ? state.fields : []
    }

    /** A draft map of every served field, taken from the accepted values. */
    function draftFrom(state) {
      const draft = {}
      for (const field of fieldList(state)) {
        const value = state?.values?.[field.key]
        draft[field.key] = value === undefined ? field.default : value
      }
      return draft
    }

    /** Query one language's copy out of the same route. */
    function endpointFor(language) {
      return typeof language === 'string' && language !== ''
        ? `${ENDPOINT}?lang=${encodeURIComponent(language)}`
        : ENDPOINT
    }

    // --- card ----------------------------------------------------------------

    function OcrSettingsCard(props) {
      const view = props.view === 'summary' ? 'summary' : 'page'
      // The locale service appears after the client-locale plugin's own async
      // start, so these accessors are read at call time, never captured.
      const readLanguage = () => (typeof props.language === 'function' ? props.language() : 'en')
      const subscribeLocale = typeof props.subscribeLocale === 'function'
        ? props.subscribeLocale
        : () => () => {}
      const [language, setLanguage] = React.useState(readLanguage)
      const [state, setState] = React.useState({ status: 'loading' })
      const [draft, setDraft] = React.useState({})
      const [save, setSave] = React.useState({ status: 'idle' })
      const [problems, setProblems] = React.useState([])
      const formId = useStableId()
      const t = translator(state.strings, state.language ?? language)

      // A language switch re-renders the card immediately and refetches the copy.
      React.useEffect(() => subscribeLocale(() => { setLanguage(readLanguage()) }), [])
      React.useEffect(() => {
        let alive = true
        const load = async () => {
          try {
            const response = await fetch(endpointFor(language), { credentials: 'same-origin' })
            if (!response.ok) throw new Error(`HTTP ${response.status}`)
            const payload = await response.json()
            if (!alive) return
            setState({ status: 'ready', ...payload })
            setDraft(draftFrom(payload))
          } catch (error) {
            if (!alive) return
            setState({ status: 'unavailable', error: String((error && error.message) || error) })
          }
        }
        void load()
        return () => { alive = false }
      }, [language])

      if (view === 'summary') {
        if (state.status !== 'ready') return h('span', { className: 'ocr-card-summary' }, '')
        return h('span', { className: 'ocr-card-summary' }, summaryText(draft, translator(state.strings, language)))
      }

      if (state.status === 'loading') {
        return h('p', { className: 'ocr-card-note' }, t('loading'))
      }
      if (state.status !== 'ready') {
        return h('p', { className: 'ocr-card-note ocr-card-error', role: 'alert' }, t('unavailable'))
      }

      const fields = fieldList(state)
      const storage = state.storage ?? {}
      const readiness = state.readiness ?? {}
      const update = state.update ?? {}

      const submit = async (event) => {
        if (event && typeof event.preventDefault === 'function') event.preventDefault()
        setSave({ status: 'saving' })
        setProblems([])
        try {
          const response = await fetch(endpointFor(language), {
            method: 'POST',
            credentials: 'same-origin',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ values: draft, language }),
          })
          const payload = await response.json().catch(() => ({}))
          if (payload.values !== undefined) {
            setState(previous => ({ ...previous, ...payload }))
            setDraft(draftFrom({ ...state, values: payload.values }))
          }
          const rejected = Array.isArray(payload.problems) ? payload.problems : []
          setProblems(rejected)
          setSave({ status: response.ok && rejected.length === 0 ? 'saved' : 'failed' })
        } catch (error) {
          setSave({ status: 'failed', error: String((error && error.message) || error) })
        }
      }

      const change = (key, value) => {
        setSave({ status: 'idle' })
        setDraft(previous => ({ ...previous, [key]: value }))
      }

      const restoreDefaults = () => {
        setSave({ status: 'idle' })
        setProblems([])
        setDraft(draftFrom({ values: state.defaults, fields }))
      }

      return h(React.Fragment, null,
        h('style', { key: 'css' }, CARD_CSS),
        h('form', { className: 'ocr-card', onSubmit: submit },
          h('p', { className: 'ocr-card-intro' }, t('intro')),
          ...fields.map(field => renderField({ field, value: draft[field.key], t, id: `${formId}-${field.key}`, onChange: change })),
          problems.length === 0 ? null : h('div', { key: 'problems', className: 'ocr-card-problems', role: 'alert' },
            h('p', null, t('problems')),
            h('ul', null, problems.map(problem => h('li', { key: `${problem.field}:${problem.message}` },
              h('code', null, fieldLabel(t, problem.field, fields)), ` — ${problem.message}`)))),
          h('div', { key: 'actions', className: 'ocr-card-actions' },
            h('button', { type: 'submit', className: 'ocr-card-button ocr-card-primary', disabled: save.status === 'saving' },
              save.status === 'saving' ? t('saving') : t('save')),
            h('button', { type: 'button', className: 'ocr-card-button', onClick: restoreDefaults }, t('resetDefaults')),
            h('span', { className: `ocr-card-status ocr-card-${save.status}`, role: 'status' },
              save.status === 'saved' ? t('saved') : save.status === 'failed' ? t('saveFailed') : '')),
          h('p', { key: 'meta', className: 'ocr-card-meta' },
            `${t('storage')}: ${storage.path ?? '—'} — ${storage.saved ? t('storageSaved') : t('storagePatch')}`,
            h('br'),
            readiness.engine ? t('engineReady') : t('engineMissing'),
            update.available ? [h('br', { key: 'u-br' }), h('span', { key: 'u', className: 'ocr-card-update' },
              `${t('updateAvailable')} ${update.latest} ${t('updateHint')}`)] : null)))
    }

    /**
     * The translated label of one field key.
     *
     * Rejected fields are named by their path (`vlm.baseUrl`); the card shows the
     * same label the field has, not the raw path. The mapping comes from the
     * field list the Host served, so it cannot drift from the form.
     *
     * @param t - translator over the served copy.
     * @param key - the rejected field's path.
     * @param fields - the field list the Host served.
     */
    function fieldLabel(t, key, fields) {
      const field = (Array.isArray(fields) ? fields : []).find(candidate => candidate.key === key)
      if (field === undefined) return String(key ?? '')
      const copy = t(field.labelKey)
      return copy === field.labelKey ? String(key) : copy
    }

    /** One labeled control. */
    function renderField({ field, value, t, id, onChange }) {
      const label = t(field.labelKey)
      const help = t(field.helpKey)
      const description = `${id}-help`
      let control
      if (field.kind === 'select') {
        control = h('select', {
          id,
          className: 'ocr-card-input',
          'aria-describedby': description,
          value: value ?? field.default ?? '',
          onChange: event => onChange(field.key, event.target.value),
        }, (field.options ?? []).map(option => h('option', { key: option, value: option }, option)))
      } else if (field.kind === 'switch') {
        const checked = value === true
        control = h('button', {
          id,
          type: 'button',
          role: 'switch',
          className: 'ocr-card-switch',
          'aria-checked': checked ? 'true' : 'false',
          'aria-label': label,
          'aria-describedby': description,
          onClick: () => onChange(field.key, !checked),
        })
      } else {
        control = h('input', {
          id,
          type: field.kind === 'number' ? 'number' : 'text',
          className: 'ocr-card-input',
          'aria-describedby': description,
          value: value ?? '',
          placeholder: field.placeholder,
          ...(field.kind === 'number' ? { min: field.min, max: field.max, step: field.step } : {}),
          onChange: event => onChange(field.key, event.target.value),
        })
      }
      return h('div', {
        key: field.key,
        className: field.kind === 'switch' ? 'ocr-card-field ocr-card-field-switch' : 'ocr-card-field',
      },
      h('div', { className: 'ocr-card-label' }, h('label', { htmlFor: id }, label), control),
      h('p', { id: description, className: 'ocr-card-help' }, help))
    }

    // --- styles --------------------------------------------------------------
    // Only theme tokens, each with a literal fallback, so a renamed token
    // degrades the look instead of breaking the card. The switch keeps a
    // visible track and knob in both themes: it is the only control whose state
    // has no text of its own.
    const CARD_CSS = `
      .ocr-card{display:flex;flex-direction:column;gap:14px;margin:0;font-size:13px;line-height:1.5}
      .ocr-card-summary{color:var(--dsw-alias-label-secondary,#666);font-size:13px}
      .ocr-card-intro{margin:0;color:var(--dsw-alias-label-secondary,#666);font-size:12.5px}
      .ocr-card-note{margin:0;color:var(--dsw-alias-label-secondary,#666);font-size:13px}
      .ocr-card-error{color:var(--dsw-alias-state-error-primary,#e5484d)}
      .ocr-card-field{display:flex;flex-direction:column;gap:4px}
      .ocr-card-label{display:flex;flex-direction:column;gap:6px;align-items:flex-start}
      .ocr-card-field-switch .ocr-card-label{flex-direction:row;align-items:center;justify-content:space-between;gap:16px;width:100%;max-width:440px}
      .ocr-card-label label{font-weight:500;color:var(--dsw-alias-label-primary,#111)}
      .ocr-card-help{margin:0;color:var(--dsw-alias-label-tertiary,#888);font-size:12px}
      .ocr-card-input{min-width:260px;max-width:100%;min-height:30px;padding:0 10px;border:1px solid var(--dsw-alias-border-l2,rgba(128,128,128,.4));border-radius:6px;background:transparent;color:inherit;font:inherit;font-size:13px;box-sizing:border-box}
      .ocr-card-input:focus-visible{outline:2px solid var(--dsw-alias-brand-primary,#4c8dff);outline-offset:1px}
      .ocr-card-switch{position:relative;width:40px;height:24px;flex:none;padding:0;border-radius:12px;border:1px solid var(--dsw-alias-border-l2,rgba(128,128,128,.55));background:var(--dsw-alias-fill-secondary,rgba(127,127,127,.22));cursor:pointer;transition:background .12s,border-color .12s}
      .ocr-card-switch::after{content:'';position:absolute;top:3px;left:3px;width:16px;height:16px;border-radius:50%;background:var(--dsw-alias-bg-layer-1,#fff);box-shadow:0 1px 2px rgba(0,0,0,.28);transition:transform .12s}
      .ocr-card-switch[aria-checked="true"]{background:var(--dsw-alias-brand-primary,#4c8dff);border-color:var(--dsw-alias-brand-primary,#4c8dff)}
      .ocr-card-switch[aria-checked="true"]::after{transform:translateX(16px)}
      .ocr-card-switch:focus-visible{outline:2px solid var(--dsw-alias-brand-primary,#4c8dff);outline-offset:2px}
      .ocr-card-actions{display:flex;align-items:center;gap:10px;flex-wrap:wrap;padding-top:4px}
      .ocr-card-button{min-height:30px;padding:0 12px;border:1px solid var(--dsw-alias-border-l2,rgba(128,128,128,.4));background:var(--dsw-alias-fill-elevated,rgba(127,127,127,.08));color:var(--dsw-alias-label-primary,inherit);border-radius:8px;font-size:13px;cursor:pointer}
      .ocr-card-button:hover{border-color:var(--dsw-alias-border-l3,rgba(128,128,128,.55))}
      .ocr-card-primary{background:var(--dsw-alias-brand-primary,#4c8dff);border-color:var(--dsw-alias-brand-primary,#4c8dff);color:var(--dsw-alias-label-inverse,#fff)}
      .ocr-card-button[disabled]{opacity:.6;cursor:default}
      .ocr-card-status{font-size:12px;color:var(--dsw-alias-label-tertiary,#888);min-height:16px}
      .ocr-card-saved{color:var(--dsw-alias-state-success-primary,#2f9e44)}
      .ocr-card-failed{color:var(--dsw-alias-state-error-primary,#e5484d)}
      .ocr-card-meta{margin:0;font-size:12px;color:var(--dsw-alias-label-tertiary,#888);word-break:break-all}
      .ocr-card-problems{margin:0;padding:8px 10px;border-radius:8px;border:1px solid var(--dsw-alias-state-error-primary,#e5484d);color:var(--dsw-alias-state-error-primary,#e5484d);font-size:12px}
      .ocr-card-problems p{margin:0 0 4px}
      .ocr-card-problems ul{margin:0;padding-left:18px}
    `

    // --- plugin --------------------------------------------------------------

    return {
      name: 'dsh-tool-ocr-client',
      // `locale` is deliberately NOT a hard dependency: the locale client plugin
      // provides its service after an async start, so a plugin that injects it
      // would simply never activate in a slow boot. The card reads the service
      // through the inject face below and follows it when it appears.
      inject: ['slots'],
      apply(ctx) {
        // The locale service is resolved at call time, never captured at apply
        // time: the client-locale plugin provides it after an async start, so a
        // card mounted before that moment must still switch to the interface
        // language once the service arrives. Listeners are therefore held here
        // and re-announced on adoption.
        let locale
        let stopService
        const listeners = new Set()
        const notify = () => {
          for (const listener of [...listeners]) {
            try {
              listener()
            } catch {
              // One throwing card must not stop the others from switching.
            }
          }
        }
        const adopt = (service) => {
          locale = service
          if (typeof service?.subscribe !== 'function') return
          stopService?.()
          stopService = service.subscribe(notify)
          // A card mounted with the boot copy switches now.
          notify()
        }
        const current = typeof ctx.get === 'function' ? ctx.get('locale') : undefined
        if (current !== undefined) adopt(current)
        else if (typeof ctx.inject === 'function') ctx.inject(['locale'], sub => adopt(sub.locale))

        const language = () => {
          try {
            return locale?.getSnapshot?.().active ?? 'en'
          } catch {
            return 'en'
          }
        }
        const subscribeLocale = (listener) => {
          if (typeof listener !== 'function') return () => {}
          listeners.add(listener)
          return () => { listeners.delete(listener) }
        }
        const inject = () => ({ language, subscribeLocale })

        const slots = typeof ctx.get === 'function' ? ctx.get('slots') : undefined
        if (!slots) return
        ctx.effect(() => {
          const disposers = [
            slots.inject('plugins.row.config', () => slots.register({
              name: 'plugins.row.config',
              key: `${PACKAGE}#${ROW_ID}`,
              inject,
            }, OcrSettingsCard)),
            slots.inject('plugins.bundle.config', () => slots.register({
              name: 'plugins.bundle.config',
              key: PACKAGE,
              inject,
            }, OcrSettingsCard)),
          ]
          return () => { for (const dispose of disposers) dispose() }
        })
      },
      // Exported for the offline test suite; the browser plugin registry reads
      // only name/inject/apply.
      internals: {
        PACKAGE,
        ENDPOINT,
        ROW_ID,
        BOOT_COPY,
        OcrSettingsCard,
        translator,
        summaryText,
        fieldLabel,
        fieldList,
        draftFrom,
        endpointFor,
        bootCopy,
        cardCss: CARD_CSS,
      },
    }
  },
})
