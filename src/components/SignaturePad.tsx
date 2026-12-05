import * as React from 'react'

export interface SignaturePadHandle {
  clear: () => void
  toDataURL: () => string
  isEmpty: () => boolean
}

// Image envoyée : recadrée sur le trait et réduite à 600 px au plus. La zone
// entière d'un téléphone (écran ×3) pesait 50 à 70 Ko, trop lourd à envoyer
// avec un mauvais réseau. Le trait reste net dans le PDF (cadre de 44 mm).
function trimmedSignature(canvas: HTMLCanvasElement) {
  const { width: w, height: h } = canvas
  const ctx = canvas.getContext('2d')
  if (!ctx || !w || !h) return canvas.toDataURL('image/png')
  const data = ctx.getImageData(0, 0, w, h).data
  let x0 = w
  let y0 = h
  let x1 = -1
  let y1 = -1
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      if (data[(y * w + x) * 4 + 3] > 20) {
        if (x < x0) x0 = x
        if (x > x1) x1 = x
        if (y < y0) y0 = y
        if (y > y1) y1 = y
      }
    }
  }
  if (x1 < 0) return canvas.toDataURL('image/png')
  const pad = Math.round(Math.max(x1 - x0, y1 - y0) * 0.04) + 4
  x0 = Math.max(0, x0 - pad)
  y0 = Math.max(0, y0 - pad)
  x1 = Math.min(w, x1 + pad + 1)
  y1 = Math.min(h, y1 + pad + 1)
  const scale = Math.min(1, 600 / Math.max(x1 - x0, y1 - y0))
  const out = document.createElement('canvas')
  out.width = Math.max(1, Math.round((x1 - x0) * scale))
  out.height = Math.max(1, Math.round((y1 - y0) * scale))
  out.getContext('2d')?.drawImage(canvas, x0, y0, x1 - x0, y1 - y0, 0, 0, out.width, out.height)
  return out.toDataURL('image/png')
}

// Zone de signature au doigt (ou à la souris). Le dessin suit exactement le
// doigt même si la zone change de taille (rotation, barre de Safari) : la
// toile est redimensionnée en gardant ce qui a déjà été signé.
export const SignaturePad = React.forwardRef<SignaturePadHandle, { className?: string; onChange?: (hasDrawn: boolean) => void }>(
  function SignaturePad({ className, onChange }, ref) {
    const canvasRef = React.useRef<HTMLCanvasElement>(null)
    const drawing = React.useRef(false)
    const hasDrawn = React.useRef(false)
    const onChangeRef = React.useRef(onChange)
    React.useEffect(() => {
      onChangeRef.current = onChange
    }, [onChange])

    const setupContext = (canvas: HTMLCanvasElement) => {
      const ctx = canvas.getContext('2d')
      if (!ctx) return
      const ratio = window.devicePixelRatio || 1
      ctx.setTransform(ratio, 0, 0, ratio, 0, 0)
      ctx.lineWidth = 2.2
      ctx.lineCap = 'round'
      ctx.lineJoin = 'round'
      ctx.strokeStyle = '#111827'
    }

    React.useEffect(() => {
      const canvas = canvasRef.current
      if (!canvas) return
      const fit = () => {
        const w = canvas.clientWidth
        const h = canvas.clientHeight
        if (!w || !h) return // masquée (ex. lecture des CGV) : on garde la toile telle quelle
        const ratio = window.devicePixelRatio || 1
        const W = Math.round(w * ratio)
        const H = Math.round(h * ratio)
        if (canvas.width === W && canvas.height === H) return
        // Garde la signature déjà tracée en la remettant à la nouvelle taille.
        let previous: HTMLCanvasElement | null = null
        if (hasDrawn.current && canvas.width && canvas.height) {
          previous = document.createElement('canvas')
          previous.width = canvas.width
          previous.height = canvas.height
          previous.getContext('2d')?.drawImage(canvas, 0, 0)
        }
        canvas.width = W
        canvas.height = H
        if (previous) canvas.getContext('2d')?.drawImage(previous, 0, 0, W, H)
        setupContext(canvas)
      }
      fit()
      const observer = new ResizeObserver(fit)
      observer.observe(canvas)
      return () => observer.disconnect()
    }, [])

    const pos = (e: React.PointerEvent<HTMLCanvasElement>) => {
      const rect = canvasRef.current!.getBoundingClientRect()
      return { x: e.clientX - rect.left, y: e.clientY - rect.top }
    }

    const start = (e: React.PointerEvent<HTMLCanvasElement>) => {
      e.preventDefault()
      canvasRef.current?.setPointerCapture?.(e.pointerId)
      drawing.current = true
      const ctx = canvasRef.current!.getContext('2d')!
      const { x, y } = pos(e)
      ctx.beginPath()
      ctx.moveTo(x, y)
      // Un simple point compte aussi (initiales, paraphe).
      ctx.lineTo(x + 0.01, y + 0.01)
      ctx.stroke()
      if (!hasDrawn.current) {
        hasDrawn.current = true
        onChangeRef.current?.(true)
      }
    }

    const move = (e: React.PointerEvent<HTMLCanvasElement>) => {
      if (!drawing.current) return
      const ctx = canvasRef.current!.getContext('2d')!
      const { x, y } = pos(e)
      ctx.lineTo(x, y)
      ctx.stroke()
    }

    const end = () => {
      drawing.current = false
    }

    React.useImperativeHandle(ref, () => ({
      clear: () => {
        const canvas = canvasRef.current
        if (!canvas) return
        const ctx = canvas.getContext('2d')!
        ctx.save()
        ctx.setTransform(1, 0, 0, 1, 0, 0)
        ctx.clearRect(0, 0, canvas.width, canvas.height)
        ctx.restore()
        if (hasDrawn.current) {
          hasDrawn.current = false
          onChangeRef.current?.(false)
        }
      },
      toDataURL: () => trimmedSignature(canvasRef.current!),
      isEmpty: () => !hasDrawn.current,
    }))

    return (
      <canvas
        data-no-swipe
        ref={canvasRef}
        className={className}
        style={{ touchAction: 'none' }}
        onPointerDown={start}
        onPointerMove={move}
        onPointerUp={end}
        onPointerCancel={end}
        onPointerLeave={end}
      />
    )
  },
)
