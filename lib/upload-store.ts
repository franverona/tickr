import { del, get, issueSignedToken, list, presignUrl } from '@vercel/blob'
import { readdir, readFile, rm, stat } from 'fs/promises'
import path from 'path'
import { usesBlob } from './upload-types'

export const UPLOADS_DIR = path.join(process.cwd(), 'public', 'uploads')

// What backups and pruning need from wherever the uploads are kept
export interface UploadStore {
  label: string
  /** null when the file doesn't exist; any other failure throws */
  read(name: string): Promise<Uint8Array | null>
  list(): Promise<{ name: string; bytes: number; modifiedMs: number }[]>
  remove(names: string[]): Promise<void>
}

function isMissing(err: unknown): boolean {
  return (err as NodeJS.ErrnoException).code === 'ENOENT'
}

export function folderStore(dir: string): UploadStore {
  return {
    label: dir,
    async read(name) {
      try {
        return await readFile(path.join(dir, name))
      } catch (err) {
        if (isMissing(err)) return null
        throw err
      }
    },
    async list() {
      let names: string[]
      try {
        names = await readdir(dir)
      } catch (err) {
        if (isMissing(err)) return []
        throw err
      }
      const files = []
      for (const name of names) {
        const info = await stat(path.join(dir, name))
        if (info.isFile()) files.push({ name, bytes: info.size, modifiedMs: info.mtimeMs })
      }
      return files
    },
    async remove(names) {
      for (const name of names) await rm(path.join(dir, name))
    },
  }
}

const MAX_DELETES_PER_CALL = 1000

const blobStore: UploadStore = {
  label: 'Vercel Blob',
  async read(name) {
    const file = await get(name, { access: 'private' })
    return file?.stream ? new Uint8Array(await new Response(file.stream).arrayBuffer()) : null
  },
  async list() {
    const files = []
    let cursor: string | undefined
    do {
      const page = await list({ cursor })
      for (const b of page.blobs) {
        files.push({ name: b.pathname, bytes: b.size, modifiedMs: b.uploadedAt.getTime() })
      }
      cursor = page.hasMore ? page.cursor : undefined
    } while (cursor)
    return files
  },
  async remove(names) {
    for (let i = 0; i < names.length; i += MAX_DELETES_PER_CALL) {
      await del(names.slice(i, i + MAX_DELETES_PER_CALL))
    }
  },
}

export function getUploadStore(): UploadStore {
  return usesBlob() ? blobStore : folderStore(UPLOADS_DIR)
}

const UPLOAD_URL_TTL_MS = 60 * 60 * 1000

// Lets the browser send one new file straight to Blob: Vercel refuses request bodies over 4.5 MB
export async function createBlobUploadUrl(name: string, size: number): Promise<string> {
  // At least 1: an empty file is fine, a limit of 0 is not
  const limits = {
    maximumSizeInBytes: Math.max(size, 1),
    validUntil: Date.now() + UPLOAD_URL_TTL_MS,
  }
  const token = await issueSignedToken({ pathname: name, operations: ['put'], ...limits })
  const { presignedUrl } = await presignUrl(token, {
    operation: 'put',
    pathname: name,
    access: 'private',
    addRandomSuffix: false,
    allowOverwrite: false,
    ...limits,
  })
  return presignedUrl
}

/** null when the file doesn't exist, 'bad-range' when the range is past its end */
export async function openBlob(name: string, range?: string) {
  try {
    const file = await get(name, {
      access: 'private',
      // identity: fetch would decompress the body but keep the compressed Content-Length
      headers: { 'Accept-Encoding': 'identity', ...(range && { Range: range }) },
    })
    return file?.stream ? { stream: file.stream, headers: file.headers } : null
  } catch (err) {
    // The SDK has no error type for it
    if (range && err instanceof Error && / 416 /.test(err.message)) return 'bad-range' as const
    throw err
  }
}
