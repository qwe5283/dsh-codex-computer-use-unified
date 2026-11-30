import computerSprite from '../../assets/computer-sprite.png'

export const defaultSpriteUrl = computerSprite

const fontWeights = { regular: '400', medium: '500', semibold: '600' } as const
const localFontFamily = 'CXU Local Sans'

export function loadLocalAssets(
  config: { sprite?: unknown; fonts?: unknown },
  signal: AbortSignal,
  update: (assets: { spriteUrl?: string; fontFamily?: string }) => void,
): () => void {
  const fonts = new Set<FontFace>()
  let spriteUrl: string | undefined

  async function fetchAsset(kind: string): Promise<Response> {
    const url = new URL('cxu/local-asset/v1', document.baseURI)
    url.searchParams.set('kind', kind)
    const response = await fetch(url, { credentials: 'same-origin', signal })
    if (!response.ok) throw new Error(`Local asset unavailable (${response.status})`)
    return response
  }

  function releaseSprite() {
    if (!spriteUrl) return
    URL.revokeObjectURL(spriteUrl)
    spriteUrl = undefined
  }

  async function loadSprite() {
    const blob = await (await fetchAsset('computer-sprite')).blob()
    if (signal.aborted) return
    const url = URL.createObjectURL(blob)
    spriteUrl = url
    try {
      const image = new Image()
      image.src = url
      await image.decode()
      if (!signal.aborted) update({ spriteUrl: url })
    } catch {
      releaseSprite()
    }
  }

  async function loadFont(kind: keyof typeof fontWeights) {
    const data = await (await fetchAsset(`font-${kind}`)).arrayBuffer()
    if (signal.aborted) return
    const face = await new FontFace(localFontFamily, data, { weight: fontWeights[kind] }).load()
    if (signal.aborted) return
    document.fonts.add(face)
    fonts.add(face)
    update({ fontFamily: localFontFamily })
  }

  if (config.sprite === true) void loadSprite().catch(() => {})
  if (Array.isArray(config.fonts)) {
    for (const kind of new Set(config.fonts)) {
      if (typeof kind === 'string' && Object.hasOwn(fontWeights, kind)) {
        void loadFont(kind as keyof typeof fontWeights).catch(() => {})
      }
    }
  }

  return () => {
    releaseSprite()
    for (const face of fonts) document.fonts.delete(face)
    fonts.clear()
  }
}
