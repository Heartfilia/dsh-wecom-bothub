import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';

const bin = ['/opt/homebrew/bin', '/usr/local/bin', '/usr/bin'].find(dir =>
  existsSync(`${dir}/ffmpeg`) && existsSync(`${dir}/ffprobe`));
const GIF = 'data:image/gif;base64,';

// Only pass GIF bytes through stdin. No user-provided filenames, URLs or filter expressions.
function run(program, args, bytes) {
  return new Promise((resolve, reject) => {
    const child = execFile(`${bin}/${program}`, ['-v', 'error', '-protocol_whitelist', 'pipe', '-f', 'gif', ...args],
      { encoding: 'buffer', timeout: 5000, maxBuffer: 3 * 1024 * 1024 },
      (err, output) => err ? reject(err) : resolve(output));
    child.stdin.on('error', reject);
    child.stdin.end(bytes);
  });
}

async function contactSheet(bytes) {
  if (!bin || bytes.length > 10 * 1024 * 1024 || bytes.length < 13) return;
  const pixels = bytes.readUInt16LE(6) * bytes.readUInt16LE(8);
  if (!pixels || pixels > 4_000_000) return;
  const probe = await run('ffprobe', ['-count_packets', '-i', 'pipe:0', '-show_entries', 'stream=nb_read_packets', '-of', 'json'], bytes);
  const count = Number(JSON.parse(probe).streams[0]?.nb_read_packets);
  if (!Number.isSafeInteger(count) || count < 2 || count > 600 || count * pixels > 100_000_000) return;
  const n = count === 5 ? 4 : Math.min(count, 6);
  const cols = n === 4 ? 2 : Math.min(n, 3);
  const select = Array.from({ length: n }, (_, i) => `eq(n,${Math.round(i * (count - 1) / (n - 1))})`).join('+');
  const filters = `select='${select}',scale=384:384:force_original_aspect_ratio=decrease,tile=${cols}x${n / cols}:padding=4:color=white`;
  const png = await run('ffmpeg', ['-max_pixels', '4000000', '-i', 'pipe:0', '-vf', filters,
    '-frames:v', '1', '-f', 'image2pipe', '-c:v', 'png', 'pipe:1'], bytes);
  if (!png.length) return;
  return `data:image/png;base64,${png.toString('base64')}`;
}

// Preserve one model image per attachment so quoted-image indices remain correct.
export async function prepareGifPreviews(images) {
  const prepared = images.slice(), sheets = [], originals = [];
  for (const [i, url] of images.entries()) {
    if (!url.startsWith(GIF)) continue;
    const bytes = Buffer.from(url.slice(GIF.length), 'base64');
    const sheet = await contactSheet(bytes).catch(() => null);
    if (sheet) { prepared[i] = sheet; sheets.push(i + 1); }
    else originals.push(i + 1);
  }
  const note = [
    sheets.length && `第 ${sheets.join('、')} 张图是 GIF 的连续采样画面，按从左到右、从上到下的时间顺序理解动作。`,
    originals.length && `第 ${originals.join('、')} 张图是 GIF 原图，若只看到一帧，请仅描述可见画面。`,
  ].filter(Boolean).join('');
  return { images: prepared, note };
}
