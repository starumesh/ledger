import { useEffect, useRef, useState } from 'react'

type Turnstile = {
  render: (box: HTMLElement, options: Record<string, unknown>) => string
  remove: (id: string) => void
}
declare global { interface Window { turnstile?: Turnstile } }

const SITE_KEY = import.meta.env.VITE_TURNSTILE_SITE_KEY?.trim() ?? ''

/** Whether creating an account asks for this check. It does once the site has a key for it. */
export const robotCheckOn = SITE_KEY !== ''

let script: Promise<Turnstile> | null = null

/** Loaded only on the screen that needs it. It has to come from Cloudflare itself, because a copy stops working when they change it. */
function loadTurnstile(): Promise<Turnstile> {
  script ??= new Promise<Turnstile>((resolve, reject) => {
    const tag = document.createElement('script')
    tag.src = 'https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit'
    tag.onload = () => window.turnstile ? resolve(window.turnstile) : reject(new Error('The robot check loaded without its code.'))
    tag.onerror = () => { tag.remove(); reject(new Error('The robot check did not load.')) }
    document.head.append(tag)
  }).catch((error) => {
    // So that opening the screen again tries again.
    script = null
    throw error
  })
  return script
}

/** Cloudflare's "not a robot" check. `onToken` gets proof that works once, for five minutes, or '' when there is none. */
export function RobotCheck({ onToken }: { onToken: (token: string) => void }) {
  const box = useRef<HTMLDivElement>(null)
  const tell = useRef(onToken)
  tell.current = onToken
  const [failed, setFailed] = useState(false)
  useEffect(() => {
    let gone = false
    let widget = ''
    let turnstile: Turnstile | null = null
    tell.current('')
    loadTurnstile().then((loaded) => {
      if (gone || !box.current) return
      turnstile = loaded
      widget = loaded.render(box.current, {
        sitekey: SITE_KEY,
        theme: document.documentElement.dataset.theme === 'dark' ? 'dark' : 'light',
        size: 'flexible',
        callback: (token: string) => { setFailed(false); tell.current(token) },
        'expired-callback': () => tell.current(''),
        'error-callback': (code: string) => {
          console.error('The robot check failed:', code)
          tell.current('')
          setFailed(true)
        },
      })
    }).catch((error) => {
      console.error(error)
      if (!gone) setFailed(true)
    })
    return () => {
      gone = true
      if (widget) turnstile?.remove(widget)
    }
  }, [])
  return (
    <div className="robot-check">
      <div ref={box} />
      {failed && <p className="hint" role="alert">The check that you are not a robot did not load. Check your connection, turn off any ad blocker for this page, then reload it.</p>}
    </div>
  )
}
