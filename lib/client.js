/*
 * DSH 客户端入口：在左侧导航注册“WeBotHub”，并在主区域内嵌现有工作台。
 * 使用宿主共享的 React，不打开系统浏览器，也不额外启动 Web 服务。
 */
window.__ModuleLoader__.load({
  id: 'dsh-wecom-bothub',
  factory: (require) => {
    const React = require('react');
    const h = React.createElement;
    const PANEL_ID = 'dsh-wecom-bothub-chat';

    function WecomSidebarIcon({ size = 16 }) {
      return h('svg', {
        width: size,
        height: size,
        viewBox: '0 0 16 16',
        fill: 'none',
        stroke: 'currentColor',
        strokeWidth: 1,
        strokeLinecap: 'round',
        strokeLinejoin: 'round',
        'aria-hidden': true,
        focusable: false,
        style: { display: 'block', flex: 'none' },
      },
      h('path', { d: 'M2.5 2.5h11v8h-6l-3.5 3v-3H2.5z' }),
      h('path', { d: 'M5 6h6M5 8.5h4' }));
    }

    // DSH 用 <body data-ds-dark-theme> 表达夜间模式，同时会把 renderer 的
    // prefers-color-scheme 一起切换；两路都监听，任一变化就推给内嵌页面。
    function hostIsDark() {
      if (document.body?.hasAttribute('data-ds-dark-theme')) return true;
      const scheme = document.documentElement?.style?.colorScheme;
      if (scheme === 'dark') return true;
      if (scheme === 'light') return false;
      return !!(window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches);
    }

    function WecomChatPanel() {
      const [dark, setDark] = React.useState(hostIsDark);
      const frameRef = React.useRef(null);
      const darkRef = React.useRef(dark);
      darkRef.current = dark;
      const initialDark = React.useRef(dark).current;

      const pushTheme = React.useCallback(() => {
        const win = frameRef.current?.contentWindow;
        if (!win) return;
        win.postMessage({ type: 'hub-theme', dark: darkRef.current }, window.location.origin);
      }, []);

      React.useEffect(() => {
        const sync = () => setDark(hostIsDark());
        const media = window.matchMedia ? window.matchMedia('(prefers-color-scheme: dark)') : null;
        media?.addEventListener?.('change', sync);
        const observer = new MutationObserver(sync);
        if (document.body) observer.observe(document.body, { attributes: true, attributeFilter: ['data-ds-dark-theme'] });
        observer.observe(document.documentElement, { attributes: true, attributeFilter: ['style', 'data-ds-theme-source', 'class'] });
        return () => {
          media?.removeEventListener?.('change', sync);
          observer.disconnect();
        };
      }, []);

      React.useEffect(() => { pushTheme(); }, [dark, pushTheme]);

      return h('div', {
        style: {
          display: 'flex',
          width: '100%',
          height: '100%',
          minHeight: 0,
          overflow: 'hidden',
          background: initialDark ? '#16171a' : '#ffffff',
        },
      }, h('iframe', {
        ref: frameRef,
        title: 'WeBotHub',
        src: `/wecom/?embedded=1&theme=${initialDark ? 'dark' : 'light'}`,
        loading: 'eager',
        referrerPolicy: 'same-origin',
        allow: 'clipboard-read; clipboard-write',
        onLoad: pushTheme,
        style: {
          display: 'block',
          flex: '1 1 auto',
          width: '100%',
          height: '100%',
          minHeight: 0,
          border: 0,
          background: 'transparent',
        },
      }));
    }

    return {
      name: 'dsh-wecom-bothub-client',
      inject: ['slots'],
      apply(ctx) {
        if (typeof ctx.inject !== 'function') return;
        ctx.inject(['layout'], (pageCtx) =>
          pageCtx.slots.inject('main', () => {
            const unregisterPanel = pageCtx.slots.register({
              name: 'main',
              key: PANEL_ID,
            }, WecomChatPanel);
            const unregisterSidebar = pageCtx.slots.inject('sidebar.panellist', () =>
              pageCtx.slots.register({
                name: 'sidebar.panellist',
                id: PANEL_ID,
                order: 20,
                label: () => 'WeBotHub',
              }, WecomSidebarIcon));
            return () => {
              unregisterSidebar?.();
              unregisterPanel?.();
            };
          }));
      },
    };
  },
});
