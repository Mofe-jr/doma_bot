import assert from 'node:assert/strict';
import test from 'node:test';
import { maxMediaBytes, mediaBackend, mediaBackends, uploadWhatsAppMedia, withPosterFrame } from '../media.js';

const CLOUDINARY = { CLOUDINARY_CLOUD_NAME: 'domacloud', CLOUDINARY_API_KEY: '123', CLOUDINARY_API_SECRET: 'shh' };
const MEDIA_ENV = [...Object.keys(CLOUDINARY), 'CLOUDINARY_IMAGES', 'MAX_MEDIA_BYTES', 'MAX_VIDEO_BYTES'];

// Runs fn with exactly these media settings, restoring the real ones afterwards.
async function withEnv(values, fn) {
  const saved = Object.fromEntries(MEDIA_ENV.map(name => [name, process.env[name]]));
  for (const name of MEDIA_ENV) delete process.env[name];
  Object.assign(process.env, values);
  try {
    return await fn();
  } finally {
    for (const name of MEDIA_ENV) {
      if (saved[name] === undefined) delete process.env[name];
      else process.env[name] = saved[name];
    }
  }
}

test('videos go to Cloudinary and photos stay in Supabase Storage', () => withEnv(CLOUDINARY, () => {
  assert.equal(mediaBackend('video'), 'cloudinary');
  assert.equal(mediaBackend('image'), 'supabase');
  assert.deepEqual(mediaBackends(), { image: 'supabase', video: 'cloudinary' });
}));

test('CLOUDINARY_IMAGES=true sends photos to Cloudinary too', () => withEnv({ ...CLOUDINARY, CLOUDINARY_IMAGES: 'true' }, () => {
  assert.deepEqual(mediaBackends(), { image: 'cloudinary', video: 'cloudinary' });
}));

test('without Cloudinary settings everything goes to Supabase', () => withEnv({ CLOUDINARY_CLOUD_NAME: 'half-set' }, () => {
  assert.deepEqual(mediaBackends(), { image: 'supabase', video: 'supabase' });
}));

test('videos for Cloudinary get their own, larger size limit', async () => {
  await withEnv(CLOUDINARY, () => {
    assert.equal(maxMediaBytes('image'), 2_097_152);
    assert.equal(maxMediaBytes('video'), 16_777_216);
  });
  await withEnv({ ...CLOUDINARY, MAX_VIDEO_BYTES: '31457280' }, () => {
    assert.equal(maxMediaBytes('video'), 31_457_280);
  });
  await withEnv({}, () => {
    assert.equal(maxMediaBytes('video'), 2_097_152, 'videos through the Edge Function keep the photo limit');
  });
});

test('a video-only property gets its opening frame as the listing photo', () => {
  const video = { url: 'https://res.cloudinary.com/domacloud/video/upload/v1/a.mp4', type: 'video', vision_urls: ['https://res.cloudinary.com/domacloud/video/upload/so_0,c_limit,w_1280,q_auto,f_jpg/v1/a.jpg', 'mid.jpg'] };
  assert.deepEqual(withPosterFrame([video]), [
    { url: video.vision_urls[0], type: 'image' },
    { url: video.url, type: 'video' },
  ]);
  const photo = { url: 'https://x.supabase.co/storage/v1/object/public/whatsapp-media/p.jpg', type: 'image', vision_urls: ['ignored'] };
  assert.deepEqual(withPosterFrame([photo, video]), [
    { url: photo.url, type: 'image' },
    { url: video.url, type: 'video' },
  ], 'with a real photo, nothing is added and vision links are not saved');
  assert.deepEqual(withPosterFrame([{ url: 'v.mp4', type: 'video' }]), [{ url: 'v.mp4', type: 'video' }]);
  assert.deepEqual(withPosterFrame(null), []);
});

test('uploads: a video goes to Cloudinary with frame links, a photo to the DOMA bucket', () => withEnv(CLOUDINARY, async () => {
  const fetchCalls = [];
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (url, options) => {
    fetchCalls.push({ url: String(url), form: options?.body });
    return new Response(JSON.stringify({ secure_url: 'https://res.cloudinary.com/domacloud/video/upload/v1/doma/whatsapp/abc_0.mp4', duration: 12 }), { status: 200 });
  };
  const supabaseUploads = [];
  const api = { uploadMedia: async (body) => { supabaseUploads.push(body); return { url: `https://x.supabase.co/storage/v1/object/public/whatsapp-media/${body.path}` }; } };
  try {
    const video = await uploadWhatsAppMedia(api, { buffer: Buffer.alloc(5_000_000, 1), kind: 'video', mimeType: 'video/mp4', sourceId: 'post-1', index: 0 });
    assert.equal(fetchCalls.length, 1);
    assert.equal(fetchCalls[0].url, 'https://api.cloudinary.com/v1_1/domacloud/video/upload');
    assert.equal(fetchCalls[0].form.get('folder').startsWith('doma/whatsapp/'), true);
    assert.equal(video.type, 'video');
    assert.equal(video.vision_urls.length, 3, 'start, middle and end frames for Vision');
    assert.match(video.vision_urls[1], /\/video\/upload\/so_6,c_limit,w_1280,q_auto,f_jpg\/.*\.jpg$/);

    const photo = await uploadWhatsAppMedia(api, { buffer: Buffer.from('jpeg-bytes'), kind: 'image', mimeType: 'image/jpeg', sourceId: 'post-1', index: 1 });
    assert.equal(fetchCalls.length, 1, 'the photo did not go to Cloudinary');
    assert.equal(supabaseUploads.length, 1);
    assert.match(supabaseUploads[0].path, /^\d{4}-\d{2}\/[a-f0-9]{24}_1\.jpg$/);
    assert.equal(photo.type, 'image');

    await assert.rejects(
      uploadWhatsAppMedia(api, { buffer: Buffer.alloc(17_000_000, 1), kind: 'video', mimeType: 'video/mp4', sourceId: 'post-2', index: 0 }),
      /video exceeds the 16MB limit/,
    );
  } finally {
    globalThis.fetch = realFetch;
  }
}));
