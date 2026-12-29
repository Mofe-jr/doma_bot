// Saves WhatsApp photos and videos before a listing job is queued, so retries
// never depend on WhatsApp's short-lived download links.
//
// Videos go to Cloudinary (signed upload from this private worker, as in
// BUYSELL's Bot 2): it streams them to buyers and gives Vision real frames
// from the start, middle and end of each video. Photos go to DOMA's own
// Supabase Storage bucket "whatsapp-media" through the Edge Function, unless
// CLOUDINARY_IMAGES=true sends them to Cloudinary too. Without Cloudinary
// settings everything goes to Supabase, where a video's small WhatsApp
// preview image stands in for its frames.
import { createHash } from 'node:crypto';
import sharp from 'sharp';
import 'dotenv/config';

export function cloudinaryConfigured() {
  return ['CLOUDINARY_CLOUD_NAME', 'CLOUDINARY_API_KEY', 'CLOUDINARY_API_SECRET']
    .every(name => String(process.env[name] || '').trim());
}

/** "cloudinary" or "supabase": where a photo ("image") or video is stored. */
export function mediaBackend(kind = 'image') {
  if (!cloudinaryConfigured()) return 'supabase';
  if (kind === 'video') return 'cloudinary';
  return String(process.env.CLOUDINARY_IMAGES || '').trim().toLowerCase() === 'true' ? 'cloudinary' : 'supabase';
}

export function mediaBackends() {
  return { image: mediaBackend('image'), video: mediaBackend('video') };
}

/**
 * Largest file the bot downloads. Photos: MAX_MEDIA_BYTES (2MB; they are
 * compressed anyway). Videos going to Cloudinary: MAX_VIDEO_BYTES (16MB, enough
 * for most WhatsApp property tours). Videos going to Supabase pass through the
 * Edge Function as base64, so they keep the photo limit.
 */
export function maxMediaBytes(kind = 'image') {
  const photoLimit = Math.max(500_000, Number(process.env.MAX_MEDIA_BYTES || 2_097_152));
  if (kind !== 'video' || mediaBackend('video') !== 'cloudinary') return photoLimit;
  return Math.max(photoLimit, Math.min(100_000_000, Number(process.env.MAX_VIDEO_BYTES || 16_777_216)));
}

/**
 * The media saved on a listing ({ url, type } each). When a property has only
 * videos, the first video's opening frame is added as its photo, so the
 * listing card shows the property instead of a stock picture.
 */
export function withPosterFrame(media) {
  const list = (Array.isArray(media) ? media : []).filter(item => item?.url);
  const saved = list.map(item => ({ url: item.url, type: item.type === 'video' ? 'video' : 'image' }));
  if (saved.some(item => item.type === 'image')) return saved;
  const frame = list.find(item => item.type === 'video' && Array.isArray(item.vision_urls) && item.vision_urls[0])?.vision_urls[0];
  return frame ? [{ url: frame, type: 'image' }, ...saved] : saved;
}

/** Resizes to at most 1280px and re-encodes as progressive JPEG (~90% smaller). */
export async function compressImageBuffer(buffer) {
  if (!Buffer.isBuffer(buffer) || buffer.length === 0) return buffer;
  try {
    const compressed = await sharp(buffer)
      .rotate()
      .resize(1280, 1280, { fit: 'inside', withoutEnlargement: true })
      .jpeg({ quality: 75, progressive: true, mozjpeg: true })
      .toBuffer();
    return compressed.length < buffer.length ? compressed : buffer;
  } catch (error) {
    console.warn('[Image compress] Kept the original:', error?.message || error);
    return buffer;
  }
}

function extensionFor(kind, mimeType = '') {
  if (kind === 'video') return /quicktime/i.test(mimeType) ? 'mov' : 'mp4';
  if (/png/i.test(mimeType)) return 'png';
  if (/webp/i.test(mimeType)) return 'webp';
  return 'jpg';
}

