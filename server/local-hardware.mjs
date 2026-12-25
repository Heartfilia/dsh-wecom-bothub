import { execFile } from 'node:child_process';
import { statfs } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';

const run = promisify(execFile);
export const HARDWARE_TOOL = 'read_local_hardware';

// system_profiler 还包含序列号、UUID 和显示器标识，只有下列字段可进入会话。
export function macHardware(profile) {
  const hw = profile.SPHardwareDataType?.[0];
  return {
    ...(hw?.machine_name && { machine: hw.machine_name }),
    ...(hw?.machine_model && { model: hw.machine_model }),
    ...(hw?.chip_type && { cpu: hw.chip_type }),
    graphics: (profile.SPDisplaysDataType || []).filter(g => g.sppci_model).map(g => ({
      model: g.sppci_model,
      ...(g.sppci_cores && { cores: Number(g.sppci_cores) }),
      ...(g.spdisplays_vram && { dedicatedMemory: g.spdisplays_vram }),
    })),
  };
}

export async function readLocalHardware() {
  const cpus = os.cpus();
  const summary = {
    source: '运行企微机器人的电脑', system: `${os.type()} ${os.release()}`, architecture: os.arch(),
    cpu: cpus[0]?.model || '未知', logicalCpus: cpus.length || os.availableParallelism(), memoryGiB: Math.round(os.totalmem() / 2 ** 30),
  };
  const disk = await statfs(path.parse(os.homedir()).root).catch(() => null);
  if (disk) summary.systemVolume = {
    capacityGB: Math.round(disk.blocks * disk.bsize / 1e9), availableGB: Math.round(disk.bavail * disk.bsize / 1e9),
  };
  if (process.platform === 'darwin') {
    const options = { timeout: 5000, maxBuffer: 1024 * 1024 };
    const [version, profile] = await Promise.all([
      run('/usr/bin/sw_vers', ['-productVersion'], options).then(r => r.stdout.trim()).catch(() => null),
      run('/usr/sbin/system_profiler', ['-json', 'SPHardwareDataType', 'SPDisplaysDataType'], options)
        .then(r => macHardware(JSON.parse(r.stdout))).catch(() => null),
    ]);
    if (version) summary.system = `macOS ${version}`;
    if (profile) Object.assign(summary, profile);
  }
  return summary;
}
