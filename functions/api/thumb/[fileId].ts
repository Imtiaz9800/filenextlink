import { type CfPagesContext, getBotToken, tgCall } from '../../_lib/cf';

function detectImageMime(bytes: Uint8Array, headerType: string, filePath: string): string | null {
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    return 'image/jpeg';
  }
  if (
    bytes.length >= 4 &&
    bytes[0] === 0x89 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x4e &&
    bytes[3] === 0x47
  ) {
    return 'image/png';
  }
  if (
    bytes.length >= 12 &&
    bytes[0] === 0x52 &&
    bytes[1] === 0x49 &&
    bytes[2] === 0x46 &&
    bytes[3] === 0x46 &&
    bytes[8] === 0x57 &&
    bytes[9] === 0x45 &&
    bytes[10] === 0x42 &&
    bytes[11] === 0x50
  ) {
    return 'image/webp';
  }
  if (
    bytes.length >= 6 &&
    bytes[0] === 0x47 &&
    bytes[1] === 0x49 &&
    bytes[2] === 0x46 &&
    bytes[3] === 0x38 &&
    (bytes[4] === 0x37 || bytes[4] === 0x39) &&
    bytes[5] === 0x61
  ) {
    return 'image/gif';
  }

  const normalizedHeader = headerType.toLowerCase();
  if (normalizedHeader.startsWith('image/')) {
    return normalizedHeader.split(';')[0].trim();
  }

  const lowerPath = filePath.toLowerCase();
  if (lowerPath.endsWith('.jpg') || lowerPath.endsWith('.jpeg')) return 'image/jpeg';
  if (lowerPath.endsWith('.png')) return 'image/png';
  if (lowerPath.endsWith('.webp')) return 'image/webp';
  if (lowerPath.endsWith('.gif')) return 'image/gif';

  return null;
}

export async function onRequestGet(context: CfPagesContext): Promise<Response> {
  const rawFileId = context.params?.fileId;
  const fileId = Array.isArray(rawFileId) ? rawFileId[0] || '' : rawFileId || '';

  if (!/^[A-Za-z0-9_-]{10,200}$/.test(fileId)) {
    return new Response('Invalid file id', { status: 400 });
  }

  const token = getBotToken(context.env);
  if (!token) {
    return new Response('Not available', { status: 404 });
  }

  try {
    const fileInfo = await tgCall<{ file_path?: string }>(token, 'getFile', {
      file_id: fileId,
    });
    const filePath = fileInfo?.file_path || '';
    if (!filePath || filePath.includes('..')) {
      return new Response('Thumbnail not found', { status: 404 });
    }

    const fileResp = await fetch(`https://api.telegram.org/file/bot${token}/${filePath}`);
    if (!fileResp.ok) {
      return new Response('Thumbnail unavailable', { status: 404 });
    }

    const arrayBuf = await fileResp.arrayBuffer();
    const bytes = new Uint8Array(arrayBuf);
    const detectedType = detectImageMime(
      bytes,
      fileResp.headers.get('content-type') || '',
      filePath,
    );

    if (!detectedType) {
      return new Response('Unsupported media', { status: 415 });
    }

    return new Response(arrayBuf, {
      status: 200,
      headers: {
        'Content-Type': detectedType,
        'X-Content-Type-Options': 'nosniff',
        'Cross-Origin-Resource-Policy': 'cross-origin',
        'Cache-Control': 'public, max-age=86400',
      },
    });
  } catch (error) {
    console.error('CF GET /api/thumb error:', error);
    return new Response('Thumbnail fetch failed', { status: 502 });
  }
}
