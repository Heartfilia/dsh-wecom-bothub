export const MAX_IMAGE_BYTES = 10 * 1024 * 1024;
export const MAX_TOTAL_BYTES = 20 * 1024 * 1024;

export async function isGif(blob) {
  const header = new Uint8Array(await blob.slice(0, 6).arrayBuffer());
  return ['GIF87a', 'GIF89a'].includes(String.fromCharCode(...header));
}

function imageSource(value) {
  try {
    const url = new URL(value);
    if (url.username || url.password) return null;
    if (['http:', 'https:'].includes(url.protocol)) return url.href;
    if (/^data:image\/gif;base64,/i.test(value) && value.length <= MAX_IMAGE_BYTES * 1.4) return value;
  } catch { /* Clipboard HTML may contain relative or local paths. */ }
  return null;
}

// Read DataTransfer synchronously: browsers clear it when the paste handler returns.
export function capturePaste(data) {
  const files = [...(data?.files || [])];
  for (const item of data?.items || []) {
    if (item.kind !== 'file') continue;
    const file = item.getAsFile();
    if (file && !files.some((f) => f === file || (f.name === file.name && f.size === file.size && f.type === file.type))) files.push(file);
  }
  const images = files.filter((f) => f.type.startsWith('image/') || /\.(gif|png|jpe?g|webp)$/i.test(f.name));
  const html = data?.getData('text/html') || '';
  const doc = new DOMParser().parseFromString(html, 'text/html');
  const sources = [...doc.querySelectorAll('img')].map((img) => imageSource(img.getAttribute('src') || '')).filter(Boolean);
  const uri = (data?.getData('text/uri-list') || '').split(/\r?\n/).filter((line) => !line.startsWith('#'));
  sources.push(...uri.filter((line) => /\.gif(?:[?#]|$)|^data:image\/gif;/i.test(line)).map(imageSource).filter(Boolean));
  return { files: images.slice(0, 9), sources: [...new Set(sources)].slice(0, 9) };
}

export async function recoverPaste(snapshot, { readClipboard, loadGif }) {
  const gifs = [];
  const originals = [];
  for (const file of snapshot.files) {
    const gif = file.size <= MAX_IMAGE_BYTES && await isGif(file);
    const original = gif ? new Blob([file], { type: 'image/gif' }) : file;
    originals.push(original);
    if (gif) gifs.push(original);
  }
  if (gifs.length) return { files: originals, recovered: true };
  // Native clipboard GIFs are preferable to the PNG rendered by Chromium.
  let timer;
  try {
    const items = await Promise.race([readClipboard?.(), new Promise((resolve) => { timer = setTimeout(() => resolve([]), 1500); })]);
    for (const item of items || []) {
      if (!item.types.includes('image/gif')) continue;
      const blob = await item.getType('image/gif');
      if (blob.size <= MAX_IMAGE_BYTES && await isGif(blob)) gifs.push(new Blob([blob], { type: 'image/gif' }));
    }
  } catch { /* Unsupported formats or clipboard permission: keep the event data. */ }
  finally { clearTimeout(timer); }
  if (gifs.length) return { files: gifs.slice(0, 9), recovered: true };
  for (const source of snapshot.sources) {
    try {
      const blob = source.startsWith('data:') ? await (await fetch(source)).blob() : await loadGif(source);
      if (blob.size <= MAX_IMAGE_BYTES && await isGif(blob)) gifs.push(new Blob([blob], { type: 'image/gif' }));
    } catch { /* Expired/private image links must not discard the pasted image. */ }
  }
  return { files: gifs.length ? gifs : snapshot.files, recovered: !!gifs.length };
}

export async function imageAttachment(file) {
  if (file.size > MAX_IMAGE_BYTES) throw new Error('图片不能超过 10MB');
  const gif = await isGif(file);
  const blob = gif ? new Blob([file], { type: 'image/gif' }) : file;
  const url = await new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result);
    reader.onerror = () => reject(new Error('图片读取失败'));
    reader.readAsDataURL(blob);
  });
  return { url, gif, size: file.size };
}