function stableName(sourceId, index) {
  return `${createHash('sha256').update(String(sourceId)).digest('hex').slice(0, 24)}_${index}`;
}

function transformedDeliveryUrl(url, resourceType, transformation, extension) {
  const marker = `/${resourceType}/upload/`;
  if (!url || !url.includes(marker)) return '';
  const [withoutQuery, query = ''] = String(url).split('?');
  const transformed = withoutQuery
    .replace(marker, `${marker}${transformation}/`)
    .replace(/\.[a-z0-9]+$/i, `.${extension}`);
  return query ? `${transformed}?${query}` : transformed;
}

function cloudinaryVisionUrls(url, kind, duration) {
  if (kind !== 'video') {
    const transformed = transformedDeliveryUrl(url, 'image', 'c_limit,w_1600,q_auto,f_jpg', 'jpg');
    return transformed ? [transformed] : [url];
  }
  const seconds = Number(duration);
  const offsets = seconds > 2 ? [0, seconds / 2, Math.max(0, seconds - 0.25)] : [0];
  return [...new Set(offsets.map(offset => {
    const value = Math.round(offset * 100) / 100;
    return transformedDeliveryUrl(url, 'video', `so_${value},c_limit,w_1280,q_auto,f_jpg`, 'jpg');
  }).filter(Boolean))];
}

