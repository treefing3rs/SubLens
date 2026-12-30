import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowDown,
  ArrowUp,
  ChevronRight,
  Copy,
  Edit3,
  FileVideo,
  Folder,
  FolderOpen,
  GripVertical,
  Subtitles,
  Trash2,
} from 'lucide-react';
import type { ExplorerSortDir, ExplorerSortMode } from '@/core/prefs';
import type { DirEntryItem, HistoryEntry } from '@/core/types';
import styles from './anthropicClaude.module.css';

const SORT_LABELS: { id: ExplorerSortMode; label: string }[] = [
  { id: 'name', label: '名称' },
  { id: 'recent-watch', label: '最近看' },
  { id: 'modified', label: '修改' },
  { id: 'progress', label: '进度' },
  { id: 'manual', label: '手动' },
];

interface ContextMenuState {
  x: number;
  y: number;
  item: DirEntryItem;
  confirmTrash: boolean;
}

interface DragState {
  dirPath: string;
  sourceName: string;
  overName: string | null;
  position: 'before' | 'after';
  cursorX: number;
  cursorY: number;
}

function normPath(p: string): string {
  return p.replace(/\//g, '\\').replace(/\\+$/, '').toLowerCase();
}

function getFolderWatchStats(
  folderPath: string,
  historyEntries: HistoryEntry[],
): { latestWatchedAt: number; avgProgress: number } {
  const prefix = `${folderPath.replace(/[\\/]+$/, '').toLowerCase()}\\`;
  let latest = 0;
  let sumPct = 0;
  let count = 0;
  for (const h of historyEntries) {
    const p = h.mediaPath.replace(/\//g, '\\').toLowerCase();
    if (p.startsWith(prefix)) {
      if (h.updatedAt > latest) latest = h.updatedAt;
      if (h.durationSec > 0) {
        sumPct += Math.min(1, h.lastPositionSec / h.durationSec);
        count += 1;
      }
    }
  }
  return { latestWatchedAt: latest, avgProgress: count > 0 ? sumPct / count : 0 };
}

function sortDirEntries(
  dirPath: string,
  items: DirEntryItem[],
  sortMode: ExplorerSortMode,
  sortDir: ExplorerSortDir,
  normManualOrderByDir: Record<string, string[]>,
  normHistoryByPath: Record<string, HistoryEntry>,
  allHistory: HistoryEntry[],
): DirEntryItem[] {
  if (items.length <= 1) return items;

  if (sortMode === 'manual') {
    const order = normManualOrderByDir[normPath(dirPath)];
    if (!order || order.length === 0) return items;
    const rank = new Map<string, number>();
    order.forEach((name, idx) => rank.set(name, idx));
    return [...items].sort((a, b) => {
      const ra = rank.has(a.name) ? rank.get(a.name)! : Number.MAX_SAFE_INTEGER;
      const rb = rank.has(b.name) ? rank.get(b.name)! : Number.MAX_SAFE_INTEGER;
      if (ra !== rb) return ra - rb;
      return a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: 'base' });
    });
  }

  const mul = sortDir === 'asc' ? 1 : -1;
  const kindRank = (k: DirEntryItem['kind']) =>
    k === 'dir' ? 0 : k === 'video' ? 1 : 2;

  return [...items].sort((a, b) => {
    const ka = kindRank(a.kind);
    const kb = kindRank(b.kind);
    if (ka !== kb) return ka - kb;

    if (sortMode === 'name') {
      return (
        a.name.localeCompare(b.name, undefined, {
          numeric: true,
          sensitivity: 'base',
        }) * mul
      );
    }

    if (sortMode === 'modified') {
      const ma = a.modifiedMs ?? 0;
      const mb = b.modifiedMs ?? 0;
      if (ma !== mb) return (ma - mb) * mul;
      return a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: 'base' });
    }

    if (sortMode === 'recent-watch') {
      const wa =
        a.kind === 'dir'
          ? getFolderWatchStats(a.path, allHistory).latestWatchedAt
          : normHistoryByPath[normPath(a.path)]?.updatedAt ?? 0;
      const wb =
        b.kind === 'dir'
          ? getFolderWatchStats(b.path, allHistory).latestWatchedAt
          : normHistoryByPath[normPath(b.path)]?.updatedAt ?? 0;
      if (wa !== wb) return (wa - wb) * mul;
      return a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: 'base' });
    }

    if (sortMode === 'progress') {
      const pctOf = (entry: DirEntryItem) => {
        if (entry.kind === 'dir') {
          return getFolderWatchStats(entry.path, allHistory).avgProgress;
        }
        const h = normHistoryByPath[normPath(entry.path)];
        return h && h.durationSec > 0 ? Math.min(1, h.lastPositionSec / h.durationSec) : -1;
      };
      const pa = pctOf(a);
      const pb = pctOf(b);
      if (pa !== pb) return (pa - pb) * mul;
      return a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: 'base' });
    }

    return 0;
  });
}

