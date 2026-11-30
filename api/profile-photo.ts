import type { VercelRequest, VercelResponse } from '@vercel/node'

const SUPABASE_URL = process.env.SUPABASE_URL
const SUPABASE_SECRET_KEY = process.env.SUPABASE_SECRET_KEY
const FIREBASE_API_KEY = process.env.VITE_FIREBASE_API_KEY

const BUCKET = 'scholivo_profile'
const MAX_FILE_SIZE = 5 * 1024 * 1024

export default async function handler(req: VercelRequest, res: VercelResponse) {
  if (req.method !== 'POST') {
    return res.status(405).json({ error: 'Method not allowed' })
  }

  if (!SUPABASE_URL || !SUPABASE_SECRET_KEY || !FIREBASE_API_KEY) {
    return res.status(500).json({ error: 'Server configuration missing.' })
  }

  try {
    // Verify Firebase ID token
    const authHeader = req.headers.authorization

    if (!authHeader || !authHeader.startsWith('Bearer ')) {
      return res.status(401).json({ error: 'Unauthorized.' })
    }

    const idToken = authHeader.slice(7)

    const firebaseResponse = await fetch(
      `https://identitytoolkit.googleapis.com/v1/accounts:lookup?key=${FIREBASE_API_KEY}`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ idToken }),
      }
    )

    if (!firebaseResponse.ok) {
      return res.status(401).json({ error: 'Invalid Firebase token.' })
    }

    const firebaseData = await firebaseResponse.json()
    const uid = firebaseData.users?.[0]?.localId

    if (!uid) {
      return res.status(401).json({ error: 'User verification failed.' })
    }

    const { action } = req.body

    // User-specific storage path
    const filePath = `${uid}/profile`

    const supabaseHeaders = {
      apikey: SUPABASE_SECRET_KEY,
      Authorization: `Bearer ${SUPABASE_SECRET_KEY}`,
    }

    // Delete profile photo
    if (action === 'delete') {
      const deleteResponse = await fetch(
        `${SUPABASE_URL}/storage/v1/object/${BUCKET}`,
        {
          method: 'DELETE',
          headers: {
            ...supabaseHeaders,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({ prefixes: [filePath] }),
        }
      )

      if (!deleteResponse.ok) {
        const errorText = await deleteResponse.text()
        console.error('Supabase delete error:', errorText)
        return res.status(500).json({ error: 'Failed to remove profile photo.' })
      }

      return res.status(200).json({ success: true })
    }

    // Upload profile photo
    if (action === 'upload') {
      const { fileData, contentType } = req.body

      if (!fileData || !contentType) {
        return res.status(400).json({ error: 'Missing file data.' })
      }

      const allowedTypes = ['image/jpeg', 'image/png', 'image/webp']

      if (!allowedTypes.includes(contentType)) {
        return res.status(400).json({ error: 'Invalid image type.' })
      }

      const buffer = Buffer.from(fileData, 'base64')

      if (buffer.length === 0 || buffer.length >= MAX_FILE_SIZE) {
        return res.status(400).json({ error: 'Image must be smaller than 5 MB.' })
      }

      const uploadResponse = await fetch(
        `${SUPABASE_URL}/storage/v1/object/${BUCKET}/${filePath}`,
        {
          method: 'PUT',
          headers: {
            ...supabaseHeaders,
            'Content-Type': contentType,
            'x-upsert': 'true',
          },
          body: buffer,
        }
      )

      if (!uploadResponse.ok) {
        const errorText = await uploadResponse.text()
        console.error('Supabase upload error:', errorText)
        return res.status(500).json({ error: 'Failed to upload profile photo.' })
      }

      const photoURL = `${SUPABASE_URL}/storage/v1/object/public/${BUCKET}/${filePath}`

      return res.status(200).json({ photoURL })
    }

    return res.status(400).json({ error: 'Invalid action.' })
  } catch (error) {
    console.error('Profile photo API error:', error)
    return res.status(500).json({ error: 'Internal server error.' })
  }
}
