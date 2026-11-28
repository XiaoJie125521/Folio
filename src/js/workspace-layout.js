/**
 * Clamp preferred pane widths to the actual working viewport.
 * `chrome` is the width of everything in the row that is not a pane: the activity bar, the
 * splitters and any gaps between the panes. The editor always keeps at least 240px.
 */
export function workspaceWidths(width, {sidebar = 292, preview = 468, showSidebar = true, showPreview = true, chrome = 51} = {}) {
  width = Math.max(0, Number(width) || 0);
  const side = showSidebar ? Math.min(Math.max(160, Number(sidebar) || 292), 520, Math.max(160, width * .32)) : 0;
  const available = Math.max(0, width - Math.max(0, Number(chrome) || 0) - side);
  const minEditor = Math.min(240, available);
  const maxPreview = Math.max(0, available - minEditor);
  const minPreview = Math.min(200, maxPreview);
  const pdf = showPreview ? Math.min(Math.max(minPreview, Number(preview) || 468), maxPreview) : 0;
  return {sidebar: Math.round(side), preview: Math.round(pdf)};
}
