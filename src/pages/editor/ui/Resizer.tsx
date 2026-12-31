export function Resizer(p: { edge: string }) {
  return (
    <div
      class={'resize ' + p.edge}
      onPointerDown={(e) => {
        const el = e.currentTarget
        el.setPointerCapture(e.pointerId)
        el.onpointermove = (ev) => {
          const d =
            p.edge === 'bottom'
              ? innerHeight - ev.clientY - 25
              : p.edge === 'left'
              ? ev.clientX
              : innerWidth - ev.clientX
          const max = p.edge === 'bottom' ? innerHeight * 0.5 : innerWidth * (p.edge === 'left' ? 0.34 : 0.47)
          document.documentElement.style.setProperty(
            '--' + p.edge,
            Math.max(p.edge === 'bottom' ? 130 : 205, Math.min(max, d)) + 'px'
          )
        }
        el.onlostpointercapture = () => {
          el.onpointermove = null
        }
      }}
      onDblClick={() => document.documentElement.style.removeProperty('--' + p.edge)}
    />
  )
}
