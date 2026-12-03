import { updateProfile } from 'firebase/auth'
import { auth } from '@/lib/firebase'

export const MAX_PROFILE_PHOTO_BYTES = 3 * 1024 * 1024 // 3 MB

const ALLOWED_PHOTO_MIME_TYPES = new Set([
  'image/jpeg',
  'image/jpg',
  'image/png',
  'image/webp',
])

const API_URL = '/api/profile-photo'

export const PROFILE_PHOTO_UPDATED_EVENT = 'scholivo:profile-photo-updated'

export function validateProfilePhotoFile(file: File): {
  valid: boolean
  contentType: string
  error?: string
} {
  const lower = file.name.toLowerCase()

  const hasAllowedExt =
    lower.endsWith('.jpg') ||
    lower.endsWith('.jpeg') ||
    lower.endsWith('.png') ||
    lower.endsWith('.webp')

  const hasAllowedMime = Boolean(
    file.type && ALLOWED_PHOTO_MIME_TYPES.has(file.type.toLowerCase())
  )

  if (!hasAllowedExt || (file.type && !hasAllowedMime)) {
    return {
      valid: false,
      contentType: '',
      error: 'Please select a valid JPEG, JPG, PNG, or WebP image file.',
    }
  }

  if (file.size <= 0) {
    return {
      valid: false,
      contentType: '',
      error: 'Selected image file is empty.',
    }
  }

  if (file.size > MAX_PROFILE_PHOTO_BYTES) {
    return {
      valid: false,
      contentType: '',
      error: 'Profile image must be 3 MB or smaller.',
    }
  }

  const contentType = lower.endsWith('.png')
    ? 'image/png'
    : lower.endsWith('.webp')
      ? 'image/webp'
      : 'image/jpeg'

  return { valid: true, contentType }
}

export function notifyProfilePhotoChanged(uid: string, photoURL: string): void {
  if (typeof window === 'undefined') return

  window.dispatchEvent(
    new CustomEvent<{ uid: string; photoURL: string }>(
      PROFILE_PHOTO_UPDATED_EVENT,
      {
        detail: { uid, photoURL },
      }
    )
  )
}

async function getIdToken(uid: string): Promise<string> {
  const currentUser = auth.currentUser

  if (!currentUser || currentUser.uid !== uid) {
    throw new Error('You must be signed in to upload a profile photo.')
  }

  return currentUser.getIdToken()
}

async function fileToBase64(file: File): Promise<string> {
  const buffer = await file.arrayBuffer()
  const bytes = new Uint8Array(buffer)

  let binary = ''

  for (let i = 0; i < bytes.length; i++) {
    binary += String.fromCharCode(bytes[i])
  }

  return btoa(binary)
}

export async function uploadUserProfilePhoto(
  uid: string,
  file: File,
  timeoutMs = 25000
): Promise<string> {
  if (!uid) {
    throw new Error('You must be signed in to upload a profile photo.')
  }

  const check = validateProfilePhotoFile(file)

  if (!check.valid) {
    throw new Error(check.error || 'Invalid profile image file.')
  }

  const idToken = await getIdToken(uid)
  const imageBase64 = await fileToBase64(file)

  const controller = new AbortController()

  const timer = window.setTimeout(() => {
    controller.abort()
  }, timeoutMs)

  try {
    const response = await fetch(API_URL, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${idToken}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        imageBase64,
        contentType: check.contentType,
      }),
      signal: controller.signal,
    })

    const result = await response.json()

    if (!response.ok) {
      throw new Error(result.error || 'Profile photo upload failed.')
    }

    const photoURL = result.photoURL

    if (!photoURL) {
      throw new Error('The server did not return a photo URL.')
    }

    if (auth.currentUser && auth.currentUser.uid === uid) {
      await updateProfile(auth.currentUser, { photoURL }).catch(() => {
        // Non-blocking Auth profile sync
      })
    }

    notifyProfilePhotoChanged(uid, photoURL)

    return photoURL
  } catch (err) {
    if (err instanceof Error && err.name === 'AbortError') {
      const timeoutError = new Error('Profile photo upload timed out.') as Error & {
        code: string
      }
      timeoutError.code = 'storage/timeout'
      throw timeoutError
    }

    throw err
  } finally {
    window.clearTimeout(timer)
  }
}

export async function removeUserProfilePhoto(uid: string): Promise<void> {
  if (!uid) return

  const idToken = await getIdToken(uid)

  const extensions = ['jpg', 'png', 'webp']

  for (const extension of extensions) {
    const filePath = `${uid}/profile.${extension}`

    const response = await fetch(API_URL, {
      method: 'DELETE',
      headers: {
        Authorization: `Bearer ${idToken}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ filePath }),
    })

    const result = await response.json()

    if (!response.ok) {
      throw new Error(result.error || 'Profile photo removal failed.')
    }
  }

  if (auth.currentUser && auth.currentUser.uid === uid) {
    await updateProfile(auth.currentUser, { photoURL: '' }).catch(() => {
      // Non-blocking Auth profile sync
    })
  }

  notifyProfilePhotoChanged(uid, '')
}