export interface LibraryExplorerProps {
  rootPath: string;
  entriesByDir: Record<string, DirEntryItem[]>;
  expandedDirs: Record<string, boolean>;
  historyByPath: Record<string, HistoryEntry>;
  sortMode: ExplorerSortMode;
  sortDir: ExplorerSortDir;
  manualOrderByDir: Record<string, string[]>;
  activeVideoPath?: string;
  activeSubPath?: string | null;
  activeVideoRef?: React.RefObject<HTMLButtonElement | null>;
  onChangeSort: (mode: ExplorerSortMode, dir?: ExplorerSortDir) => void;
  onReorderDir: (dirPath: string, orderedNames: string[]) => void;
  onToggleDir: (dirPath: string) => void;
  onOpenVideo: (path: string) => void;
  onOpenSub: (path: string) => void;
  onRevealInExplorer: (path: string) => Promise<void>;
  onRenameEntry: (oldPath: string, newName: string) => Promise<string>;
  onTrashEntry: (path: string) => Promise<void>;
}

interface BranchProps {
  dirPath: string;
  depth: number;
  entriesByDir: Record<string, DirEntryItem[]>;
  expandedDirs: Record<string, boolean>;
  historyByPath: Record<string, HistoryEntry>;
  allHistory: HistoryEntry[];
  sortMode: ExplorerSortMode;
  sortDir: ExplorerSortDir;
  manualOrderByDir: Record<string, string[]>;
  activeVideoPath?: string;
  activeSubPath?: string | null;
  activeVideoRef?: React.RefObject<HTMLButtonElement | null>;
  renamingPath: string | null;
  renameDraft: string;
  onRenameDraftChange: (v: string) => void;
  onCommitRename: () => void;
  onCancelRename: () => void;
  dragState: DragState | null;
  onStartPointerDrag: (
    e: React.PointerEvent,
    dirPath: string,
    sourceName: string,
    sortedItems: DirEntryItem[],
  ) => void;
  wasJustDragged: () => boolean;
  onToggleDir: (dirPath: string) => void;
  onOpenVideo: (path: string) => void;
  onOpenSub: (path: string) => void;
  onOpenContextMenu: (e: React.MouseEvent, item: DirEntryItem) => void;
}

