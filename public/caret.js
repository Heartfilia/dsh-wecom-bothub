/*
 * 自绘输入光标：隐藏原生 caret，用一层会闪、会平滑移动的竖线跟随选区。
 * 参考 claude-style 的做法，但只作用于工作台的输入框。
 * 关闭动画偏好（prefers-reduced-motion）时直接退回原生光标。
 */
(function () {
  const reduced = () => window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  let activeMeasure = null;
  document.addEventListener('selectionchange', () => activeMeasure?.());

  function initCaret(ta) {
    if (!ta || ta.dataset.caretReady === '1') return;
    const box = ta.closest('#cbox');
    if (!box || reduced()) return;
    ta.dataset.caretReady = '1';
    ta.classList.add('has-custom-caret');

    const caret = document.createElement('span');
    caret.className = 'caret-layer';
    caret.hidden = true;
    box.append(caret);

    const mirror = document.createElement('div');
    mirror.className = 'caret-mirror';
    box.append(mirror);

    let pulseTimer = null;
    let composing = false;

    function syncMirror() {
      const cs = getComputedStyle(ta);
      mirror.style.fontFamily = cs.fontFamily;
      mirror.style.fontSize = cs.fontSize;
      mirror.style.fontWeight = cs.fontWeight;
      mirror.style.fontStyle = cs.fontStyle;
      mirror.style.lineHeight = cs.lineHeight;
      mirror.style.letterSpacing = cs.letterSpacing;
      mirror.style.padding = cs.padding;
      mirror.style.border = '0';
      mirror.style.width = ta.clientWidth + 'px';
      mirror.style.left = ta.offsetLeft + 'px';
      mirror.style.top = ta.offsetTop + 'px';
    }

    function hide() { caret.hidden = true; }

    function measure() {
      if (composing || document.activeElement !== ta) return hide();
      const start = ta.selectionStart ?? 0;
      const end = ta.selectionEnd ?? 0;
      if (start !== end) return hide(); // 有选区时不画光标
      syncMirror();
      const before = ta.value.slice(0, start);
      mirror.textContent = before;
      if (/\n$/.test(before)) mirror.appendChild(document.createTextNode('\u200b'));
      const marker = document.createElement('span');
      marker.textContent = '\u200b';
      mirror.appendChild(marker);

      const mr = marker.getBoundingClientRect();
      const cr = box.getBoundingClientRect();
      const height = parseFloat(getComputedStyle(ta).lineHeight) || 24;
      const x = Math.max(0, mr.left - cr.left - 1);
      const y = Math.max(0, mr.top - cr.top - ta.scrollTop);
      caret.style.height = height + 'px';
      caret.style.transform = `translate(${x}px, ${y}px)`;
      caret.hidden = false;
    }

    function pulse() {
      box.classList.add('typing');
      clearTimeout(pulseTimer);
      pulseTimer = setTimeout(() => box.classList.remove('typing'), 320);
    }

    ta.addEventListener('input', () => { pulse(); measure(); });
    ta.addEventListener('click', measure);
    ta.addEventListener('keyup', measure);
    ta.addEventListener('keydown', measure);
    ta.addEventListener('focus', measure);
    ta.addEventListener('blur', hide);
    ta.addEventListener('scroll', measure);
    ta.addEventListener('compositionstart', () => { composing = true; hide(); });
    ta.addEventListener('compositionend', () => { composing = false; measure(); });
    activeMeasure = () => { if (document.activeElement === ta) measure(); };
    if (window.ResizeObserver) new ResizeObserver(() => { if (document.contains(ta)) measure(); }).observe(ta);
    measure();
  }

  window.initCaret = initCaret;
})();