async function uploadToCloudinary({ buffer, kind, mimeType, sourceId, index }) {
  const cloudName = process.env.CLOUDINARY_CLOUD_NAME.trim();
  const apiKey = process.env.CLOUDINARY_API_KEY.trim();
  const apiSecret = process.env.CLOUDINARY_API_SECRET.trim();
  const resourceType = kind === 'video' ? 'video' : 'image';
  const folder = `doma/whatsapp/${new Date().toISOString().slice(0, 7)}`;
  const publicId = stableName(sourceId, index);
  const timestamp = Math.floor(Date.now() / 1000);
  // overwrite=true with a deterministic public ID makes a retried upload safe.
  const signature = createHash('sha1')
    .update(`folder=${folder}&overwrite=true&public_id=${publicId}&timestamp=${timestamp}${apiSecret}`)
    .digest('hex');
  const contentType = mimeType || (resourceType === 'video' ? 'video/mp4' : 'image/jpeg');
  const form = new FormData();
  form.append('file', new Blob([buffer], { type: contentType }), `${publicId}.${extensionFor(resourceType, contentType)}`);
  form.append('api_key', apiKey);
  form.append('timestamp', String(timestamp));
  form.append('folder', folder);
  form.append('public_id', publicId);
  form.append('overwrite', 'true');
  form.append('signature', signature);

  const response = await fetch(`https://api.cloudinary.com/v1_1/${encodeURIComponent(cloudName)}/${resourceType}/upload`, {
    method: 'POST',
    body: form,
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok || !data.secure_url) throw new Error(data?.error?.message || 'Cloudinary upload failed.');
  return { url: data.secure_url, type: resourceType, vision_urls: cloudinaryVisionUrls(data.secure_url, resourceType, data.duration) };
}

async function uploadToSupabase(api, { buffer, kind, mimeType, sourceId, index, previewBuffer }) {
  const resourceType = kind === 'video' ? 'video' : 'image';
  const contentType = resourceType === 'image' ? 'image/jpeg' : (mimeType || 'video/mp4');
  const base = `${new Date().toISOString().slice(0, 7)}/${stableName(sourceId, index)}`;
  const saved = await api.uploadMedia({
    path: `${base}.${extensionFor(resourceType, contentType)}`,
    contentType,
    base64: buffer.toString('base64'),
  });
  if (!saved?.url) throw new Error('The DOMA media upload returned no URL.');

  let visionUrls = resourceType === 'image' ? [saved.url] : [];
  if (resourceType === 'video' && Buffer.isBuffer(previewBuffer) && previewBuffer.length) {
    const poster = await api.uploadMedia({
      path: `${base}_poster.jpg`,
      contentType: 'image/jpeg',
      base64: previewBuffer.toString('base64'),
    }).catch(() => null);
    if (poster?.url) visionUrls = [poster.url];
  }
  return { url: saved.url, type: resourceType, vision_urls: visionUrls };
}

/**
 * The Cloudinary file behind a URL this bot uploaded ({ publicId, resourceType }),
 * or null. Only files in this account's doma/whatsapp/ folder are recognised.
 */
export function cloudinaryAsset(url) {
  const cloudName = String(process.env.CLOUDINARY_CLOUD_NAME || '').trim();
  if (!cloudName || !url) return null;
  let parsed;
  try {
    parsed = new URL(url);
  } catch {
    return null;
  }
  if (parsed.hostname !== 'res.cloudinary.com') return null;
  const parts = parsed.pathname.split('/').filter(Boolean).map(decodeURIComponent);
  // /<cloud>/<image|video>/upload/[v123/]doma/whatsapp/<month>/<name>.<ext>, no transformations
  if (parts[0] !== cloudName || !['image', 'video'].includes(parts[1]) || parts[2] !== 'upload') return null;
  const rest = parts.slice(3);
  if (/^v\d+$/.test(rest[0] || '')) rest.shift();
  if (rest[0] !== 'doma' || rest[1] !== 'whatsapp' || rest.length < 4) return null;
  const publicId = rest.join('/').replace(/\.[a-z0-9]+$/i, '');
  if (!/^doma\/whatsapp\/[\w-]+\/[\w-]+$/.test(publicId)) return null;
  return { publicId, resourceType: parts[1] };
}

/**
 * Deletes this bot's Cloudinary uploads for a post that did not become a
 * listing, so nothing that is not a home stays in the account. Returns how
 * many files are gone. Never touches anything outside doma/whatsapp/.
 */
export async function deleteCloudinaryMedia(media = [], fetchImpl = fetch) {
  if (!cloudinaryConfigured()) return 0;
  const cloudName = process.env.CLOUDINARY_CLOUD_NAME.trim();
  const apiKey = process.env.CLOUDINARY_API_KEY.trim();
  const apiSecret = process.env.CLOUDINARY_API_SECRET.trim();
  const assets = new Map();
  for (const item of Array.isArray(media) ? media : []) {
    const asset = cloudinaryAsset(item?.url);
    if (asset) assets.set(`${asset.resourceType}:${asset.publicId}`, asset);
  }
  let deleted = 0;
  for (const { publicId, resourceType } of assets.values()) {
    const timestamp = Math.floor(Date.now() / 1000);
    const signature = createHash('sha1')
      .update(`invalidate=true&public_id=${publicId}&timestamp=${timestamp}${apiSecret}`)
      .digest('hex');
    const form = new FormData();
    form.append('public_id', publicId);
    form.append('invalidate', 'true');
    form.append('timestamp', String(timestamp));
    form.append('api_key', apiKey);
    form.append('signature', signature);
    const response = await fetchImpl(`https://api.cloudinary.com/v1_1/${encodeURIComponent(cloudName)}/${resourceType}/destroy`, {
      method: 'POST',
      body: form,
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(data?.error?.message || `Cloudinary could not delete ${publicId}.`);
    if (data.result === 'ok' || data.result === 'not found') deleted += 1;
  }
  return deleted;
}

/** Saves one photo or video and returns { url, type, vision_urls }. */
export async function uploadWhatsAppMedia(api, item) {
  if (!Buffer.isBuffer(item?.buffer) || !item.buffer.length) throw new Error('WhatsApp media was empty.');
  const limit = maxMediaBytes(item.kind);
  if (item.buffer.length > limit) {
    throw new Error(`WhatsApp ${item.kind === 'video' ? 'video' : 'photo'} exceeds the ${Math.floor(limit / 1024 / 1024)}MB limit.`);
  }
  return mediaBackend(item.kind) === 'cloudinary' ? uploadToCloudinary(item) : uploadToSupabase(api, item);
}
