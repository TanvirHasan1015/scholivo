
import type { VercelRequest, VercelResponse } from '@vercel/node';
import { createClient } from '@supabase/supabase-js';
import { initializeApp, cert, getApps } from 'firebase-admin/app';
import { getAuth } from 'firebase-admin/auth';

const SUPABASE_URL = process.env.SUPABASE_URL!;
const SUPABASE_SECRET_KEY = process.env.SUPABASE_SECRET_KEY!;
const FIREBASE_SERVICE_ACCOUNT = process.env.FIREBASE_SERVICE_ACCOUNT!;

const BUCKET = 'scholivo_profile';

const supabase = createClient(SUPABASE_URL, SUPABASE_SECRET_KEY);

if (!getApps().length) {
  initializeApp({
    credential: cert(JSON.parse(FIREBASE_SERVICE_ACCOUNT)),
  });
}

const firebaseAuth = getAuth();

export default async function handler(
  req: VercelRequest,
  res: VercelResponse
) {
  try {
    if (!SUPABASE_URL || !SUPABASE_SECRET_KEY || !FIREBASE_SERVICE_ACCOUNT) {
      return res.status(500).json({ error: 'Server configuration missing.' });
    }

    if (req.method !== 'POST' && req.method !== 'DELETE') {
      return res.status(405).json({ error: 'Method not allowed.' });
    }

    const authHeader = req.headers.authorization;

    if (!authHeader?.startsWith('Bearer ')) {
      return res.status(401).json({ error: 'Unauthorized.' });
    }

    const idToken = authHeader.slice(7);
    const decodedToken = await firebaseAuth.verifyIdToken(idToken);
    const uid = decodedToken.uid;

    if (req.method === 'POST') {
      const { imageBase64, contentType } = req.body ?? {};

      if (!imageBase64 || !contentType) {
        return res.status(400).json({ error: 'Image data missing.' });
      }

      const allowedTypes = ['image/jpeg', 'image/png', 'image/webp'];

      if (!allowedTypes.includes(contentType)) {
        return res.status(400).json({ error: 'Unsupported image type.' });
      }

      const imageBuffer = Buffer.from(imageBase64, 'base64');

      if (imageBuffer.length > 5 * 1024 * 1024) {
        return res.status(413).json({ error: 'Image exceeds 5 MB.' });
      }

      const extension =
        contentType === 'image/jpeg'
          ? 'jpg'
          : contentType === 'image/png'
          ? 'png'
          : 'webp';

      const filePath = `${uid}/profile.${extension}`;

      const { error: uploadError } = await supabase.storage
        .from(BUCKET)
        .upload(filePath, imageBuffer, {
          contentType,
          upsert: true,
        });

      if (uploadError) {
        return res.status(500).json({ error: uploadError.message });
      }

      const { data } = supabase.storage
        .from(BUCKET)
        .getPublicUrl(filePath);

      return res.status(200).json({
        photoURL: data.publicUrl,
        filePath,
      });
    }

    if (req.method === 'DELETE') {
      const { filePath } = req.body ?? {};

      if (!filePath || !filePath.startsWith(`${uid}/`)) {
        return res.status(400).json({ error: 'Invalid file path.' });
      }

      const { error: deleteError } = await supabase.storage
        .from(BUCKET)
        .remove([filePath]);

      if (deleteError) {
        return res.status(500).json({ error: deleteError.message });
      }

      return res.status(200).json({ success: true });
    }
  } catch (error) {
    console.error('Profile photo API error:', error);
    return res.status(401).json({ error: 'Authentication or request failed.' });
  }
}

