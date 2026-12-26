import { Icon } from '../components/icons'
import { usePopover } from '../components/ui'

/**
 * The visibility icon in the top bar. On its own it hides or shows amounts with one tap.
 * While two people are linked it opens a small menu, with one switch for amounts and one for Family.
 */
export function Visibility({ hidden, onHidden, partner, family, onFamily }: { hidden: boolean; onHidden: () => void; partner: string | null; family: boolean; onFamily: (family: boolean) => void }) {
  const { open, setOpen, area, opener } = usePopover()
  const icon = <Icon name={hidden ? 'eyeOff' : 'eye'} />
  if (!partner) return <button type="button" className="tool-btn" aria-pressed={hidden} aria-label="Hide amounts" title={hidden ? 'Show amounts' : 'Hide amounts'} onClick={onHidden}>{icon}</button>
  return (
    <div className="visibility" ref={area}>
      <button ref={opener} type="button" className="tool-btn" aria-label={['What to show', hidden && 'amounts hidden', family && 'Family on'].filter(Boolean).join(', ')} title="What to show" aria-expanded={open} aria-controls="visibility-menu" onClick={() => setOpen(!open)}>
        {icon}
        {family && <span className="visibility-family" aria-hidden="true"><Icon name="family" size={12} /></span>}
      </button>
      {open && (
        <div className="visibility-menu" id="visibility-menu" role="group" aria-label="What to show">
          <label className="switch-row"><span>Hide amounts<small>Covers every figure with dots</small></span><input type="checkbox" role="switch" aria-label="Hide amounts" checked={hidden} onChange={onHidden} /></label>
          <label className="switch-row"><span>Family<small>{family ? `What you and ${partner} share` : 'Showing only yours'}</small></span><input type="checkbox" role="switch" aria-label="Family" checked={family} onChange={(event) => onFamily(event.target.checked)} /></label>
        </div>
      )}
    </div>
  )
}
