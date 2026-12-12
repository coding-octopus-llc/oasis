import { cn, craftActiveFaviconURL } from "@/lib/utils";
import { ChevronRight, FolderIcon, FolderOpenIcon, FolderPlusIcon, Undo2, XIcon } from "lucide-react";
import { memo, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { draggable, dropTargetForElements } from "@atlaskit/pragmatic-drag-and-drop/element/adapter";
import type { Space } from "~/flow/interfaces/sessions/spaces";
import type { SpacePinnedItemData } from "~/types/space-pinned";
import type { TabData } from "~/types/tabs";
import { useSpacePinned } from "@/components/providers/space-pinned-provider";
import { useTabs } from "@/components/providers/tabs-provider";
import { DropIndicator } from "@/components/browser-ui/browser-sidebar/_components/drop-indicator";
import {
  isSpacePinnedItemSource,
  isTabGroupSource
} from "@/components/browser-ui/browser-sidebar/_components/drag-utils";

// --- Types --- //

export type SpacePinnedItemSourceData = {
  type: "space-pinned-item";
  itemId: string;
  kind: "tab" | "folder";
  spaceId: string;
  profileId: string;
};

type DropZone = "before" | "after" | "inside";

type TreeRow = {
  item: SpacePinnedItemData;
  depth: number;
};

const INDENT_PX = 14;

// --- Tree helpers --- //

function buildRows(items: SpacePinnedItemData[]): TreeRow[] {
  const childrenByParent = new Map<string | null, SpacePinnedItemData[]>();
  for (const item of items) {
    const list = childrenByParent.get(item.parentId) ?? [];
    list.push(item);
    childrenByParent.set(item.parentId, list);
  }
  for (const list of childrenByParent.values()) {
    list.sort((a, b) => a.position - b.position);
  }

  const rows: TreeRow[] = [];
  const visit = (parentId: string | null, depth: number) => {
    for (const item of childrenByParent.get(parentId) ?? []) {
      rows.push({ item, depth });
      if (item.kind === "folder" && !item.collapsed) {
        visit(item.uniqueId, depth + 1);
      }
    }
  };
  visit(null, 0);
  return rows;
}

/** True when `maybeAncestorId` is `itemId` itself or one of its folders. */
function isSelfOrAncestor(items: SpacePinnedItemData[], maybeAncestorId: string, itemId: string): boolean {
  const byId = new Map(items.map((i) => [i.uniqueId, i]));
  let current: SpacePinnedItemData | undefined = byId.get(itemId);
  while (current) {
    if (current.uniqueId === maybeAncestorId) return true;
    current = current.parentId ? byId.get(current.parentId) : undefined;
  }
  return false;
}

function countChildren(items: SpacePinnedItemData[], folderId: string): number {
  let count = 0;
  for (const item of items) if (item.parentId === folderId) count++;
  return count;
}

function hostnameOf(url: string | null): string {
  if (!url) return "";
  try {
    return new URL(url).hostname.replace(/^www\./, "");
  } catch {
    return url;
  }
}

/** Apply a drop of a tab (from the tab list) or a pinned item onto a target in the pinned section. */
function handleDrop(sourceData: Record<string, unknown>, parentId: string | null, position: number): void {
  if (isSpacePinnedItemSource(sourceData)) {
    void flow.spacePinned.move(sourceData.itemId, parentId, position);
    return;
  }
  if (isTabGroupSource(sourceData)) {
    void flow.spacePinned.pinTab(sourceData.primaryTabId, parentId, position);
  }
}

// --- Inline name editor --- //

function NameEditor({ initialValue, onDone }: { initialValue: string; onDone: (value: string | null) => void }) {
  const [value, setValue] = useState(initialValue);
  const inputRef = useRef<HTMLInputElement>(null);
  const doneRef = useRef(false);

  useEffect(() => {
    inputRef.current?.focus();
    inputRef.current?.select();
  }, []);

  const finish = (result: string | null) => {
    if (doneRef.current) return;
    doneRef.current = true;
    onDone(result);
  };

  return (
    <input
      ref={inputRef}
      value={value}
      onChange={(e) => setValue(e.target.value)}
      onMouseDown={(e) => e.stopPropagation()}
      onKeyDown={(e) => {
        if (e.key === "Enter") finish(value);
        if (e.key === "Escape") finish(null);
      }}
      onBlur={() => finish(value)}
      className={cn(
        "min-w-0 flex-1 bg-white/70 dark:bg-black/30 rounded px-1 -mx-1",
        "text-sm font-medium text-black/90 dark:text-white/90 outline-none"
      )}
    />
  );
}

// --- Row --- //

interface PinnedRowProps {
  row: TreeRow;
  items: SpacePinnedItemData[];
  space: Space;
  liveTab: TabData | null;
  isFocused: boolean;
  isEditing: boolean;
  isSpaceLight: boolean;
  onEditDone: (itemId: string, value: string | null) => void;
  onStartEdit: (itemId: string) => void;
}

const PinnedRow = memo(function PinnedRow({
  row,
  items,
  space,
  liveTab,
  isFocused,
  isEditing,
  isSpaceLight,
  onEditDone,
  onStartEdit
}: PinnedRowProps) {
  const { item, depth } = row;
  const ref = useRef<HTMLDivElement>(null);
  const [zone, setZone] = useState<DropZone | null>(null);
  const [isDragging, setIsDragging] = useState(false);
  const [faviconError, setFaviconError] = useState(false);
  const isFolder = item.kind === "folder";

  // Keep a fresh view of the items for drop checks without re-registering the drop target.
  const itemsRef = useRef(items);
  itemsRef.current = items;

  useEffect(() => {
    setFaviconError(false);
  }, [item.faviconUrl, liveTab?.faviconURL]);

  useEffect(() => {
    const el = ref.current;
    if (!el) return;

    const getZone = (clientY: number): DropZone => {
      const rect = el.getBoundingClientRect();
      const offset = clientY - rect.top;
      if (isFolder) {
        if (offset < rect.height * 0.25) return "before";
        if (offset > rect.height * 0.75) return "after";
        return "inside";
      }
      return offset < rect.height / 2 ? "before" : "after";
    };

    const cleanupDrag = draggable({
      element: el,
      canDrag: () => !isEditing,
      getInitialData: () => {
        const data: SpacePinnedItemSourceData = {
          type: "space-pinned-item",
          itemId: item.uniqueId,
          kind: item.kind,
          spaceId: item.spaceId,
          profileId: item.profileId
        };
        return data;
      },
      onDragStart: () => setIsDragging(true),
      onDrop: () => setIsDragging(false)
    });

    const cleanupDrop = dropTargetForElements({
      element: el,
      getData: ({ input }) => ({ zone: getZone(input.clientY) }),
      canDrop: ({ source }) => {
        const data = source.data;
        if (isSpacePinnedItemSource(data)) {
          if (data.spaceId !== space.id) return false;
          // A folder can't go inside itself or one of its own folders.
          return !isSelfOrAncestor(itemsRef.current, data.itemId, item.uniqueId);
        }
        if (isTabGroupSource(data)) {
          return data.spaceId === space.id;
        }
        return false;
      },
      onDragEnter: ({ self }) => setZone(self.data.zone as DropZone),
      onDrag: ({ self }) => setZone(self.data.zone as DropZone),
      onDragLeave: () => setZone(null),
      onDrop: ({ self, source }) => {
        const dropZone = self.data.zone as DropZone;
        setZone(null);
        if (dropZone === "inside") {
          handleDrop(source.data, item.uniqueId, countChildren(itemsRef.current, item.uniqueId));
          if (item.collapsed) void flow.spacePinned.setCollapsed(item.uniqueId, false);
        } else {
          handleDrop(source.data, item.parentId, item.position + (dropZone === "before" ? -0.5 : 0.5));
        }
      }
    });

    return () => {
      cleanupDrag();
      cleanupDrop();
    };
  }, [item, isFolder, isEditing, space.id]);

  const handleMouseDown = (e: React.MouseEvent) => {
    if (isEditing) return;
    if (e.button === 0) {
      if (isFolder) {
        void flow.spacePinned.setCollapsed(item.uniqueId, !item.collapsed);
      } else {
        void flow.spacePinned.click(item.uniqueId);
      }
    }
    if (e.button === 1 && !isFolder && liveTab) {
      e.preventDefault();
      void flow.spacePinned.unload(item.uniqueId);
    }
  };

  const handleContextMenu = (e: React.MouseEvent) => {
    e.preventDefault();
    flow.spacePinned.showContextMenu(item.uniqueId);
  };

  const isAway = !isFolder && !!liveTab && !!liveTab.url && liveTab.url !== item.savedUrl;
  const displayTitle = isFolder
    ? item.title || "Folder"
    : item.title || liveTab?.title || item.savedTitle || hostnameOf(item.savedUrl);

  const faviconSrc = liveTab ? craftActiveFaviconURL(liveTab.id, liveTab.faviconURL) : item.faviconUrl || undefined;
  const showFavicon = !!faviconSrc && !faviconError;

  return (
    <div ref={ref} className={cn("relative", isDragging && "opacity-40")} style={{ paddingLeft: depth * INDENT_PX }}>
      {zone === "before" && (
        <div className="absolute top-0 left-0 right-0 -translate-y-1/2 z-elevated pointer-events-none">
          <DropIndicator isSpaceLight={isSpaceLight} />
        </div>
      )}
      <div
        onMouseDown={handleMouseDown}
        onDoubleClick={() => onStartEdit(item.uniqueId)}
        onContextMenu={handleContextMenu}
        className={cn(
          "group/pinned h-9 w-full rounded-lg overflow-hidden min-w-0",
          "flex items-center gap-2 px-2",
          "transition-[background-color]",
          !isFocused && "hover:bg-black/10 dark:hover:bg-white/10",
          isFocused && "bg-white/90 dark:bg-white/15",
          zone === "inside" && "bg-black/10 dark:bg-white/15 ring-1 ring-black/20 dark:ring-white/30"
        )}
      >
        <div className="flex flex-row items-center flex-1 min-w-0 gap-1">
          {isFolder ? (
            <>
              <ChevronRight
                className={cn(
                  "size-3.5 shrink-0 text-black/50 dark:text-white/50 transition-transform",
                  !item.collapsed && "rotate-90"
                )}
              />
              {item.collapsed ? (
                <FolderIcon className="size-4 shrink-0 text-black/60 dark:text-white/60" />
              ) : (
                <FolderOpenIcon className="size-4 shrink-0 text-black/60 dark:text-white/60" />
              )}
            </>
          ) : (
            <div className="size-4 shrink-0 mr-1">
              {showFavicon ? (
                <img
                  src={faviconSrc}
                  alt=""
                  className={cn("size-full rounded-sm object-contain", liveTab?.asleep && "grayscale")}
                  style={{ userSelect: "none", WebkitUserDrag: "none" } as React.CSSProperties}
                  onError={() => setFaviconError(true)}
                />
              ) : (
                <div className="size-full bg-gray-300 dark:bg-gray-300/30 rounded-sm" />
              )}
            </div>
          )}

          {isEditing ? (
            <NameEditor initialValue={displayTitle} onDone={(value) => onEditDone(item.uniqueId, value)} />
          ) : (
            <span
              className={cn(
                "ml-1 truncate min-w-0 flex-1 text-sm font-medium",
                !isFolder && !liveTab ? "text-black/70 dark:text-white/70" : "text-black/90 dark:text-white/90"
              )}
            >
              {displayTitle}
            </span>
          )}
        </div>

        {!isFolder && !isEditing && (
          <div className="shrink-0 items-center gap-0.5 hidden group-hover/pinned:flex">
            {isAway && (
              <button
                title="Go back to pinned page"
                className="size-5.5 shrink-0 rounded-sm p-0.5 hover:bg-black/10 dark:hover:bg-white/10"
                onMouseDown={(e) => e.stopPropagation()}
                onClick={() => void flow.spacePinned.resetToSaved(item.uniqueId)}
              >
                <Undo2 className="size-4 text-black/60 dark:text-white/60" />
              </button>
            )}
            {liveTab && (
              <button
                title="Close"
                className="size-5.5 shrink-0 rounded-sm p-0.5 hover:bg-black/10 dark:hover:bg-white/10"
                onMouseDown={(e) => e.stopPropagation()}
                onClick={() => void flow.spacePinned.unload(item.uniqueId)}
              >
                <XIcon className="size-4.5 text-black/60 dark:text-white/60" />
              </button>
            )}
          </div>
        )}
      </div>
      {zone === "after" && (
        <div className="absolute bottom-0 left-0 right-0 translate-y-1/2 z-elevated pointer-events-none">
          <DropIndicator isSpaceLight={isSpaceLight} />
        </div>
      )}
    </div>
  );
});

// --- Divider (also the drop zone for "pin at the end") --- //

function PinnedDivider({
  space,
  isSpaceLight,
  topLevelCount,
  isEmpty
}: {
  space: Space;
  isSpaceLight: boolean;
  topLevelCount: number;
  isEmpty: boolean;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const [isOver, setIsOver] = useState(false);
  const { createFolder } = useSpacePinned();

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    return dropTargetForElements({
      element: el,
      canDrop: ({ source }) => {
        const data = source.data;
        if (isSpacePinnedItemSource(data)) return data.spaceId === space.id;
        if (isTabGroupSource(data)) return data.spaceId === space.id;
        return false;
      },
      onDragEnter: () => setIsOver(true),
      onDragLeave: () => setIsOver(false),
      onDrop: ({ source }) => {
        setIsOver(false);
        handleDrop(source.data, null, topLevelCount);
      }
    });
  }, [space.id, topLevelCount]);

  return (
    <div ref={ref} className="group/divider relative flex items-center gap-1 px-2 h-5">
      {isOver ? (
        <div className="flex-1">
          <DropIndicator isSpaceLight={isSpaceLight} />
        </div>
      ) : (
        <>
          {isEmpty && (
            <span className="text-[11px] text-black/40 dark:text-white/40 shrink-0 select-none">
              Drag tabs here to pin
            </span>
          )}
          <div className="flex-1 h-px bg-black/10 dark:bg-white/10" />
        </>
      )}
      <button
        title="New folder"
        className={cn(
          "size-5 shrink-0 rounded-sm p-0.5 hover:bg-black/10 dark:hover:bg-white/10",
          "opacity-0 group-hover/divider:opacity-100 transition-opacity"
        )}
        onClick={() => void createFolder(space.id, null)}
      >
        <FolderPlusIcon className="size-4 text-black/50 dark:text-white/50" />
      </button>
    </div>
  );
}

