import { spacePinnedController } from "@/controllers/space-pinned-controller";
import { tabsController } from "@/controllers/tabs-controller";
import { Tab } from "@/controllers/tabs-controller/tab";
import { spacesController } from "@/controllers/spaces-controller";
import { browserWindowsController } from "@/controllers/windows-controller/interfaces/browser";
import { BrowserWindow } from "@/controllers/windows-controller/types";
import { moveTabOrGroupToWindow } from "@/controllers/tabs-controller/tab-sync";
import { setWindowSpace } from "@/ipc/session/spaces";
import { clipboard, ipcMain, Menu, MenuItem } from "electron";
import { SpacePinnedItemData } from "~/types/space-pinned";

// --- Change notification ---

let changeTimeout: NodeJS.Timeout | null = null;

function scheduleSpacePinnedChange() {
  if (changeTimeout) clearTimeout(changeTimeout);
  changeTimeout = setTimeout(() => {
    changeTimeout = null;
    const allBySpace = spacePinnedController.getAllBySpace();
    for (const window of browserWindowsController.getWindows()) {
      window.sendMessageToCoreWebContents("space-pinned:on-changed", allBySpace);
    }
  }, 80);
}

spacePinnedController.on("changed", () => {
  scheduleSpacePinnedChange();
});

// --- Wire tab lifecycle ---

function destroyTabs(tabIds: number[], keepTabId?: number | null) {
  for (const tabId of tabIds) {
    if (tabId === keepTabId) continue;
    const tab = tabsController.getTabById(tabId);
    if (tab && !tab.isDestroyed) {
      tab.destroy();
    }
  }
}

function watchTab(tab: Tab) {
  // Keep a missing favicon filled in while the live tab sits on its saved page.
  tab.on("updated", (keys) => {
    if (!keys.includes("faviconURL") && !keys.includes("url")) return;
    const itemId = spacePinnedController.getItemIdByTabId(tab.id);
    if (!itemId) return;
    const item = spacePinnedController.getById(itemId);
    if (!item || !tab.faviconURL) return;
    if (!item.faviconUrl || tab.url === item.savedUrl) {
      spacePinnedController.updateFavicon(itemId, tab.faviconURL);
    }
  });

  // A pinned tab's live tab belongs to its item's space. If something moves it
  // to another space, it stops being the pinned tab and becomes a regular tab there.
  tab.on("space-changed", () => {
    const itemId = spacePinnedController.getItemIdByTabId(tab.id);
    if (!itemId) return;
    const item = spacePinnedController.getById(itemId);
    if (item && item.spaceId !== tab.spaceId) {
      spacePinnedController.dissociateTab(itemId);
      tabsController.makeTabPersistent(tab.id);
    }
  });
}

tabsController.on("tab-created", (tab) => {
  watchTab(tab);
});

tabsController.on("tab-removed", (tab) => {
  spacePinnedController.onBrowserTabDestroyed(tab.id);
});

spacesController.on("space-deleted", (_profileId, spaceId) => {
  destroyTabs(spacePinnedController.removeAllInSpace(spaceId));
});

// --- Shared helpers ---

function getWindow(event: Electron.IpcMainInvokeEvent | Electron.IpcMainEvent): BrowserWindow | null {
  return browserWindowsController.getWindowFromWebContents(event.sender) ?? null;
}

/**
 * Pin an existing browser tab into its space's pinned section.
 * The live tab becomes the pinned item's tab, so nothing reloads.
 */
function pinTab(tab: Tab, parentId: string | null, position?: number): SpacePinnedItemData | null {
  if (tab.loadedProfile.profileData.ephemeral) return null;
  if (!tab.url) return null;

  // A tab that is already the live tab of a pinned item only gets moved.
  const existingItemId = spacePinnedController.getItemIdByTabId(tab.id);
  if (existingItemId) {
    if (position !== undefined) spacePinnedController.move(existingItemId, parentId, position);
    return spacePinnedController.getById(existingItemId);
  }

  const item = spacePinnedController.createTab(
    tab.profileId,
    tab.spaceId,
    tab.url,
    tab.title || null,
    tab.faviconURL ?? null,
    parentId,
    position
  );

  // Keep the tab alive as the pinned item's live tab, out of the regular list.
  tabsController.makeTabEphemeral(tab.id);
  spacePinnedController.associateTab(item.uniqueId, tab.id);
  tabsController.normalizePositions(tab.getWindow().id, tab.spaceId);

  return spacePinnedController.getById(item.uniqueId);
}

