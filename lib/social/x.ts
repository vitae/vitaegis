// X (Twitter) posting on API v2.
// Docs: docs.x.com/x-api/posts/creation-of-a-post
// Posting is pay-per-use: the X app needs credits. Media goes up through the chunked
// upload endpoints first, then the returned id is attached to the post.
import { accessToken } from './tokens';
import type { PostResult } from './types';

const API = 'https://api.x.com/2';
const CHUNK = 4 * 1024 * 1024;

async function uploadMedia(token: string, bytes: Buffer, mimeType: string, category: string) {
  const auth = { Authorization: `Bearer ${token}` };
  const init = await fetch(`${API}/media/upload/initialize`, {
    method: 'POST',
    headers: { ...auth, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      total_bytes: bytes.length,
      media_type: mimeType,
      media_category: category,
    }),
    cache: 'no-store',
  });
  const initJson = await init.json().catch(() => ({}));
  if (!init.ok)
    throw new Error(
      `X media INIT failed: ${init.status} ${JSON.stringify(initJson).slice(0, 300)}`,
    );
  const mediaId = initJson?.data?.id;
  if (!mediaId) throw new Error('X media upload returned no id');

  for (let i = 0, seg = 0; i < bytes.length; i += CHUNK, seg++) {
    const form = new FormData();
    form.set('segment_index', String(seg));
    form.set('media', new Blob([new Uint8Array(bytes.subarray(i, i + CHUNK))]));
    const res = await fetch(`${API}/media/upload/${mediaId}/append`, {
      method: 'POST',
      headers: auth,
      body: form,
      cache: 'no-store',
    });
    if (!res.ok) {
      const text = await res.text().catch(() => '');
      throw new Error(`X media APPEND ${seg} failed: ${res.status} ${text.slice(0, 200)}`);
    }
  }

  const fin = await fetch(`${API}/media/upload/${mediaId}/finalize`, {
    method: 'POST',
    headers: auth,
    cache: 'no-store',
  });
  const finJson = await fin.json().catch(() => ({}));
  if (!fin.ok)
    throw new Error(
      `X media FINALIZE failed: ${fin.status} ${JSON.stringify(finJson).slice(0, 300)}`,
    );

  // Video needs transcoding before it can be attached.
  let info = finJson?.data?.processing_info;
  for (let i = 0; info?.state && info.state !== 'succeeded' && i < 30; i++) {
    if (info.state === 'failed') {
      throw new Error(
        `X media processing failed: ${JSON.stringify(info.error ?? {}).slice(0, 200)}`,
      );
    }
    const wait = Math.min(Math.max(Number(info.check_after_secs) || 5, 1), 15);
    await new Promise((r) => setTimeout(r, wait * 1000));
    const st = await fetch(`${API}/media/upload?command=STATUS&media_id=${mediaId}`, {
      headers: auth,
      cache: 'no-store',
    });
    const stJson = await st.json().catch(() => ({}));
    if (!st.ok)
      throw new Error(
        `X media STATUS failed: ${st.status} ${JSON.stringify(stJson).slice(0, 200)}`,
      );
    info = stJson?.data?.processing_info;
  }
  if (info?.state && info.state !== 'succeeded') throw new Error('X media is still processing');
  return String(mediaId);
}

export async function postToX(
  caption: string,
  mediaUrls: string[] = [],
  kind?: string,
  aiGenerated = true,
): Promise<PostResult> {
  const account = await accessToken('twitter');
  const body: Record<string, unknown> = { text: caption.slice(0, 280), made_with_ai: aiGenerated };

  const isVideo = kind === 'video';
  // A post carries one video, or up to four images.
  const urls = isVideo ? mediaUrls.slice(0, 1) : mediaUrls.slice(0, 4);
  if (urls.length) {
    const ids: string[] = [];
    for (const url of urls) {
      const media = await fetch(url, { cache: 'no-store' });
      if (!media.ok) throw new Error(`Could not fetch media for X: ${media.status}`);
      const bytes = Buffer.from(await media.arrayBuffer());
      ids.push(
        await uploadMedia(
          account.access_token,
          bytes,
          isVideo ? 'video/mp4' : media.headers.get('content-type') || 'image/png',
          isVideo ? 'tweet_video' : 'tweet_image',
        ),
      );
    }
    body.media = { media_ids: ids };
  }

  const res = await fetch(`${API}/tweets`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${account.access_token}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify(body),
    cache: 'no-store',
  });
  const json = await res.json().catch(() => ({}));
  if (!res.ok)
    throw new Error(`X post failed: ${res.status} ${JSON.stringify(json).slice(0, 400)}`);

  const id = json?.data?.id;
  return {
    platform: 'twitter',
    id,
    url: id ? `https://x.com/i/web/status/${id}` : undefined,
    raw: json,
  };
}