// --- Section --- //

interface SpacePinnedSectionProps {
  space: Space;
  isSpaceLight: boolean;
}

/**
 * Arc-style "Pinned" section for one space: saved tabs and folders that stay
 * in this space's sidebar across restarts, above the regular tab list.
 */
export function SpacePinnedSection({ space, isSpaceLight }: SpacePinnedSectionProps) {
  const { getItems, editingItemId, setEditingItemId } = useSpacePinned();
  const { tabsData } = useTabs();

  const items = getItems(space.id);
  const rows = useMemo(() => buildRows(items), [items]);
  const topLevelCount = useMemo(() => items.filter((i) => i.parentId === null).length, [items]);

  const tabById = useMemo(() => {
    const map = new Map<number, TabData>();
    for (const tab of tabsData?.tabs ?? []) map.set(tab.id, tab);
    return map;
  }, [tabsData?.tabs]);
  const focusedTabId = tabsData?.focusedTabIds[space.id] ?? null;

  const onEditDone = useCallback(
    (itemId: string, value: string | null) => {
      setEditingItemId(null);
      if (value !== null) void flow.spacePinned.rename(itemId, value);
    },
    [setEditingItemId]
  );

  return (
    <div className="flex flex-col gap-0.5">
      {rows.map((row) => {
        const liveTab = row.item.associatedTabId !== null ? (tabById.get(row.item.associatedTabId) ?? null) : null;
        return (
          <PinnedRow
            key={row.item.uniqueId}
            row={row}
            items={items}
            space={space}
            liveTab={liveTab}
            isFocused={liveTab !== null && liveTab.id === focusedTabId}
            isEditing={editingItemId === row.item.uniqueId}
            isSpaceLight={isSpaceLight}
            onEditDone={onEditDone}
            onStartEdit={setEditingItemId}
          />
        );
      })}
      <PinnedDivider
        space={space}
        isSpaceLight={isSpaceLight}
        topLevelCount={topLevelCount}
        isEmpty={rows.length === 0}
      />
    </div>
  );
}