/**
 * Open (or switch to) the live tab of a pinned item.
 * @param resetToSaved Also send the live tab back to the saved URL.
 */
async function openItem(window: BrowserWindow, itemId: string, resetToSaved: boolean): Promise<boolean> {
  const item = spacePinnedController.getById(itemId);
  if (!item || item.kind !== "tab" || !item.savedUrl) return false;

  if (window.currentSpaceId !== item.spaceId) {
    setWindowSpace(window, item.spaceId);
  }

  if (item.associatedTabId !== null) {
    const tab = tabsController.getTabById(item.associatedTabId);
    if (tab && !tab.isDestroyed) {
      if (tab.getWindow().id !== window.id) {
        await moveTabOrGroupToWindow(tab, window);
      }
      if (resetToSaved && tab.url !== item.savedUrl) {
        tab.loadURL(item.savedUrl);
      }
      tabsController.activateTab(tab);
      return true;
    }
    spacePinnedController.dissociateTab(itemId);
  }

  const newTab = await tabsController.createTab(window.id, item.profileId, item.spaceId, undefined, {
    url: item.savedUrl,
    ephemeral: true
  });
  spacePinnedController.associateTab(itemId, newTab.id);
  tabsController.activateTab(newTab);
  return true;
}

/**
 * Turn a pinned tab back into a regular tab at a position in the tab list.
 * The live tab (if any) is kept, so the page does not reload.
 */
async function unpinToTabList(window: BrowserWindow, itemId: string, position?: number): Promise<boolean> {
  const item = spacePinnedController.getById(itemId);
  if (!item || item.kind !== "tab") return false;

  const tabId = spacePinnedController.dissociateTab(itemId);
  const tab = tabId !== null ? tabsController.getTabById(tabId) : undefined;

  let keepTabId: number | null = null;
  if (tab && !tab.isDestroyed) {
    if (position !== undefined) {
      tab.updateStateProperty("position", position);
    }
    tabsController.makeTabPersistent(tab.id);
    tabsController.normalizePositions(tab.getWindow().id, tab.spaceId);
    keepTabId = tab.id;
  } else if (item.savedUrl) {
    const newTab = await tabsController.createTab(window.id, item.profileId, item.spaceId, undefined, {
      url: item.savedUrl,
      position
    });
    tabsController.activateTab(newTab);
    tabsController.normalizePositions(window.id, item.spaceId);
  }

  destroyTabs(spacePinnedController.remove(itemId), keepTabId);
  return true;
}

/**
 * Close a pinned tab's live tab. The pinned item stays in the sidebar, unloaded.
 */
function unloadItem(itemId: string): boolean {
  const tabId = spacePinnedController.dissociateTab(itemId);
  if (tabId !== null) destroyTabs([tabId]);
  return true;
}

function requestEdit(window: BrowserWindow, itemId: string) {
  window.sendMessageToCoreWebContents("space-pinned:on-edit-requested", itemId);
}

// --- IPC Handlers ---

ipcMain.handle("space-pinned:get-data", async () => {
  return spacePinnedController.getAllBySpace();
});

ipcMain.handle("space-pinned:pin-tab", async (_event, tabId: number, parentId: string | null, position?: number) => {
  const tab = tabsController.getTabById(tabId);
  if (!tab || tab.isDestroyed) return null;
  return pinTab(tab, parentId ?? null, position);
});

ipcMain.handle("space-pinned:click", async (event, itemId: string) => {
  const window = getWindow(event);
  if (!window) return false;
  return openItem(window, itemId, false);
});

ipcMain.handle("space-pinned:reset-to-saved", async (event, itemId: string) => {
  const window = getWindow(event);
  if (!window) return false;
  return openItem(window, itemId, true);
});

ipcMain.handle("space-pinned:unload", async (_event, itemId: string) => {
  return unloadItem(itemId);
});

ipcMain.handle("space-pinned:unpin-to-tab-list", async (event, itemId: string, position?: number) => {
  const window = getWindow(event);
  if (!window) return false;
  return unpinToTabList(window, itemId, position);
});

ipcMain.handle(
  "space-pinned:create-folder",
  async (_event, spaceId: string, parentId: string | null, position?: number, title?: string) => {
    const space = await spacesController.get(spaceId);
    if (!space) return null;
    const folder = spacePinnedController.createFolder(
      space.profileId,
      spaceId,
      title?.trim() || "New Folder",
      parentId ?? null,
      position
    );
    return spacePinnedController.getById(folder.uniqueId);
  }
);

