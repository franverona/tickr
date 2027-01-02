import type { MetadataRoute } from 'next'

export default function manifest(): MetadataRoute.Manifest {
  return {
    name: 'Tickr',
    short_name: 'Tickr',
    start_url: '/',
    display: 'standalone',
    background_color: '#11111b',
    theme_color: '#11111b',
    icons: [
      { src: '/apple-icon.png', sizes: '192x192', type: 'image/png' },
      { src: '/icon-512.png', sizes: '512x512', type: 'image/png' },
      { src: '/icon-512.png', sizes: '512x512', type: 'image/png', purpose: 'maskable' },
    ],
  }
}