const ExplorerBranch: React.FC<BranchProps> = ({
  dirPath,
  depth,
  entriesByDir,
  expandedDirs,
  historyByPath,
  allHistory,
  sortMode,
  sortDir,
  manualOrderByDir,
  activeVideoPath,
  activeSubPath,
  activeVideoRef,
  renamingPath,
  renameDraft,
  onRenameDraftChange,
  onCommitRename,
  onCancelRename,
  dragState,
  onStartPointerDrag,
  wasJustDragged,
  onToggleDir,
  onOpenVideo,
  onOpenSub,
  onOpenContextMenu,
}) => {
  const rawItems = entriesByDir[dirPath];
  const normExpandedSet = useMemo(() => {
    const set = new Set<string>();
    for (const [k, v] of Object.entries(expandedDirs)) {
      if (v) set.add(normPath(k));
    }
    return set;
  }, [expandedDirs]);
  const normHistoryByPath = useMemo(() => {
    const map: Record<string, HistoryEntry> = {};
    for (const [k, v] of Object.entries(historyByPath)) {
      map[normPath(k)] = v;
    }
    return map;
  }, [historyByPath]);
  const normManualOrderByDir = useMemo(() => {
    const map: Record<string, string[]> = {};
    for (const [k, v] of Object.entries(manualOrderByDir)) {
      map[normPath(k)] = v;
    }
    return map;
  }, [manualOrderByDir]);
  const normActiveVideo = activeVideoPath ? normPath(activeVideoPath) : '';
  const normActiveSub = activeSubPath ? normPath(activeSubPath) : '';

  const sortedItems = useMemo(() => {
    if (!rawItems) return null;
    return sortDirEntries(
      dirPath,
      rawItems,
      sortMode,
      sortDir,
      normManualOrderByDir,
      normHistoryByPath,
      allHistory,
    );
  }, [
    dirPath,
    rawItems,
    sortMode,
    sortDir,
    normManualOrderByDir,
    normHistoryByPath,
    allHistory,
  ]);

  if (!sortedItems) {
    return (
      <div className={styles.muted} style={{ paddingLeft: depth * 14 + 10 }}>
        加载中…
      </div>
    );
  }
  if (sortedItems.length === 0) {
    return (
      <div className={styles.muted} style={{ paddingLeft: depth * 14 + 10 }}>
        （空目录）
      </div>
    );
  }

  const isManual = sortMode === 'manual';

  return (
    <>
      {sortedItems.map((item) => {
        const isDir = item.kind === 'dir';
        const itemNorm = normPath(item.path);
        const isExpanded = isDir && normExpandedSet.has(itemNorm);
        const isActiveVideo = item.kind === 'video' && Boolean(normActiveVideo) && itemNorm === normActiveVideo;
        const isActive =
          isActiveVideo ||
          (item.kind === 'subtitle' && Boolean(normActiveSub) && itemNorm === normActiveSub);
        const isRenaming = renamingPath === item.path;

        const hist = item.kind === 'video' ? normHistoryByPath[itemNorm] : undefined;
        const pct =
          hist && hist.durationSec > 0
            ? Math.min(100, Math.round((hist.lastPositionSec / hist.durationSec) * 100))
            : null;

        const isDraggingSelf =
          dragState?.dirPath === dirPath && dragState.sourceName === item.name;
        const isDragOverBefore =
          dragState?.dirPath === dirPath &&
          dragState.overName === item.name &&
          dragState.sourceName !== item.name &&
          dragState.position === 'before';
        const isDragOverAfter =
          dragState?.dirPath === dirPath &&
          dragState.overName === item.name &&
          dragState.sourceName !== item.name &&
          dragState.position === 'after';

        return (
          <React.Fragment key={item.path}>
            {isRenaming ? (
              <div
                className={styles.treeRenameRow}
                style={{ paddingLeft: depth * 13 + 8 }}
              >
                <input
                  className={styles.treeRenameInput}
                  value={renameDraft}
                  autoFocus
                  onFocus={(e) => {
                    // Select filename stem without extension for convenience
                    const v = e.currentTarget.value;
                    const dot = isDir ? -1 : v.lastIndexOf('.');
                    e.currentTarget.setSelectionRange(0, dot > 0 ? dot : v.length);
                  }}
                  onChange={(e) => onRenameDraftChange(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') {
                      e.preventDefault();
                      onCommitRename();
                    } else if (e.key === 'Escape') {
                      e.preventDefault();
                      onCancelRename();
                    }
                  }}
                  onBlur={onCommitRename}
                />
              </div>
            ) : (
              <button
                ref={isActiveVideo ? activeVideoRef : undefined}
                data-sort-dir={dirPath}
                data-sort-name={item.name}
                onPointerDown={(e) => {
                  if (isManual) {
                    onStartPointerDrag(e, dirPath, item.name, sortedItems);
                  }
                }}
                onContextMenu={(e) => onOpenContextMenu(e, item)}
                className={`${styles.treeRow} ${isActive ? styles.treeRowActive : ''} ${
                  isDraggingSelf ? styles.treeRowDragging : ''
                } ${isDragOverBefore ? styles.treeDropBefore : ''} ${
                  isDragOverAfter ? styles.treeDropAfter : ''
                }`}
                style={{ paddingLeft: depth * 13 + 8 }}
                title={item.name}
                onClick={() => {
                  if (wasJustDragged()) return;
                  if (isDir) onToggleDir(item.path);
                  else if (item.kind === 'video') onOpenVideo(item.path);
                  else onOpenSub(item.path);
                }}
              >
                {isManual && (
                  <GripVertical
                    size={11}
                    style={{ opacity: 0.42, flexShrink: 0, cursor: 'grab' }}
                  />
                )}
                {isDir ? (
                  <>
                    <ChevronRight
                      size={13}
                      className={`${styles.chevronAnim} ${
                        isExpanded ? styles.chevronRotated : ''
                      }`}
                    />
                    <Folder size={13} style={{ color: '#d97757', flexShrink: 0 }} />
                  </>
                ) : item.kind === 'video' ? (
                  <FileVideo size={13} style={{ opacity: 0.72, flexShrink: 0 }} />
                ) : (
                  <Subtitles size={13} style={{ opacity: 0.55, flexShrink: 0 }} />
                )}
                <span
                  className={`${styles.treeName} ${
                    item.kind === 'subtitle' ? styles.treeSubName : ''
                  }`}
                >
                  {item.name}
                </span>
                {pct !== null && pct > 0 && (
                  <span
                    className={`${styles.pctTag} ${pct >= 92 ? styles.pctDone : ''}`}
                  >
                    {pct >= 92 ? '✓' : `${pct}%`}
                  </span>
                )}
              </button>
            )}
            {isDir && (
              <div
                className={`${styles.folderAccordion} ${
                  isExpanded ? styles.folderAccordionOpen : ''
                }`}
              >
                <div className={styles.folderInner}>
                  {isExpanded && (
                    <ExplorerBranch
                      dirPath={item.path}
                      depth={depth + 1}
                      entriesByDir={entriesByDir}
                      expandedDirs={expandedDirs}
                      historyByPath={historyByPath}
                      allHistory={allHistory}
                      sortMode={sortMode}
                      sortDir={sortDir}
                      manualOrderByDir={manualOrderByDir}
                      activeVideoPath={activeVideoPath}
                      activeSubPath={activeSubPath}
                      activeVideoRef={activeVideoRef}
                      renamingPath={renamingPath}
                      renameDraft={renameDraft}
                      onRenameDraftChange={onRenameDraftChange}
                      onCommitRename={onCommitRename}
                      onCancelRename={onCancelRename}
                      dragState={dragState}
                      onStartPointerDrag={onStartPointerDrag}
                      wasJustDragged={wasJustDragged}
                      onToggleDir={onToggleDir}
                      onOpenVideo={onOpenVideo}
                      onOpenSub={onOpenSub}
                      onOpenContextMenu={onOpenContextMenu}
                    />
                  )}
                </div>
              </div>
            )}
          </React.Fragment>
        );
      })}
    </>
  );
};

