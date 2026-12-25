import http from 'node:http';
import https from 'node:https';
import { lookup } from 'node:dns/promises';
import { BlockList, isIP } from 'node:net';

const MAX_BYTES = 10 * 1024 * 1024;
const blocked = new BlockList();
for (const [ip, prefix] of [['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8], ['169.254.0.0', 16], ['172.16.0.0', 12], ['192.0.0.0', 24], ['192.0.2.0', 24], ['192.168.0.0', 16], ['198.18.0.0', 15], ['198.51.100.0', 24], ['203.0.113.0', 24], ['224.0.0.0', 3]]) blocked.addSubnet(ip, prefix, 'ipv4');
const globalV6 = new BlockList();
globalV6.addSubnet('2000::', 3, 'ipv6');
blocked.addSubnet('2001::', 23, 'ipv6');
blocked.addSubnet('2001:db8::', 32, 'ipv6');
blocked.addSubnet('2002::', 16, 'ipv6');

export function publicAddress(address) {
  const family = isIP(address);
  if (family === 4) return !blocked.check(address, 'ipv4');
  return family === 6 && globalV6.check(address, 'ipv6') && !blocked.check(address, 'ipv6');
}

export async function resolveGifURL(value, resolve = lookup) {
  const url = new URL(value);
  if (!['https:', 'http:'].includes(url.protocol) || url.username || url.password || (url.port && !['80', '443'].includes(url.port))) throw new Error('仅支持公开的 HTTP(S) 图片地址');
  const hostname = url.hostname.replace(/^\[|\]$/g, '');
  const addresses = isIP(hostname) ? [{ address: hostname, family: isIP(hostname) }] : await resolve(hostname, { all: true, verbatim: true });
  if (!addresses.length || addresses.some(({ address }) => !publicAddress(address))) throw new Error('不支持本机或内网图片地址');
  return { url, address: addresses[0] };
}

// Pin the validated address for each hop to prevent DNS rebinding and redirect bypasses.
export async function fetchClipboardGif(value, { signal = AbortSignal.timeout(15_000) } = {}) {
  for (let redirects = 0; redirects <= 3; redirects++) {
    signal.throwIfAborted();
    const { url, address } = await resolveGifURL(value);
    const result = await new Promise((resolve, reject) => {
      const req = (url.protocol === 'https:' ? https : http).get(url, {
        signal, headers: { accept: 'image/gif,image/*;q=0.5' },
        lookup: (_host, options, cb) => cb(null, ...(options.all ? [[address]] : [address.address, address.family])),
      }, (res) => {
        if ([301, 302, 303, 307, 308].includes(res.statusCode) && res.headers.location) { res.resume(); resolve({ location: new URL(res.headers.location, url).href }); return; }
        if (res.statusCode !== 200) { res.resume(); reject(new Error(`图片下载失败：HTTP ${res.statusCode}`)); return; }
        if (Number(res.headers['content-length']) > MAX_BYTES) { res.destroy(); reject(new Error('GIF 不能超过 10MB')); return; }
        const chunks = [];
        let size = 0;
        res.on('error', reject);
        res.on('data', (chunk) => {
          size += chunk.length;
          if (size > MAX_BYTES) { res.destroy(new Error('GIF 不能超过 10MB')); return; }
          chunks.push(chunk);
        });
        res.on('end', () => {
          const bytes = Buffer.concat(chunks);
          if (!['GIF87a', 'GIF89a'].includes(bytes.subarray(0, 6).toString('ascii'))) { reject(new Error('该地址未提供原始 GIF')); return; }
          resolve({ bytes });
        });
      });
      req.on('error', reject);
    });
    if (result.bytes) return `data:image/gif;base64,${result.bytes.toString('base64')}`;
    value = result.location;
  }
  throw new Error('图片地址重定向次数过多');
}
