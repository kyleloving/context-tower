import { HStack, matchesKey, visibleWidth, truncateToWidth, wrapTextWithAnsi } from '@earendil-works/pi-tui';
import { installManager } from './context-manager.ts';
import { createPanel } from '../src/panel.mjs';

export default function (pi: any) {
    installManager(pi, (ctx: any, handle: Function) => {
        let panel: any;
        ctx.ui.setWidget('context-tower', (tui: any) => {
            // Pi 1.10 exposes setLayoutRoot but no public getter for the existing viewport.
            const main = tui.layoutRoot;
            if (!main || typeof tui.setLayoutRoot !== 'function') {
                return {
                    invalidate() {},
                    render: () => ['Context Tower requires Pi 1.10 fullscreen. Use /context-manager.'],
                };
            }
            panel = createPanel(tui, ctx.ui, handle, {
                matchesKey,
                visibleWidth,
                truncateToWidth,
                wrapTextWithAnsi,
            });
            const root = new HStack([
                { component: main, basis: 0, grow: 1, visible: ({ width }) => width >= 90 || !panel.focused },
                { component: panel, basis: 33, shrink: 0, visible: ({ width }) => width >= 90 },
                { component: panel, basis: 0, grow: 1, visible: ({ width }) => width < 90 && panel.focused },
            ]);
            tui.setLayoutRoot(root);
            const off = tui.addInputListener((data: string) => {
                if (matchesKey(data, 'f4') && !tui.hasOverlay()) {
                    panel.toggle();
                    return { consume: true };
                }
            });
            const dispose = panel.dispose;
            panel.dispose = () => {
                off();
                dispose();
                if (tui.layoutRoot === root) tui.setLayoutRoot(main);
            };
            return { invalidate() {}, render: () => [], dispose: panel.dispose };
        });
        return panel;
    });
}
