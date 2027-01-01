/* Runs on the live Ledger each time it loads inside the Android app. In a browser it is not there. */
(() => {
  if (window.ledgerPhone) return
  const phone = (method, options) => window.Capacitor?.nativePromise?.('LedgerPhone', method, options) ?? Promise.resolve()

  /** Anything open on top of a screen. All of them close with Escape. One that is only still sliding away does not count. */
  const top = () => document.querySelector('[role="dialog"]:not(.is-leaving *), .reminders')
  window.ledgerPhone = {
    /** Whether something was open, in which case the back button has done its work. */
    closeTop() {
      const open = top()
      if (!open) return false
      const from = open.contains(document.activeElement) ? document.activeElement : document.body
      from.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))
      return true
    },
  }

  const root = document.documentElement
  const tellTheme = () => phone('setDark', { dark: root.dataset.theme === 'dark' }).catch((error) => console.error('Coloring the bars failed', error))
  tellTheme()
  new MutationObserver(tellTheme).observe(root, { attributeFilter: ['data-theme'] })

  // A browser downloads a file when a link to it is clicked. Inside an app nothing happens, so the phone is asked to save it.
  const click = HTMLAnchorElement.prototype.click
  HTMLAnchorElement.prototype.click = function () {
    if (!this.download || !this.href.startsWith('blob:')) return click.call(this)
    const name = this.download
    void fetch(this.href).then((file) => file.blob()).then((blob) => new Promise((resolve, reject) => {
      const reader = new FileReader()
      reader.onload = () => resolve({ name, type: blob.type.split(';')[0], data: String(reader.result).split(',')[1] ?? '' })
      reader.onerror = () => reject(reader.error)
      reader.readAsDataURL(blob)
    })).then((file) => phone('save', file)).catch((error) => {
      console.error('Saving a file failed', error)
      window.alert('The file was not saved. Try again, or choose another place for it.')
    })
  }

  // An app can stay open for days. Coming back to it after half an hour loads the newest Ledger, unless a form is open.
  let left = 0
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') left = Date.now()
    else if (left && Date.now() - left > 30 * 60_000 && !top()) window.location.reload()
  })
})()
