import { parse } from 'shell-quote';
import path from 'node:path';

export const OPEN_WEB_TOOLS = Object.freeze(['web_search', 'web_fetch']);

const shellTools = new Set([
  'bash', 'shell', 'exec', 'exec_command', 'run', 'run_command', 'terminal', 'local_shell',
  'shell_exec', 'run_shell_command',
]);

const transferOptions = {
  curl: {
    flags: new Set(['--silent', '--show-error', '--fail', '--fail-with-body', '--location', '--head', '--compressed', '--insecure', '--remote-name', '--create-dirs', '--retry-all-errors', '--ipv4', '--ipv6', '--globoff', '--get', '--no-progress-meter']),
    values: new Set(['--max-time', '--connect-timeout', '--retry', '--retry-delay', '--retry-max-time', '--user-agent', '--header', '--request', '--data', '--data-raw', '--data-urlencode', '--data-binary', '--referer', '--range', '--write-out', '--proxy', '--noproxy', '--limit-rate']),
    paths: new Set(['--output', '--output-dir', '--dump-header']),
    urls: new Set(['--url']),
    shortFlags: 'sSfLIkO46gG',
    shortValues: 'mAXHdrewx',
    shortPaths: 'oD',
  },
  wget: {
    flags: new Set(['--quiet', '--no-verbose', '--verbose', '--server-response', '--continue', '--timestamping', '--no-check-certificate', '--https-only', '--no-proxy', '--spider', '--content-disposition', '--trust-server-names', '--no-clobber']),
    values: new Set(['--timeout', '--dns-timeout', '--connect-timeout', '--read-timeout', '--tries', '--waitretry', '--user-agent', '--header', '--referer', '--limit-rate', '--max-redirect']),
    paths: new Set(['--output-document', '--directory-prefix', '--output-file', '--append-output']),
    urls: new Set(),
    shortFlags: 'qvScN',
    shortValues: 'TtUw',
    shortPaths: 'OPoa',
  },
};

const isHttpUrl = (value) => {
  try { return ['http:', 'https:'].includes(new URL(value).protocol); } catch { return false; }
};

function transfer(argv) {
  if (!Object.hasOwn(transferOptions, argv[0])) return null;
  const options = transferOptions[argv[0]];
  if (!options) return null;
  const paths = [];
  const urls = [];
  const flags = new Set();
  const outputs = [];
  let outputDir = '';
  const valueOk = (kind, value, option) => {
    if (typeof value !== 'string' || !value || value.startsWith('@')) return false;
    if (['--write-out', 'w'].includes(option) && value.includes('%output{')) return false;
    if (kind === 'path') {
      if (value !== '-') paths.push(value);
      if (['--output-dir', '--directory-prefix', 'P'].includes(option)) outputDir = value;
      if (['--output', '--output-document', argv[0] === 'curl' ? 'o' : 'O'].includes(option)) outputs.push(value);
    }
    if (kind === 'url') { if (!isHttpUrl(value)) return false; urls.push(value); }
    return true;
  };
  for (let i = 1; i < argv.length; i += 1) {
    const arg = argv[i];
    if (!arg.startsWith('-') || arg === '--') {
      const rest = arg === '--' ? argv.slice(i + 1) : [arg];
      if (!rest.length || !rest.every((url) => valueOk('url', url))) return null;
      if (arg === '--') break;
      continue;
    }
    if (arg.startsWith('--')) {
      const equal = arg.indexOf('=');
      const name = equal < 0 ? arg : arg.slice(0, equal);
      if (options.flags.has(name) && equal < 0) { flags.add(name); continue; }
      const kind = options.paths.has(name) ? 'path' : options.urls.has(name) ? 'url' : options.values.has(name) ? 'value' : '';
      const value = equal < 0 ? argv[++i] : arg.slice(equal + 1);
      if (name === '--data-urlencode' && value?.includes('@')) return null;
      if (!kind || !valueOk(kind, value, name)) return null;
      continue;
    }
    for (let j = 1; j < arg.length; j += 1) {
      const flag = arg[j];
      if (options.shortFlags.includes(flag)) { flags.add(flag); continue; }
      const kind = options.shortPaths.includes(flag) ? 'path' : options.shortValues.includes(flag) ? 'value' : '';
      if (!kind || !valueOk(kind, arg.slice(j + 1) || argv[++i], flag)) return null;
      break;
    }
    if (arg === '-') return null;
  }
  if (!urls.length) return null;
  if (argv[0] === 'curl') {
    // URL globbing and response-selected filenames cannot be checked as fixed paths.
    if (!flags.has('--globoff') && !flags.has('g') && urls.some((url) => /[{}\[\]]/.test(url))) return null;
    if (flags.has('--remote-name') || flags.has('O')) {
      for (const url of urls) {
        const name = url.split(/[?#]/, 1)[0].split('/').at(-1);
        if (!name) return null;
        outputs.push(name);
      }
    }
    for (const output of outputs) if (output !== '-') paths.push(outputDir ? path.join(outputDir, output) : output);
  } else if (!outputs.length && !flags.has('--spider')) {
    if (flags.has('--content-disposition') || flags.has('--trust-server-names')) return null;
    for (const url of urls) {
      const parsed = new URL(url);
      const name = (parsed.pathname.split('/').at(-1) || 'index.html') + parsed.search;
      // wget may decode escaped filename characters; check both representations.
      let decoded;
      try { decoded = decodeURIComponent(name); } catch { return null; }
      for (const output of [name, decoded]) paths.push(outputDir ? path.join(outputDir, output) : output);
    }
  }
  return { paths: [...new Set(paths)] };
}

function isPreview(argv) {
  if (argv[0] === 'wc') return argv.slice(1).every((arg) => /^-[clmwL]+$/.test(arg));
  if (!['head', 'tail'].includes(argv[0])) return false;
  for (let i = 1; i < argv.length; i += 1) {
    const arg = argv[i];
    if (/^-[cn]$/.test(arg)) { if (!/^\d+$/.test(argv[++i] || '')) return false; }
    else if (!/^-(?:[cn])?\d+$/.test(arg)) return false;
  }
  return true;
}

/** Only recognize bounded HTTP transfers, not arbitrary commands containing curl/wget. */
export function networkCommand(command) {
  if (typeof command !== 'string' || /[\0\r\n$`]/.test(command)) return null;
  let tokens;
  try { tokens = parse(command); } catch { return null; }
  const stages = [[]];
  const paths = [];
  for (let i = 0; i < tokens.length; i += 1) {
    const token = tokens[i];
    if (typeof token === 'string') { stages.at(-1).push(token); continue; }
    if (token.op === '|' && stages.at(-1).length) { stages.push([]); continue; }
    if (['>', '>>'].includes(token.op) && stages.at(-1).length && i === tokens.length - 2 && typeof tokens[i + 1] === 'string') {
      paths.push(tokens[++i]);
      continue;
    }
    return null;
  }
  const request = transfer(stages[0]);
  if (!request || !stages.slice(1).every(isPreview)) return null;
  return { paths: [...request.paths, ...paths] };
}

export function shellNetworkCommand(toolName, args) {
  if (!shellTools.has(toolName)) return null;
  if (typeof args === 'string') return networkCommand(args);
  if (!args || typeof args !== 'object') return null;
  const commands = ['command', 'cmd', 'script', 'code', 'input'].filter((key) => typeof args[key] === 'string');
  return commands.length === 1 ? networkCommand(args[commands[0]]) : null;
}

export function isOpenNetworkOperation(toolName, args) {
  return OPEN_WEB_TOOLS.includes(toolName) || !!shellNetworkCommand(toolName, args);
}
