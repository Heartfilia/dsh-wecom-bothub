/**
 * 流式文本落库节流。
 *
 * 模型增量可能每秒几十上百次，逐条写 SQLite 会把事件循环堵住，SSE 反而变成
 * 「卡住然后一次性弹出」。这里把写入合并到 ~120ms 一次，结束时强制 flush。
 */
export function createTextThrottle(write, { intervalMs = 120 } = {}) {
  let timer = null;
  let pending = null;
  let last = 0;

  const flushNow = () => {
    if (pending === null) return;
    const value = pending;
    pending = null;
    last = Date.now();
    write(value);
  };

  return {
    push(text) {
      pending = text;
      const wait = Math.max(0, intervalMs - (Date.now() - last));
      if (wait === 0) {
        clearTimeout(timer);
        timer = null;
        flushNow();
        return;
      }
      if (!timer) timer = setTimeout(() => { timer = null; flushNow(); }, wait);
    },
    /** 结束前把最后一段写下去（可传入最终文本）。 */
    flush(text) {
      clearTimeout(timer);
      timer = null;
      if (text !== undefined) pending = text;
      flushNow();
    },
    cancel() {
      clearTimeout(timer);
      timer = null;
      pending = null;
    },
  };
}
