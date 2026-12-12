import { getDb, schema } from "@/saving/db";
import { generateID } from "@/modules/utils";
import { eq, inArray } from "drizzle-orm";
import { TypedEventEmitter } from "@/modules/typed-event-emitter";
import { PersistedSpacePinnedItemData, SpacePinnedItemData } from "~/types/space-pinned";

type SpacePinnedControllerEvents = {
  changed: [];
};

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Tx = any;

/**
 * Manages the Arc-style "Pinned" section of each space.
 *
 * Every space owns a tree of pinned items: tabs and folders. Folders may nest.
 * Items are persisted in the `space_pinned_items` table. A pinned tab can have
 * one live browser tab at a time (the item already belongs to one space). That
 * live tab is ephemeral, so it is never written to the tabs table and is never
 * auto-archived; the pinned item itself is what survives restarts.
 *
 * All database writes are immediate (pinned items change infrequently).
 */
class SpacePinnedController extends TypedEventEmitter<SpacePinnedControllerEvents> {
  /** In-memory cache of all items, keyed by uniqueId */
  private items = new Map<string, PersistedSpacePinnedItemData>();

  /** Runtime associations: itemId → browser tab ID */
  private associations = new Map<string, number>();

  /** Reverse lookup: browser tab ID → itemId */
  private reverseAssociations = new Map<number, string>();

  // --- Initialization ---

  /**
   * Load all items from the database into memory.
   * Should be called once during app startup.
   */
  loadAll(): void {
    const db = getDb();
    const rows = db.select().from(schema.spacePinnedItems).all();
    this.items.clear();
    for (const row of rows) {
      this.items.set(row.uniqueId, { ...row, kind: row.kind === "folder" ? "folder" : "tab" });
    }

    // Repair orphans: an item whose folder no longer exists moves to the top level.
    for (const item of this.items.values()) {
      if (item.parentId !== null && !this.isFolderInSpace(item.parentId, item.spaceId)) {
        item.parentId = null;
        db.update(schema.spacePinnedItems)
          .set({ parentId: null })
          .where(eq(schema.spacePinnedItems.uniqueId, item.uniqueId))
          .run();
      }
    }
  }

  // --- CRUD Operations ---

  /**
   * Create a pinned tab in a space.
   * @param position Order among siblings. Fractional values are allowed; positions are normalized after.
   */
  createTab(
    profileId: string,
    spaceId: string,
    savedUrl: string,
    savedTitle: string | null,
    faviconUrl: string | null,
    parentId: string | null = null,
    position?: number
  ): PersistedSpacePinnedItemData {
    return this.insert({
      profileId,
      spaceId,
      parentId: this.validParent(parentId, spaceId),
      kind: "tab",
      title: null,
      savedUrl,
      savedTitle,
      faviconUrl,
      collapsed: false,
      position: position ?? this.nextPosition(spaceId, this.validParent(parentId, spaceId))
    });
  }

  /**
   * Create a folder in a space.
   */
  createFolder(
    profileId: string,
    spaceId: string,
    title: string,
    parentId: string | null = null,
    position?: number
  ): PersistedSpacePinnedItemData {
    return this.insert({
      profileId,
      spaceId,
      parentId: this.validParent(parentId, spaceId),
      kind: "folder",
      title,
      savedUrl: null,
      savedTitle: null,
      faviconUrl: null,
      collapsed: false,
      position: position ?? this.nextPosition(spaceId, this.validParent(parentId, spaceId))
    });
  }

  /**
   * Remove an item. A folder takes everything inside it along.
   * @returns The live browser tab IDs that were associated with removed tabs.
   */
  remove(uniqueId: string): number[] {
    const item = this.items.get(uniqueId);
    if (!item) return [];

    const removedIds = [uniqueId, ...this.getDescendantIds(uniqueId)];
    const associatedTabIds: number[] = [];
    for (const id of removedIds) {
      const tabId = this.associations.get(id);
      if (tabId !== undefined) {
        associatedTabIds.push(tabId);
        this.associations.delete(id);
        this.reverseAssociations.delete(tabId);
      }
    }

    const db = getDb();
    db.transaction((tx) => {
      tx.delete(schema.spacePinnedItems).where(inArray(schema.spacePinnedItems.uniqueId, removedIds)).run();
      for (const id of removedIds) this.items.delete(id);
      this.normalizePositionsInTx(tx, item.spaceId, item.parentId);
    });

    this.emit("changed");
    return associatedTabIds;
  }

