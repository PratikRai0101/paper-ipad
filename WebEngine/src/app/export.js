/**
 * Export & Share popover: PNG/JPG/SVG/PDF/HTML export, browser print-to-PDF, and
 * copy-JSX + Tailwind action.
 * Public API: createExport(app, { afterTitleCommitted, saveCurrentProjectNow }) -> { bindExport }.
 */
import { escapeHtml, serializeCode } from '../codegen.js';
import { rasterize } from '../exporter.js';

/** @typedef {Window & { webkit?: { messageHandlers?: { paperNative?: { postMessage(message: any): void } } } }} WebkitWindow */

export function createExport(app, { afterTitleCommitted, saveCurrentProjectNow }) {
  /** Opens the browser's print dialog, where "Save as PDF" is, with one artboard per page and nothing else */
  const printBoards = (boards, name) => {
    try {
      const sheets = boards.map((el) => app.agent.layerSvg(el));
      const frame = document.createElement('iframe');
      frame.id = 'printFrame';
      frame.style.cssText = 'position:fixed;left:-10000px;width:1px;height:1px;border:0;';
      document.getElementById('printFrame')?.remove();
      document.body.appendChild(frame);
      const doc = frame.contentDocument;
      doc.title = name;
      doc.head.innerHTML = `<style>*{-webkit-print-color-adjust:exact;print-color-adjust:exact}body{margin:0}section{break-after:page;overflow:hidden}section:last-child{break-after:auto}svg{display:block}
        ${sheets.map(({ width, height }, i) => `@page sheet${i}{size:${width}px ${height}px;margin:0}section:nth-child(${i + 1}){page:sheet${i};width:${width}px;height:${height}px}`).join('')}</style>`;
      doc.body.innerHTML = sheets.map(({ svg }) => `<section>${svg}</section>`).join('');
      frame.contentWindow.addEventListener('afterprint', () => setTimeout(() => frame.remove(), 0));
      Promise.all([...doc.images].map((img) => img.decode().catch(() => {}))).then(() => frame.contentWindow.print());
    } catch (err) {
      app.showToast(`Could not export PDF: ${err.message}`);
    }
  };

  const bindExport = () => {
    // Export & Native iPadOS Share Sheet Popover
    const exportPop = document.getElementById('exportPopover');
    const closeExport = () => {
      exportPop.classList.add('hidden');
      app.syncNativeExclusions();
    };
    document.getElementById('btnOpenExport')?.addEventListener('click', (e) => {
      e.stopPropagation();
      exportPop.classList.toggle('hidden');
      app.syncNativeExclusions();
    });
    document.getElementById('btnCloseExport')?.addEventListener('click', closeExport);
    const postNative = (message) => /** @type {WebkitWindow} */ (window).webkit.messageHandlers.paperNative.postMessage(message);
    const exportName = (el) => (el?.dataset.label || app._lastSavedDocName || 'Paper').replace(/[^\w .-]+/g, '-').trim() || 'Paper';
    const download = (blob, filename) => {
      const a = document.createElement('a');
      a.href = URL.createObjectURL(blob);
      a.download = filename;
      a.click();
      setTimeout(() => URL.revokeObjectURL(a.href), 60000);
      app.showToast(`Downloaded ${filename}`);
    };
    /** The selected artboard, or the first one */
    const exportTarget = () => {
      const board = app.scene.selectedEl?.closest('.paper-artboard') || app.worldEl.querySelector('.paper-artboard');
      if (!board) app.showToast('There is nothing on this page to export');
      return board;
    };
    const shareImage = async (format) => {
      closeExport();
      if (!app.isNativeHost) {
        const board = exportTarget();
        if (!board) return;
        try {
          const { data, mimeType } = await rasterize(app.agent.layerSvg(board), format, '2x');
          download(await (await fetch(`data:${mimeType};base64,${data}`)).blob(), `${exportName(board)}.${format}`);
        } catch (err) {
          app.showToast(`Could not export ${format.toUpperCase()}: ${err.message}`);
        }
        return;
      }
      // Hide all transient UI chrome (selection handles, 120Hz pill, thumb rail, popovers) for a pure export!
      app.stageEl.classList.add('capturing-thumb');
      const selAb = app.scene.selectedEl?.closest('.paper-artboard');
      const sr = app.stageEl.getBoundingClientRect();
      let targetRect = { x: sr.left, y: sr.top, w: sr.width, h: sr.height };
      if (selAb) {
        const ar = selAb.getBoundingClientRect();
        // Intersect selected artboard with visible canvas stage (+ subtle 12px breathing room)
        const pad = 12;
        const x1 = Math.max(sr.left, ar.left - pad);
        const y1 = Math.max(sr.top, ar.top - pad);
        const x2 = Math.min(sr.right, ar.right + pad);
        const y2 = Math.min(sr.bottom, ar.bottom + pad);
        if ((x2 - x1) > 60 && (y2 - y1) > 60) targetRect = { x: x1, y: y1, w: x2 - x1, h: y2 - y1 };
      }
      requestAnimationFrame(() => requestAnimationFrame(() => {
        postNative({ type: 'shareSnapshot', rect: targetRect, ...(format === 'jpg' && { format, name: exportName(selAb) }) });
      }));
    };
    document.getElementById('btnSharePng')?.addEventListener('click', () => shareImage('png'));
    document.getElementById('btnExportJpg').addEventListener('click', () => shareImage('jpg'));
    document.getElementById('btnExportSvg').addEventListener('click', () => {
      closeExport();
      const board = exportTarget();
      if (!board) return;
      try {
        const { svg } = app.agent.layerSvg(board);
        const name = `${exportName(board)}.svg`;
        if (!app.isNativeHost) {
          download(new Blob([svg], { type: 'image/svg+xml' }), name);
          return;
        }
        const bytes = new TextEncoder().encode(svg);
        let binary = '';
        for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
        postNative({ type: 'shareFile', name, mimeType: 'image/svg+xml', base64: btoa(binary) });
      } catch (err) {
        app.showToast(`Could not export SVG: ${err.message}`);
      }
    });
    document.getElementById('btnExportPdf').addEventListener('click', () => {
      closeExport();
      const selAb = app.scene.selectedEl?.closest('.paper-artboard');
      const boards = selAb ? [selAb] : [...app.worldEl.querySelectorAll('.paper-artboard')];
      if (!boards.length) {
        app.showToast('There is nothing on this page to export');
        return;
      }
      const name = selAb ? exportName(selAb) : app._lastSavedDocName || 'Paper';
      if (app.isNativeHost) postNative({ type: 'exportPDF', name, ...(selAb && { nodeIds: [selAb.dataset.nodeId] }) });
      else printBoards(boards, name);
    });
    document.getElementById('btnShareHtml')?.addEventListener('click', () => {
      closeExport();
      afterTitleCommitted(() => {
        const snap = saveCurrentProjectNow();
        if (!snap) {
          app.showToast('Project is still loading. Try again in a moment');
          return;
        }
        if (app.isNativeHost) {
          /** @type {WebkitWindow} */ (window).webkit.messageHandlers.paperNative.postMessage({ type: 'shareHTML', ...snap });
          return;
        }
        const bg = snap.pageBg || '#EEEEEE';
        const fg = '#181818';
        const safeCss = (snap.tokensCSS || '').replace(/<\//g, '<\\/');
        const docHtml = `<!DOCTYPE html><html lang="en"><head><meta charset="UTF-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${escapeHtml(snap.name)} - Paper for iPad</title><style>*{box-sizing:border-box;margin:0;padding:0;}body{background:${bg};color:${fg};font-family:-apple-system,BlinkMacSystemFont,'SF Pro Text',sans-serif;min-height:100vh;padding:40px;position:relative;}.paper-artboard{position:absolute;box-shadow:0 12px 32px rgba(0,0,0,0.08);}.ab-label{display:none;}[data-shader]{background:linear-gradient(135deg,#243b6b 0%,#81ACEC 48%,#e6a17a 100%) !important;}[data-shader] canvas.paper-gl-canvas{display:none;}</style><style id="paper-tokens">${safeCss}</style></head><body>${snap.plainHTML}</body></html>`;
        const blob = new Blob([docHtml], { type: 'text/html' });
        download(blob, `${snap.name}.html`);
      });
    });
    document.getElementById('btnExportCopyJsx')?.addEventListener('click', () => {
      closeExport();
      const sel = app.scene.selectedEl;
      if (!sel) {
        app.showToast('Select a layer to copy JSX');
        return;
      }
      const code = serializeCode(sel, 'tailwind');
      navigator.clipboard?.writeText(code);
      app.tools.emitAudio('commit');
      app.showToast('Copied JSX + Tailwind to clipboard');
    });
  };

  return { bindExport };
}