export const LibraryExplorer: React.FC<LibraryExplorerProps> = React.memo(({
  rootPath,
  entriesByDir,
  expandedDirs,
  historyByPath,
  sortMode,
  sortDir,
  manualOrderByDir,
  activeVideoPath,
  activeSubPath,
  activeVideoRef,
  onChangeSort,
  onReorderDir,
  onToggleDir,
  onOpenVideo,
  onOpenSub,
  onRevealInExplorer,
  onRenameEntry,
  onTrashEntry,
}) => {
  const [menu, setMenu] = useState<ContextMenuState | null>(null);
  const [renamingPath, setRenamingPath] = useState<string | null>(null);
  const [renameDraft, setRenameDraft] = useState('');
  const [opToast, setOpToast] = useState<string | null>(null);
  const [dragState, setDragState] = useState<DragState | null>(null);
  const wrapRef = useRef<HTMLDivElement | null>(null);
  const justDraggedRef = useRef(false);
  const pendingDragRef = useRef<{
    dirPath: string;
    sourceName: string;
    orderedNames: string[];
    startX: number;
    startY: number;
    started: boolean;
    overName: string | null;
    position: 'before' | 'after';
  } | null>(null);

  const onReorderDirRef = useRef(onReorderDir);
  onReorderDirRef.current = onReorderDir;

  // Pointer-based drag reorder (bypasses Tauri v2 dragDropEnabled OLE interception cleanly!)
  useEffect(() => {
    const computeTarget = (dirPath: string, clientY: number) => {
      const container = wrapRef.current;
      if (!container) return null;
      const rows = Array.from(
        container.querySelectorAll<HTMLElement>('[data-sort-dir][data-sort-name]'),
      ).filter((el) => el.dataset.sortDir === dirPath);
      if (rows.length === 0) return null;

      let bestName: string | null = null;
      let bestPos: 'before' | 'after' = 'before';
      let bestDist = Infinity;

      for (const row of rows) {
        const name = row.dataset.sortName;
        if (!name) continue;
        const rect = row.getBoundingClientRect();
        if (rect.height === 0) continue;
        if (clientY >= rect.top && clientY <= rect.bottom) {
          return {
            name,
            pos: (clientY - rect.top < rect.height / 2 ? 'before' : 'after') as
              | 'before'
              | 'after',
          };
        }
        const mid = rect.top + rect.height / 2;
        const dist = Math.abs(clientY - mid);
        if (dist < bestDist) {
          bestDist = dist;
          bestName = name;
          bestPos = clientY < mid ? 'before' : 'after';
        }
      }
      return bestName ? { name: bestName, pos: bestPos } : null;
    };

    const onPointerMove = (e: PointerEvent) => {
      const pd = pendingDragRef.current;
      if (!pd) return;
      if (!pd.started) {
        if (Math.hypot(e.clientX - pd.startX, e.clientY - pd.startY) < 5) {
          return;
        }
        pd.started = true;
        justDraggedRef.current = true;
      }
      const hit = computeTarget(pd.dirPath, e.clientY);
      pd.overName = hit?.name ?? null;
      pd.position = hit?.pos ?? 'before';
      setDragState({
        dirPath: pd.dirPath,
        sourceName: pd.sourceName,
        overName: pd.overName,
        position: pd.position,
        cursorX: e.clientX,
        cursorY: e.clientY,
      });
    };

    const finishDrag = (commit: boolean) => {
      const pd = pendingDragRef.current;
      if (!pd) return;
      pendingDragRef.current = null;
      setDragState(null);

      if (commit && pd.started && pd.overName && pd.overName !== pd.sourceName) {
        const names = [...pd.orderedNames];
        const fromIdx = names.indexOf(pd.sourceName);
        if (fromIdx >= 0) {
          names.splice(fromIdx, 1);
          let toIdx = names.indexOf(pd.overName);
          if (toIdx >= 0) {
            if (pd.position === 'after') toIdx += 1;
            names.splice(toIdx, 0, pd.sourceName);
            onReorderDirRef.current(pd.dirPath, names);
          }
        }
      }

      if (pd.started) {
        window.setTimeout(() => {
          justDraggedRef.current = false;
        }, 50);
      }
    };

    const onPointerUp = () => finishDrag(true);
    const onPointerCancel = () => finishDrag(false);

    window.addEventListener('pointermove', onPointerMove);
    window.addEventListener('pointerup', onPointerUp);
    window.addEventListener('pointercancel', onPointerCancel);
    return () => {
      window.removeEventListener('pointermove', onPointerMove);
      window.removeEventListener('pointerup', onPointerUp);
      window.removeEventListener('pointercancel', onPointerCancel);
    };
  }, []);

  const handleStartPointerDrag = (
    e: React.PointerEvent,
    dirPath: string,
    sourceName: string,
    sortedItems: DirEntryItem[],
  ) => {
    if (e.button !== 0 || renamingPath) return;
    pendingDragRef.current = {
      dirPath,
      sourceName,
      orderedNames: sortedItems.map((i) => i.name),
      startX: e.clientX,
      startY: e.clientY,
      started: false,
      overName: null,
      position: 'before',
    };
  };

  const allHistory = useMemo(
    () => Object.values(historyByPath),
    [historyByPath],
  );

  const showToast = (msg: string) => {
    setOpToast(msg);
    window.setTimeout(() => setOpToast(null), 2400);
  };

  // Close context menu on outside click or Escape
  useEffect(() => {
    if (!menu) return;
    const onDown = (e: MouseEvent) => {
      const target = e.target as HTMLElement | null;
      if (target?.closest('[data-explorer-menu]')) return;
      setMenu(null);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setMenu(null);
    };
    window.addEventListener('mousedown', onDown);
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('mousedown', onDown);
      window.removeEventListener('keydown', onKey);
    };
  }, [menu]);

  const handleOpenContextMenu = (e: React.MouseEvent, item: DirEntryItem) => {
    e.preventDefault();
    e.stopPropagation();
    const wrapRect = wrapRef.current?.getBoundingClientRect();
    // Clamp menu strictly inside left sidebar so it never overlaps the Win32 mpv HWND
    const menuW = 176;
    const menuH = 148;
    const maxX = wrapRect ? Math.max(8, wrapRect.right - menuW - 6) : e.clientX;
    const clampedX = Math.min(Math.max(8, e.clientX), maxX);
    const clampedY = Math.min(e.clientY, window.innerHeight - menuH - 12);
    setMenu({ x: clampedX, y: clampedY, item, confirmTrash: false });
  };

  const commitRename = async () => {
    if (!renamingPath) return;
    const targetPath = renamingPath;
    const nextName = renameDraft.trim();
    const oldName = targetPath.replace(/\\/g, '/').split('/').pop() ?? '';
    setRenamingPath(null);
    if (!nextName || nextName === oldName) return;
    try {
      await onRenameEntry(targetPath, nextName);
      showToast(`已重命名为「${nextName}」`);
    } catch (err) {
      showToast(String(err));
    }
  };

  return (
    <div ref={wrapRef} className={styles.explorerWrap}>
      {/* Compact 5-mode Sort Strip */}
      <div className={styles.sortStrip}>
        <div className={styles.sortPills}>
          {SORT_LABELS.map((s) => (
            <button
              key={s.id}
              type="button"
              className={`${styles.sortPill} ${
                sortMode === s.id ? styles.sortPillActive : ''
              }`}
              onClick={() => onChangeSort(s.id)}
              title={`按${s.label}排序`}
            >
              {s.label}
            </button>
          ))}
        </div>
        {sortMode !== 'manual' && (
          <button
            type="button"
            className={styles.sortDirBtn}
            onClick={() =>
              onChangeSort(sortMode, sortDir === 'asc' ? 'desc' : 'asc')
            }
            title={sortDir === 'asc' ? '当前升序，点击切降序' : '当前降序，点击切升序'}
          >
            {sortDir === 'asc' ? <ArrowUp size={11} /> : <ArrowDown size={11} />}
          </button>
        )}
      </div>

      {sortMode === 'manual' && (
        <div className={styles.manualSortHint}>
          按住同级条目上下拖动排序（不移动磁盘文件）
        </div>
      )}

      {opToast && <div className={styles.explorerToast}>{opToast}</div>}

      <div className={styles.sidebarBody}>
        <ExplorerBranch
          dirPath={rootPath}
          depth={0}
          entriesByDir={entriesByDir}
          expandedDirs={expandedDirs}
          historyByPath={historyByPath}
          allHistory={allHistory}
          sortMode={sortMode}
          sortDir={sortDir}
          manualOrderByDir={manualOrderByDir}
          activeVideoPath={activeVideoPath}
          activeSubPath={activeSubPath}
          activeVideoRef={activeVideoRef}
          renamingPath={renamingPath}
          renameDraft={renameDraft}
          onRenameDraftChange={setRenameDraft}
          onCommitRename={() => void commitRename()}
          onCancelRename={() => setRenamingPath(null)}
          dragState={dragState}
          onStartPointerDrag={handleStartPointerDrag}
          wasJustDragged={() => justDraggedRef.current}
          onToggleDir={onToggleDir}
          onOpenVideo={onOpenVideo}
          onOpenSub={onOpenSub}
          onOpenContextMenu={handleOpenContextMenu}
        />
      </div>

      {dragState && (
        <div
          className={styles.dragGhostPill}
          style={{
            left: Math.min(dragState.cursorX + 12, (wrapRef.current?.getBoundingClientRect().right ?? 260) - 40),
            top: dragState.cursorY - 14,
          }}
        >
          <GripVertical size={11} style={{ color: 'var(--accent)', flexShrink: 0 }} />
          <span className={styles.treeName}>{dragState.sourceName}</span>
        </div>
      )}

      {menu && (
        <div
          data-explorer-menu
          className={styles.contextMenu}
          style={{ left: menu.x, top: menu.y }}
        >
          <button
            type="button"
            className={styles.contextMenuItem}
            onClick={() => {
              const p = menu.item.path;
              setMenu(null);
              void onRevealInExplorer(p).catch((e) => showToast(String(e)));
            }}
          >
            <FolderOpen size={13} /> 在资源管理器中显示
          </button>
          <button
            type="button"
            className={styles.contextMenuItem}
            onClick={() => {
              const target = menu.item;
              setMenu(null);
              setRenamingPath(target.path);
              setRenameDraft(target.name);
            }}
          >
            <Edit3 size={13} /> 重命名
          </button>
          <button
            type="button"
            className={styles.contextMenuItem}
            onClick={() => {
              const p = menu.item.path;
              setMenu(null);
              void navigator.clipboard
                ?.writeText(p)
                .then(() => showToast('已复制完整路径'));
            }}
          >
            <Copy size={13} /> 复制路径
          </button>
          <div className={styles.contextMenuSep} />
          {menu.confirmTrash ? (
            <button
              type="button"
              className={`${styles.contextMenuItem} ${styles.contextMenuDanger}`}
              onClick={() => {
                const target = menu.item;
                setMenu(null);
                void onTrashEntry(target.path)
                  .then(() => showToast(`已移至回收站：${target.name}`))
                  .catch((e) => showToast(String(e)));
              }}
            >
              <Trash2 size={13} /> 确认移至回收站？
            </button>
          ) : (
            <button
              type="button"
              className={`${styles.contextMenuItem} ${styles.contextMenuDanger}`}
              onClick={() =>
                setMenu((prev) => (prev ? { ...prev, confirmTrash: true } : null))
              }
            >
              <Trash2 size={13} /> 移至回收站
            </button>
          )}
        </div>
      )}
    </div>
  );
});
