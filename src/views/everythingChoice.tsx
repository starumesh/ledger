/** The switch that shares all of a person's entries, accounts, cards and loans at once. */
export function EverythingChoice({ checked, name, disabled, onChange }: { checked: boolean; name: string; disabled?: boolean; onChange: (on: boolean) => void }) {
  return (
    <div className="family-everything">
      <label className="family-switch"><input type="checkbox" role="switch" checked={checked} disabled={disabled} onChange={(event) => onChange(event.target.checked)} /><span>Share everything</span></label>
      <p>{checked ? `${name} sees every entry you do not mark as private, and all your accounts, cards and loans.` : `${name} sees your bills, and all entries of the accounts, cards and loans you pick.`}</p>
    </div>
  )
}
