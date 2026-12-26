import { Icon, type IconName } from './icons'

/** A switch in the top bar. The icon on its knob says what it is for. */
export function TopSwitch({ icon, label, title, on, onChange }: { icon: IconName; label: string; title: string; on: boolean; onChange: (on: boolean) => void }) {
  return (
    <button type="button" className="top-switch" role="switch" aria-checked={on} aria-label={label} title={title} onClick={() => onChange(!on)}>
      <span><i><Icon name={icon} size={15} /></i></span>
    </button>
  )
}
