// Only Agent text goes through this renderer. Never load resources from a reply.
const renderAgentMarkdown = (() => {
  const fallback = text => `<span style="white-space:pre-wrap">${esc(text)}</span>`;
  if (!window.markdownit) return fallback;
  const md = window.markdownit({ html: false, breaks: true, linkify: true });
  md.validateLink = url => /^https?:\/\//i.test(url);
  md.renderer.rules.image = (tokens, i) => md.utils.escapeHtml(tokens[i].content || '[图片]');
  md.renderer.rules.link_open = (tokens, i, options, env, renderer) => {
    tokens[i].attrSet('target', '_blank');
    tokens[i].attrSet('rel', 'noopener noreferrer');
    return renderer.renderToken(tokens, i, options);
  };
  // Timeline refreshes also revisit completed messages. Keep a bounded cache.
  const cache = new Map();
  return (text, streaming) => {
    if (cache.has(text)) return cache.get(text);
    try {
      const html = md.render(text).trimEnd();
      if (!streaming && html.length < 32768) {
        if (cache.size >= 128) cache.delete(cache.keys().next().value);
        cache.set(text, html);
      }
      return html;
    } catch {
      return fallback(text);
    }
  };
})();