  /**
   * Remove every item in a space (used when the space is deleted).
   * @returns The live browser tab IDs that were associated with removed tabs.
   */
  removeAllInSpace(spaceId: string): number[] {
    const topLevel = this.getChildren(spaceId, null);
    const tabIds: number[] = [];
    for (const item of topLevel) {
      tabIds.push(...this.remove(item.uniqueId));
    }
    return tabIds;
  }

  /**
   * Move an item to a new folder and/or position within the same space.
   * Moving a folder into itself or into one of its own subfolders is refused.
   * @param parentId Target folder, or null for the top level
   * @param position Order among the target's children (fractional allowed)
   * @returns true when the move was applied
   */
  move(uniqueId: string, parentId: string | null, position: number): boolean {
    const item = this.items.get(uniqueId);
    if (!item) return false;

    if (parentId !== null) {
      if (!this.isFolderInSpace(parentId, item.spaceId)) return false;
      if (parentId === uniqueId) return false;
      if (item.kind === "folder" && this.getDescendantIds(uniqueId).includes(parentId)) return false;
    }

    const oldParentId = item.parentId;
    item.parentId = parentId;
    item.position = position;

    const db = getDb();
    db.transaction((tx) => {
      tx.update(schema.spacePinnedItems)
        .set({ parentId, position })
        .where(eq(schema.spacePinnedItems.uniqueId, uniqueId))
        .run();
      this.normalizePositionsInTx(tx, item.spaceId, parentId);
      if (oldParentId !== parentId) {
        this.normalizePositionsInTx(tx, item.spaceId, oldParentId);
      }
    });

    this.emit("changed");
    return true;
  }

  /**
   * Rename an item. For a tab, an empty title goes back to the saved page title.
   */
  rename(uniqueId: string, title: string): void {
    const item = this.items.get(uniqueId);
    if (!item) return;

    const trimmed = title.trim();
    let nextTitle: string | null;
    if (item.kind === "folder") {
      nextTitle = trimmed || item.title || "Folder";
    } else {
      nextTitle = trimmed || null;
    }
    this.updateFields(uniqueId, { title: nextTitle });
  }

  setCollapsed(uniqueId: string, collapsed: boolean): void {
    const item = this.items.get(uniqueId);
    if (!item || item.kind !== "folder") return;
    this.updateFields(uniqueId, { collapsed });
  }

  /**
   * Replace a pinned tab's saved URL (and title) with new values.
   */
  setSavedPage(uniqueId: string, savedUrl: string, savedTitle: string | null, faviconUrl: string | null): void {
    const item = this.items.get(uniqueId);
    if (!item || item.kind !== "tab") return;
    this.updateFields(uniqueId, { savedUrl, savedTitle, faviconUrl: faviconUrl ?? item.faviconUrl });
  }

  updateFavicon(uniqueId: string, faviconUrl: string | null): void {
    const item = this.items.get(uniqueId);
    if (!item || item.kind !== "tab" || item.faviconUrl === faviconUrl) return;
    this.updateFields(uniqueId, { faviconUrl });
  }

  // --- Association Management ---

  /**
   * Associate a pinned tab with a live browser tab.
   */
  associateTab(itemId: string, tabId: number): void {
    const item = this.items.get(itemId);
    if (!item || item.kind !== "tab") return;

    const oldTabId = this.associations.get(itemId);
    if (oldTabId !== undefined && oldTabId !== tabId) {
      this.reverseAssociations.delete(oldTabId);
    }

    const oldItemId = this.reverseAssociations.get(tabId);
    if (oldItemId !== undefined && oldItemId !== itemId) {
      this.associations.delete(oldItemId);
    }

    this.associations.set(itemId, tabId);
    this.reverseAssociations.set(tabId, itemId);
    this.emit("changed");
  }

  /**
   * Dissociate a pinned tab from its live browser tab.
   * @returns The browser tab ID that was associated, if any
   */
  dissociateTab(itemId: string): number | null {
    const tabId = this.associations.get(itemId);
    if (tabId === undefined) return null;
    this.associations.delete(itemId);
    this.reverseAssociations.delete(tabId);
    this.emit("changed");
    return tabId;
  }