ipcMain.handle("space-pinned:move", async (_event, itemId: string, parentId: string | null, position: number) => {
  return spacePinnedController.move(itemId, parentId ?? null, position);
});

ipcMain.handle("space-pinned:rename", async (_event, itemId: string, title: string) => {
  spacePinnedController.rename(itemId, title);
  return true;
});

ipcMain.handle("space-pinned:set-collapsed", async (_event, itemId: string, collapsed: boolean) => {
  spacePinnedController.setCollapsed(itemId, collapsed);
  return true;
});

ipcMain.handle("space-pinned:remove", async (_event, itemId: string) => {
  destroyTabs(spacePinnedController.remove(itemId));
  return true;
});

ipcMain.on("space-pinned:show-context-menu", (event, itemId: string) => {
  const window = getWindow(event);
  if (!window) return;

  const item = spacePinnedController.getById(itemId);
  if (!item) return;

  const contextMenu = new Menu();

  if (item.kind === "folder") {
    contextMenu.append(new MenuItem({ label: "Rename Folder", click: () => requestEdit(window, itemId) }));
    contextMenu.append(
      new MenuItem({
        label: "New Folder Inside",
        click: () => {
          const folder = spacePinnedController.createFolder(item.profileId, item.spaceId, "New Folder", itemId);
          if (item.collapsed) spacePinnedController.setCollapsed(itemId, false);
          requestEdit(window, folder.uniqueId);
        }
      })
    );
    contextMenu.append(
      new MenuItem({
        label: item.collapsed ? "Expand" : "Collapse",
        click: () => spacePinnedController.setCollapsed(itemId, !item.collapsed)
      })
    );
    contextMenu.append(new MenuItem({ type: "separator" }));
    const count = spacePinnedController.getDescendantIds(itemId).length;
    contextMenu.append(
      new MenuItem({
        label: count > 0 ? `Delete Folder and ${count} Item${count === 1 ? "" : "s"}` : "Delete Folder",
        click: () => destroyTabs(spacePinnedController.remove(itemId))
      })
    );
  } else {
    const liveTab = item.associatedTabId !== null ? tabsController.getTabById(item.associatedTabId) : undefined;
    const isAway = !!liveTab && !liveTab.isDestroyed && !!liveTab.url && liveTab.url !== item.savedUrl;

    contextMenu.append(
      new MenuItem({
        label: "Go Back to Pinned Page",
        enabled: isAway,
        click: () => void openItem(window, itemId, true)
      })
    );
    contextMenu.append(
      new MenuItem({
        label: "Pin Current Page Instead",
        enabled: isAway,
        click: () => {
          if (liveTab && !liveTab.isDestroyed && liveTab.url) {
            spacePinnedController.setSavedPage(itemId, liveTab.url, liveTab.title || null, liveTab.faviconURL);
          }
        }
      })
    );
    contextMenu.append(new MenuItem({ type: "separator" }));
    contextMenu.append(new MenuItem({ label: "Rename", click: () => requestEdit(window, itemId) }));
    contextMenu.append(
      new MenuItem({
        label: "Copy URL",
        enabled: !!item.savedUrl,
        click: () => {
          if (item.savedUrl) clipboard.writeText(item.savedUrl);
        }
      })
    );
    contextMenu.append(
      new MenuItem({
        label: "Move to New Folder",
        click: () => {
          const folder = spacePinnedController.createFolder(
            item.profileId,
            item.spaceId,
            "New Folder",
            item.parentId,
            item.position - 0.5
          );
          spacePinnedController.move(itemId, folder.uniqueId, 0);
          requestEdit(window, folder.uniqueId);
        }
      })
    );
    contextMenu.append(new MenuItem({ type: "separator" }));
    contextMenu.append(
      new MenuItem({
        label: "Close",
        enabled: item.associatedTabId !== null,
        click: () => unloadItem(itemId)
      })
    );
    contextMenu.append(
      new MenuItem({
        label: "Unpin",
        click: () => void unpinToTabList(window, itemId)
      })
    );
    contextMenu.append(
      new MenuItem({
        label: "Delete",
        click: () => destroyTabs(spacePinnedController.remove(itemId))
      })
    );
  }

  contextMenu.popup({ window: window.browserWindow });
});

/**
 * Pin a regular tab into its space's pinned section (used by the tab context menu).
 */
export function pinTabToSpace(tab: Tab): void {
  pinTab(tab, null);
}

/**
 * Whether a browser tab is the live tab of a space pinned item.
 */
export function isSpacePinnedTab(tabId: number): boolean {
  return spacePinnedController.getItemIdByTabId(tabId) !== null;
}
