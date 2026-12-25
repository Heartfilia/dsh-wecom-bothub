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

    function WecomChatPanel() {
      return h('div', {
        style: {
          display: 'flex',
          width: '100%',
          height: '100%',
          minHeight: 0,
          overflow: 'hidden',
          background: '#ffffff',
        },
      }, h('iframe', {
        title: 'WeBotHub',
        src: '/wecom/?embedded=1',
        loading: 'eager',
        referrerPolicy: 'same-origin',
        allow: 'clipboard-read; clipboard-write',
        style: {
          display: 'block',
          flex: '1 1 auto',
          width: '100%',
          height: '100%',
          minHeight: 0,
          border: 0,
          background: '#ffffff',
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
