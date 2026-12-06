// Photo prête à envoyer : 1600 px au plus sur le grand côté, en JPEG. Une photo
// de téléphone (3 à 8 Mo) passe à 200-400 Ko : envoi rapide même en 4G, PDF
// léger, et lisible partout (y compris une photo HEIC d'iPhone que Chrome ne
// sait pas afficher). En cas de format illisible, la photo part telle quelle.
const MAX_SIDE = 1600
const QUALITY = 0.82

type Source = { image: CanvasImageSource; width: number; height: number; release: () => void }

async function decode(file: File): Promise<Source> {
  if (typeof createImageBitmap === 'function') {
    try {
      // Le sens de la photo (portrait / paysage) est celui enregistré par l'appareil.
      const bitmap = await createImageBitmap(file, { imageOrientation: 'from-image' })
      return { image: bitmap, width: bitmap.width, height: bitmap.height, release: () => bitmap.close() }
    } catch {
      // repli sur <img> ci-dessous
    }
  }
  const url = URL.createObjectURL(file)
  try {
    const img = new Image()
    img.src = url
    await img.decode()
    return { image: img, width: img.naturalWidth, height: img.naturalHeight, release: () => URL.revokeObjectURL(url) }
  } catch (e) {
    URL.revokeObjectURL(url)
    throw e
  }
}

export async function compressPhoto(file: File): Promise<File> {
  let source: Source | null = null
  try {
    source = await decode(file)
    const scale = Math.min(1, MAX_SIDE / Math.max(source.width, source.height))
    const w = Math.max(1, Math.round(source.width * scale))
    const h = Math.max(1, Math.round(source.height * scale))
    const canvas = document.createElement('canvas')
    canvas.width = w
    canvas.height = h
    const ctx = canvas.getContext('2d')
    if (!ctx) return file
    // Fond blanc : une image PNG transparente ne devient pas noire en JPEG.
    ctx.fillStyle = '#ffffff'
    ctx.fillRect(0, 0, w, h)
    ctx.drawImage(source.image, 0, 0, w, h)
    const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/jpeg', QUALITY))
    if (!blob) return file
    // Petite image déjà en JPEG : on garde l'original s'il est plus léger.
    if (blob.size >= file.size && file.type === 'image/jpeg') return file
    return new File([blob], `${file.name.replace(/\.[^.]*$/, '') || 'photo'}.jpg`, { type: 'image/jpeg' })
  } catch {
    return file
  } finally {
    source?.release()
  }
}
