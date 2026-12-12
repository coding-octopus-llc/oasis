/**
 * Space pinned items are Arc-style "Pinned" sidebar entries.
 *
 * Unlike the pin grid (which is shared across every space of a profile),
 * each space has its own tree of pinned tabs and folders. They sit above the
 * regular tab list, persist across sessions, and are never auto-archived.
 */
export type SpacePinnedItemKind = "tab" | "folder";

/**
 * Space pinned item data that is persisted to disk.
 */
export type PersistedSpacePinnedItemData = {
  uniqueId: string;
  profileId: string;
  spaceId: string;
  /** Folder that contains this item, or null when it sits at the top level */
  parentId: string | null;
  kind: SpacePinnedItemKind;
  /**
   * Folder name, or a custom name the user gave a pinned tab.
   * Null on a tab means "use savedTitle".
   */
  title: string | null;
  /** The URL the pinned tab returns to. Null for folders. */
  savedUrl: string | null;
  /** The page title captured when the tab was pinned. Null for folders. */
  savedTitle: string | null;
  faviconUrl: string | null;
  /** Folders only: whether the folder is collapsed in the sidebar */
  collapsed: boolean;
  /** Order among siblings (same parentId) */
  position: number;
};

/**
 * Space pinned item data sent to the renderer process.
 */
export type SpacePinnedItemData = PersistedSpacePinnedItemData & {
  /** Runtime-only: the live browser tab opened for this pinned tab, if any */
  associatedTabId: number | null;
};
