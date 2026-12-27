import { useEffect, useState } from 'react'
import { checkAgain } from '../services/supabaseClient'
import { useReach } from '../services/reach'

/** Must stay true of a pause, of any other outage, and of someone whose own connection is the trouble. */
const TEXT = {
  resting: { title: 'Ledger is resting', text: 'It cannot be reached right now. This does not remove anything you have already saved. If you were saving something just now, check it once Ledger is back. Please try again later.' },
  offline: { title: 'You seem to be offline', text: 'Ledger needs an internet connection. This does not remove anything you have already saved. Check your connection, then try again.' },
}

/** Shown while Ledger cannot be reached. */
export function RestingNotice() {
  const reach = useReach()
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    if (reach === 'ok') return
    // Coming back online, or back to the app, is a good moment to look again.
    const look = () => { if (document.visibilityState === 'visible') void checkAgain() }
    window.addEventListener('online', look)
    document.addEventListener('visibilitychange', look)
    return () => {
      window.removeEventListener('online', look)
      document.removeEventListener('visibilitychange', look)
    }
  }, [reach])

  if (reach === 'ok') return null
  return (
    <section className="banner info resting" role="status">
      <strong>{TEXT[reach].title}</strong>
      <p>{TEXT[reach].text}</p>
      <button type="button" className="text-btn" disabled={busy} onClick={() => { setBusy(true); void checkAgain().finally(() => setBusy(false)) }}>{busy ? 'Checking…' : 'Try again'}</button>
    </section>
  )
}
