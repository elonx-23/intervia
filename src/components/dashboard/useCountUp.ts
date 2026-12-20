import * as React from 'react'

// Fait glisser un nombre jusqu'à sa nouvelle valeur (au lieu de l'afficher d'un
// coup) : on voit les chiffres bouger quand de nouvelles données arrivent.
// Aucune animation si l'utilisateur a demandé moins de mouvement.
export function useCountUp(target: number, duration = 700) {
  const [value, setValue] = React.useState(target)
  const from = React.useRef(target)

  React.useEffect(() => {
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches || from.current === target) {
      from.current = target
      setValue(target)
      return
    }
    const start = from.current
    const t0 = performance.now()
    let frame = 0
    const tick = (now: number) => {
      const p = Math.min(1, (now - t0) / duration)
      const eased = 1 - (1 - p) ** 3
      setValue(start + (target - start) * eased)
      if (p < 1) frame = requestAnimationFrame(tick)
      else from.current = target
    }
    frame = requestAnimationFrame(tick)
    return () => {
      cancelAnimationFrame(frame)
      from.current = target
    }
  }, [target, duration])

  return value
}

// Instant courant, rafraîchi chaque seconde (« mis à jour il y a 12 s »).
export function useNow(intervalMs = 1000) {
  const [now, setNow] = React.useState(() => Date.now())
  React.useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), intervalMs)
    return () => clearInterval(id)
  }, [intervalMs])
  return now
}
