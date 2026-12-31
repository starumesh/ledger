import { useEffect, useState } from 'react'
import { Icon } from '../../components/icons'
import { listPrivate, setPrivate } from '../../services/family'
import type { Notice } from './entrySheet'
import type { Line } from './lines'

/** What the person keeps from the other one in Family. */
export type Privacy = {
  partner: string
  has: (key: string) => boolean
  toggle: (key: string, name: string) => void
}

const OWN = /^(expense|income|receivable|transfer|card-pay)-[0-9a-f-]{36}$/

/** What a line is kept private by, or null for one that is not the person's own or follows something else. */
export function privateKey(line: Line): string | null {
  if (line.by && line.by !== 'You') return null
  if (line.loanId) return `loan-${line.loanId}`
  return OWN.test(line.key) ? line.key : null
}

/** Undefined while nothing is shared, and while the database cannot keep everything private. `loaded` changes with each load. */
export function usePrivacy({ partner, loaded, change }: {
  partner?: string
  loaded: unknown
  /** Runs a change from the list, then offers to undo it. */
  change: (key: string, run: () => Promise<Notice | null>) => Promise<void>
}): Privacy | undefined {
  const [keys, setKeys] = useState<Set<string> | null>(null)
  useEffect(() => {
    if (!partner || !loaded) return
    let active = true
    listPrivate().then((found) => active && setKeys(found)).catch((err) => console.error('What is private could not be read', err))
    return () => { active = false }
  }, [partner, loaded])
  if (!partner || !keys) return undefined
  return {
    partner,
    has: (key) => keys.has(key),
    toggle: (key, name) => void change(key, async () => {
      const on = !keys.has(key)
      const set = async (next: boolean) => {
        await setPrivate(key, next)
        setKeys((current) => {
          const changed = new Set(current)
          if (next) changed.add(key)
          else changed.delete(key)
          return changed
        })
      }
      await set(on)
      const what = key.startsWith('loan-') ? `${name} and its loan are` : `${name} is`
      return { text: on ? `${what} private. ${partner} does not see ${key.startsWith('loan-') ? 'them' : 'it'}.` : `${what} no longer private.`, undo: () => set(!on) }
    }),
  }
}

/** The lock on a row. It is filled while the row is private. */
export function PrivateButton({ privacy, id, name, busy }: { privacy: Privacy | undefined; id: string | null; name: string; busy: boolean }) {
  if (!privacy || !id) return null
  const on = privacy.has(id)
  const label = on ? `${name} is private. Share it with ${privacy.partner}` : `Keep ${name} private from ${privacy.partner}`
  return <button type="button" className={`edit-icon private-button${on ? ' is-on' : ''}`} aria-pressed={on} aria-label={`Private: ${name}`} title={label} disabled={busy} onClick={() => privacy.toggle(id, name)}><Icon name="lock" size={18} /></button>
}
