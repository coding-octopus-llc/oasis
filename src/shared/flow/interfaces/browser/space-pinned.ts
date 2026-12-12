import { IPCListener } from "~/flow/types";
import { SpacePinnedItemData } from "~/types/space-pinned";

// API //
export interface FlowSpacePinnedAPI {
  /**
   * Get every space's pinned items, grouped by space ID.
   * Each list is flat; build the folder tree from parentId and position.
   */
  getData: () => Promise<Record<string, SpacePinnedItemData[]>>;

  /**
   * Listen for changes to any space's pinned items.
   */
  onChanged: IPCListener<[Record<string, SpacePinnedItemData[]>]>;

  /**
   * Listen for requests (from the context menu) to rename an item inline.
   */
  onEditRequested: IPCListener<[string]>;

  /**
   * Pin a browser tab into its space's pinned section. The live tab is kept.
   * @param parentId Folder to put it in, or null for the top level
   * @param position Order among the folder's children (fractional allowed)
   */
  pinTab: (tabId: number, parentId: string | null, position?: number) => Promise<SpacePinnedItemData | null>;

  /** Open or switch to the pinned tab's live tab */
  click: (itemId: string) => Promise<boolean>;

  /** Open the pinned tab and send it back to its saved URL */
  resetToSaved: (itemId: string) => Promise<boolean>;

  /** Close the pinned tab's live tab; the pinned item stays */
  unload: (itemId: string) => Promise<boolean>;

  /** Turn a pinned tab back into a regular tab at a position in the tab list */
  unpinToTabList: (itemId: string, position?: number) => Promise<boolean>;

  /** Create a folder in a space's pinned section */
  createFolder: (
    spaceId: string,
    parentId: string | null,
    position?: number,
    title?: string
  ) => Promise<SpacePinnedItemData | null>;

  /** Move an item to a folder (or the top level) and position */
  move: (itemId: string, parentId: string | null, position: number) => Promise<boolean>;

  /** Rename an item. An empty name on a tab goes back to its page title. */
  rename: (itemId: string, title: string) => Promise<boolean>;

  /** Collapse or expand a folder */
  setCollapsed: (itemId: string, collapsed: boolean) => Promise<boolean>;

  /** Delete an item (a folder takes its contents along) */
  remove: (itemId: string) => Promise<boolean>;

  /** Show the context menu for an item */
  showContextMenu: (itemId: string) => void;
}
