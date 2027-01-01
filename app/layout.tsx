import type { Metadata } from 'next'
import { connection } from 'next/server'
import './globals.css'

export const metadata: Metadata = {
  title: 'Tickr',
  description: 'Local task management for software engineers',
}

export default async function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode
}>) {
  // proxy.ts's CSP nonce changes per request, so a prerendered page's scripts would be blocked
  await connection()
  return (
    <html lang="en" data-color-mode="dark" className="h-full">
      <body className="bg-surface-900 text-surface-100 h-full antialiased">{children}</body>
    </html>
  )
}
