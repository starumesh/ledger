/** The switch that shares all of a person's entries, accounts, cards, loans and savings pots at once. Once linked, each pot has a switch of its own. */
export function EverythingChoice({ checked, linked, name, disabled, onChange }: { checked: boolean; linked?: boolean; name: string; disabled?: boolean; onChange: (on: boolean) => void }) {
  return (
    <div className="family-everything">
      <label className="family-switch"><input type="checkbox" role="switch" checked={checked} disabled={disabled} onChange={(event) => onChange(event.target.checked)} /><span>Share everything</span></label>
      <p>{checked ? `${name} sees every entry you do not mark as private${linked ? ', all your accounts, cards and loans, and the savings pots switched on below' : ' and all your accounts, cards and loans, and savings pots with what they hold. Account balances stay hidden'}.` : linked ? `${name} sees only what you switch on below.` : `${name} sees your bills from this month on. You can pick more in Settings once you are linked.`}</p>
    </div>
  )
}
