import { Field } from '../components/ui'
import { CADENCES, type Cadence, type ScheduleDraft } from '../domain/recurring'

/** How often something repeats. An older weekly one can stay as it is. */
export function RepeatsField({ value, weekly = false, onChange }: { value: Cadence; weekly?: boolean; onChange: (value: Cadence) => void }) {
  return <Field label="Repeats"><select value={value} onChange={(event) => onChange(event.target.value as Cadence)}>{weekly && <option value="weekly">Weekly</option>}{CADENCES.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}</select></Field>
}

/** How often and when. `canChoose` is false while only the earlier choices can be saved. */
export function ScheduleFields({ draft, weekly, canChoose, onChange }: { draft: ScheduleDraft; weekly?: boolean; canChoose: boolean; onChange: (patch: Partial<ScheduleDraft>) => void }) {
  return <>
    {canChoose && <RepeatsField value={draft.cadence} weekly={weekly} onChange={(cadence) => onChange({ cadence })} />}
    {draft.cadence === 'monthly' && <Field label="Day of the month"><input type="number" min={1} max={31} value={draft.day} onChange={(event) => onChange({ day: event.target.value })} /></Field>}
    {canChoose && !['weekly', 'monthly'].includes(draft.cadence) && <Field label="Next payment"><input type="date" value={draft.next} onChange={(event) => onChange({ next: event.target.value })} /></Field>}
  </>
}
