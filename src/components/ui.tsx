import { useState, type FormEvent, type ReactNode } from 'react'
import { plainError } from '../services/errors'
import { Icon, kindIcon } from './icons'
import { monthLabel, shiftMonth } from '../lib/format'

export function Button(props: { children: ReactNode; onClick?: () => void; type?: 'button' | 'submit'; disabled?: boolean; tone?: 'primary' | 'ghost' | 'danger' }) {
  return (
    <button className={`btn ${props.tone ?? 'primary'}`} type={props.type ?? 'button'} onClick={props.onClick} disabled={props.disabled}>
      {props.children}
    </button>
  )
}

export function BrandMark() {
  return (
    <span className="brand-mark" aria-hidden="true">
      <Icon name="ledger" />
    </span>
  )
}

export function KindIcon({ type }: { type: string }) {
  return <span className="kind-icon"><Icon name={kindIcon(type)} size={18} /></span>
}

export function MonthNavigator({ monthStart, onMonthChange }: { monthStart: string; onMonthChange: (month: string) => void }) {
  return (
    <div className="month-switch">
      <button type="button" className="month-nav-btn" aria-label="Previous month" title="Previous month" onClick={() => onMonthChange(shiftMonth(monthStart, -1))}>
        <svg width="18" height="18" viewBox="0 0 20 20" aria-hidden="true"><path d="m12.5 4.5-5.5 5.5 5.5 5.5" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" /></svg>
      </button>
      <span>{monthLabel(monthStart)}</span>
      <button type="button" className="month-nav-btn" aria-label="Next month" title="Next month" onClick={() => onMonthChange(shiftMonth(monthStart, 1))}>
        <svg width="18" height="18" viewBox="0 0 20 20" aria-hidden="true"><path d="m7.5 4.5 5.5 5.5-5.5 5.5" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" /></svg>
      </button>
    </div>
  )
}

export function Banner({ tone, children }: { tone: 'error' | 'info' | 'ok'; children: ReactNode }) {
  return <div className={`banner ${tone}`} role={tone === 'error' ? 'alert' : 'status'}>{children}</div>
}

export function Empty({ title, body }: { title: string; body: string }) {
  return (
    <div className="empty">
      <h3>{title}</h3>
      <p>{body}</p>
    </div>
  )
}

export function Status({ value }: { value: string }) {
  return <span className={`status status-${value}`}>{value.replaceAll('_', ' ')}</span>
}

export function Field({ label, children }: { label: string; children: ReactNode }) {
  return (
    <label className="field">
      <span>{label}</span>
      {children}
    </label>
  )
}

export function PasswordInput({ value, onChange, autoComplete }: { value: string; onChange: (value: string) => void; autoComplete: string }) {
  const [shown, setShown] = useState(false)
  return (
    <span className="password-input">
      <input type={shown ? 'text' : 'password'} value={value} onChange={(event) => onChange(event.target.value)} autoComplete={autoComplete} required />
      <button type="button" aria-pressed={shown} aria-label="Show password" onClick={() => setShown(!shown)}><Icon name={shown ? 'eyeOff' : 'eye'} /></button>
    </span>
  )
}

export function Modal({ title, children, onClose }: { title: string; children: ReactNode; onClose: () => void }) {
  return (
    <div className="modal-back" role="presentation" onClick={onClose}>
      <div className="modal" role="dialog" aria-modal="true" aria-label={title} onClick={(event) => event.stopPropagation()}>
        <header>
          <h2>{title}</h2>
          <button type="button" className="icon-btn" onClick={onClose} aria-label="Close">×</button>
        </header>
        {children}
      </div>
    </div>
  )
}

export function FormError({ errors }: { errors: string[] }) {
  if (errors.length === 0) return null
  return <Banner tone="error">{errors.join(' ')}</Banner>
}

export function onSubmit(handler: () => Promise<void>, setBusy: (busy: boolean) => void, setError: (message: string) => void) {
  return async (event: FormEvent) => {
    event.preventDefault()
    setBusy(true)
    setError('')
    try {
      await handler()
    } catch (error) {
      setError(plainError(error))
    } finally {
      setBusy(false)
    }
  }
}