  /**
   * Called when a browser tab is destroyed. The pinned item stays; it is just unloaded.
   */
  onBrowserTabDestroyed(tabId: number): void {
    const itemId = this.reverseAssociations.get(tabId);
    if (itemId === undefined) return;
    this.reverseAssociations.delete(tabId);
    this.associations.delete(itemId);
    this.emit("changed");
  }

  // --- Query Methods ---

  getById(uniqueId: string): SpacePinnedItemData | null {
    const item = this.items.get(uniqueId);
    if (!item) return null;
    return { ...item, associatedTabId: this.associations.get(uniqueId) ?? null };
  }

  getAssociatedTabId(itemId: string): number | null {
    return this.associations.get(itemId) ?? null;
  }

  getItemIdByTabId(tabId: number): string | null {
    return this.reverseAssociations.get(tabId) ?? null;
  }

  /**
   * All items grouped by space ID. Each list is flat and sorted by
   * (parentId, position); the renderer builds the tree.
   */
  getAllBySpace(): Record<string, SpacePinnedItemData[]> {
    const result: Record<string, SpacePinnedItemData[]> = {};
    for (const item of this.items.values()) {
      (result[item.spaceId] ??= []).push({ ...item, associatedTabId: this.associations.get(item.uniqueId) ?? null });
    }
    for (const spaceId of Object.keys(result)) {
      result[spaceId].sort((a, b) => a.position - b.position);
    }
    return result;
  }

  /**
   * IDs of every item nested under a folder (children, grandchildren, ...).
   */
  getDescendantIds(folderId: string): string[] {
    const result: string[] = [];
    const stack = [folderId];
    while (stack.length > 0) {
      const current = stack.pop()!;
      for (const item of this.items.values()) {
        if (item.parentId === current) {
          result.push(item.uniqueId);
          if (item.kind === "folder") stack.push(item.uniqueId);
        }
      }
    }
    return result;
  }

  // --- Internal helpers ---

  private insert(fields: Omit<PersistedSpacePinnedItemData, "uniqueId">): PersistedSpacePinnedItemData {
    const data: PersistedSpacePinnedItemData = { uniqueId: generateID(), ...fields };
    const db = getDb();
    db.transaction((tx) => {
      tx.insert(schema.spacePinnedItems)
        .values({ ...data })
        .run();
      this.items.set(data.uniqueId, data);
      this.normalizePositionsInTx(tx, data.spaceId, data.parentId);
    });
    this.emit("changed");
    return data;
  }

  private updateFields(uniqueId: string, fields: Partial<Omit<PersistedSpacePinnedItemData, "uniqueId">>): void {
    const item = this.items.get(uniqueId);
    if (!item) return;
    Object.assign(item, fields);
    getDb().update(schema.spacePinnedItems).set(fields).where(eq(schema.spacePinnedItems.uniqueId, uniqueId)).run();
    this.emit("changed");
  }

  private isFolderInSpace(folderId: string, spaceId: string): boolean {
    const folder = this.items.get(folderId);
    return !!folder && folder.kind === "folder" && folder.spaceId === spaceId;
  }

  private validParent(parentId: string | null, spaceId: string): string | null {
    if (parentId === null) return null;
    return this.isFolderInSpace(parentId, spaceId) ? parentId : null;
  }

  private getChildren(spaceId: string, parentId: string | null): PersistedSpacePinnedItemData[] {
    const children: PersistedSpacePinnedItemData[] = [];
    for (const item of this.items.values()) {
      if (item.spaceId === spaceId && item.parentId === parentId) children.push(item);
    }
    children.sort((a, b) => a.position - b.position);
    return children;
  }

  private nextPosition(spaceId: string, parentId: string | null): number {
    const children = this.getChildren(spaceId, parentId);
    return children.length > 0 ? children[children.length - 1].position + 1 : 0;
  }

  /**
   * Normalize sibling positions under one parent to be contiguous 0, 1, 2, ...
   */
  private normalizePositionsInTx(tx: Tx, spaceId: string, parentId: string | null): void {
    const children = this.getChildren(spaceId, parentId);
    for (let i = 0; i < children.length; i++) {
      if (children[i].position !== i) {
        children[i].position = i;
        tx.update(schema.spacePinnedItems)
          .set({ position: i })
          .where(eq(schema.spacePinnedItems.uniqueId, children[i].uniqueId))
          .run();
      }
    }
  }
}

// Singleton instance
export const spacePinnedController = new SpacePinnedController();
