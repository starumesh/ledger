import { useState } from 'react'
import { Button, Field } from '../components/ui'
import { accountType, accountTypesFor, hasDigits, type AccountKind } from '../domain/accounts'
import { savedDigits, typedDigits } from '../domain/lastFour'
import type { JointStatus } from '../domain/joint'
import { formatDate, parseNonNegativeAmount, todayIso } from '../lib/format'
import { plainError } from '../services/errors'
import { inviteJoint } from '../services/joint'
import type { Account } from '../services/repository'
import * as api from '../services/repository'
import { JointFields } from './joint'

export const SHORT_DIGITS = 'Enter all of the last 4 digits, or leave them blank.'

export function DigitsInput({ value, onChange, inline = false }: { value: string; onChange: (digits: string) => void; inline?: boolean }) {
  return <input className={inline ? 'inline-input' : undefined} aria-label={inline ? 'Last 4 digits' : undefined} inputMode="numeric" autoComplete="off" placeholder={inline ? 'Optional' : 'e.g. 4321'} value={value} onChange={(event) => onChange(typedDigits(event.target.value))} />
}

/** Adds an account, or changes the one given. The flags are false while the database cannot store those parts yet. */
export function AccountEditor({ account, storesDigits, storesTypes, joint, onCancel, onSaved, onError }: {
  account: Account | null
  storesDigits: boolean
  storesTypes: boolean
  /** Null while joint accounts cannot be stored yet. */
  joint: JointStatus | null
  onCancel: () => void
  /** `message` is what to say instead of that it was saved, and `problem` what did not work after that. */
  onSaved: (message?: string, problem?: string) => Promise<void>
  onError: (message: string) => void
}) {
  const [name, setName] = useState(account?.name ?? '')
  const [kind, setKind] = useState<AccountKind>(account?.kind ?? 'bank')
  const [digits, setDigits] = useState(account?.lastFour ?? '')
  const [opening, setOpening] = useState(account?.openingBalance.replace('-', '') ?? '0')
  /** Whether the opening balance is money owed to the bank. */
  const [owes, setOwes] = useState(account ? account.openingBalance.startsWith('-') : true)
  const [limit, setLimit] = useState(account?.overdraftLimit ?? '')
  const [openingOn, setOpeningOn] = useState(account?.openingOn ?? '')
  const [enabled, setEnabled] = useState(account?.enabled ?? true)
  const [busy, setBusy] = useState(false)
  /** The username to invite, or null while the account is not to be joint. */
  const [invite, setInvite] = useState<string | null>(null)
  const overdraft = kind === 'overdraft'
  const plain = (text: string) => parseNonNegativeAmount(text.replace(/[,\s₹]/g, ''))

  const save = async () => {
    const amount = plain(opening)
    if (!name.trim() || !amount) return onError('Enter an account name and a valid opening balance.')
    const zero = Number(amount) === 0
    if (!overdraft && owes && account && !zero) return onError('This account started with money owed, which only an overdraft can. Enter the balance it really started with, or keep it as an overdraft.')
    const allowed = limit.trim() ? plain(limit) : null
    if (overdraft && limit.trim() && !allowed) return onError('Enter a valid limit, or leave it blank.')
    const lastFour = !storesDigits ? undefined : hasDigits(kind) ? savedDigits(digits) : null
    if (storesDigits && lastFour === undefined) return onError(SHORT_DIGITS)
    if (invite !== null && !invite.trim()) return onError('Enter the username of the person to invite, or switch off Joint account.')
    setBusy(true)
    try {
      const id = await api.saveAccount({
        id: account?.id, name, kind, enabled, lastFour,
        openingBalance: overdraft && owes && !zero ? `-${amount}` : amount,
        openingOn: openingOn || account?.openingOn || todayIso(),
        overdraftLimit: storesTypes ? (overdraft ? allowed : null) : undefined,
      })
      if (invite === null || !enabled) return await onSaved()
      try {
        await inviteJoint(id, invite)
      } catch (err) {
        return await onSaved('', `The account is saved, but the invite was not sent. ${plainError(err)}`)
      }
      await onSaved('Account saved. If this person uses Ledger, they’ll see your invite.')
    } catch (err) {
      onError(plainError(err))
      setBusy(false)
    }
  }

  const together = joint && <JointFields account={account} status={joint} invite={invite} onInvite={setInvite} onChanged={(message) => onSaved(message)} onError={onError} />
  // Only the one who made a joint account can change the rest.
  if (account?.joint && !account.joint.mine) return <div className="settings-account-editor"><h3>{account.name}</h3>{together}<div className="settings-account-actions"><Button type="button" tone="ghost" onClick={onCancel}>Close</Button></div></div>

  return (
    <div className={`settings-account-editor${account ? '' : ' settings-account-add'}`}>
      <Field label="Account name"><input value={name} onChange={(event) => setName(event.target.value)} /></Field>
      <Field label="Type"><select value={kind} onChange={(event) => { setKind(event.target.value as AccountKind); if (!account) setOwes(true) }}>{accountTypesFor(account?.kind ?? kind, storesTypes).map((type) => <option key={type.id} value={type.id}>{type.label}</option>)}</select></Field>
      <p className="hint">{accountType(kind).hint}</p>
      {storesDigits && hasDigits(kind) && <Field label="Last 4 digits (optional)"><DigitsInput value={digits} onChange={setDigits} /></Field>}
      {overdraft && <Field label="Opening balance is"><select value={owes ? 'owe' : 'have'} onChange={(event) => setOwes(event.target.value === 'owe')}><option value="owe">Money I owe</option><option value="have">Money I have</option></select></Field>}
      <Field label="Opening balance"><input inputMode="decimal" value={opening} onChange={(event) => { setOpening(event.target.value); if (!overdraft) setOwes(false) }} /></Field>
      {overdraft && <Field label="Overdraft limit (optional)"><input inputMode="decimal" value={limit} onChange={(event) => setLimit(event.target.value)} /></Field>}
      <Field label="Opening date (optional)"><input type="date" value={openingOn} onChange={(event) => setOpeningOn(event.target.value)} /></Field>
      {!openingOn && <p className="hint">{account ? `Left blank, it stays ${formatDate(account.openingOn)}.` : 'Left blank, the opening balance is what the account holds today. Entries dated before then do not change it.'}</p>}
      {account && <label className="settings-option settings-account-enabled"><input type="checkbox" checked={enabled} onChange={(event) => setEnabled(event.target.checked)} /><span>Available for new entries</span></label>}
      {together}
      <div className="settings-account-actions"><Button type="button" tone="ghost" onClick={onCancel}>Cancel</Button><Button type="button" disabled={busy} onClick={() => void save()}>Save account</Button></div>
    </div>
  )
}
