// Saves WhatsApp photos and videos before a listing job is queued, so retries
// never depend on WhatsApp's short-lived download links.
//
// With CLOUDINARY_* set, media goes to Cloudinary (signed upload from this
// private worker, as in BUYSELL's Bot 2) and video frames come from Cloudinary
// transformations. Without it, media goes to DOMA's own Supabase Storage bucket
// "whatsapp-media" through the Edge Function, and a video's WhatsApp preview
// image stands in for its frames.
import { createHash } from 'node:crypto';
import sharp from 'sharp';
import 'dotenv/config';

export function mediaBackend() {
  const configured = ['CLOUDINARY_CLOUD_NAME', 'CLOUDINARY_API_KEY', 'CLOUDINARY_API_SECRET']
    .every(name => String(process.env[name] || '').trim());
  return configured ? 'cloudinary' : 'supabase';
}

export function maxMediaBytes() {
  return Math.max(500_000, Number(process.env.MAX_MEDIA_BYTES || 2_097_152));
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

/** Saves one photo or video and returns { url, type, vision_urls }. */
export async function uploadWhatsAppMedia(api, item) {
  if (!Buffer.isBuffer(item?.buffer) || !item.buffer.length) throw new Error('WhatsApp media was empty.');
  if (item.buffer.length > maxMediaBytes()) {
    throw new Error(`WhatsApp media exceeds the ${Math.floor(maxMediaBytes() / 1024 / 1024)}MB limit.`);
  }
  return mediaBackend() === 'cloudinary' ? uploadToCloudinary(item) : uploadToSupabase(api, item);
}
