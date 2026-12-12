import { createContext, useCallback, useContext, useEffect, useMemo, useState } from "react";
import type { SpacePinnedItemData } from "~/types/space-pinned";

interface SpacePinnedContextValue {
  /** All space pinned items, grouped by space ID (flat lists) */
  itemsBySpace: Record<string, SpacePinnedItemData[]>;
  /** Get a space's pinned items (flat list) */
  getItems: (spaceId: string) => SpacePinnedItemData[];
  /** The item whose name is being edited inline, if any */
  editingItemId: string | null;
  setEditingItemId: (itemId: string | null) => void;
  /** Create a folder and start renaming it */
  createFolder: (spaceId: string, parentId: string | null, position?: number) => Promise<void>;
  /** Turn a pinned tab back into a regular tab */
  unpinToTabList: (itemId: string, position?: number) => Promise<boolean>;
}

const SpacePinnedContext = createContext<SpacePinnedContextValue | null>(null);

const EMPTY_ITEMS: SpacePinnedItemData[] = [];

export const useSpacePinned = () => {
  const context = useContext(SpacePinnedContext);
  if (!context) {
    throw new Error("useSpacePinned must be used within a SpacePinnedProvider");
  }
  return context;
};

export const SpacePinnedProvider = ({ children }: { children: React.ReactNode }) => {
  const [itemsBySpace, setItemsBySpace] = useState<Record<string, SpacePinnedItemData[]>>({});
  const [editingItemId, setEditingItemId] = useState<string | null>(null);

  // Subscribe first, then fetch (same race handling as the pin grid provider).
  useEffect(() => {
    let settled = false;
    const unsubChanged = flow.spacePinned.onChanged((data) => {
      settled = true;
      setItemsBySpace(data);
    });
    const unsubEdit = flow.spacePinned.onEditRequested((itemId) => {
      setEditingItemId(itemId);
    });
    flow.spacePinned.getData().then((data) => {
      if (!settled) setItemsBySpace(data);
    });
    return () => {
      unsubChanged();
      unsubEdit();
    };
  }, []);

  const getItems = useCallback((spaceId: string) => itemsBySpace[spaceId] ?? EMPTY_ITEMS, [itemsBySpace]);

  const createFolder = useCallback(async (spaceId: string, parentId: string | null, position?: number) => {
    const folder = await flow.spacePinned.createFolder(spaceId, parentId, position);
    if (folder) setEditingItemId(folder.uniqueId);
  }, []);

  const unpinToTabList = useCallback(async (itemId: string, position?: number) => {
    return flow.spacePinned.unpinToTabList(itemId, position);
  }, []);

  const value = useMemo(
    () => ({ itemsBySpace, getItems, editingItemId, setEditingItemId, createFolder, unpinToTabList }),
    [itemsBySpace, getItems, editingItemId, createFolder, unpinToTabList]
  );

  return <SpacePinnedContext.Provider value={value}>{children}</SpacePinnedContext.Provider>;
};
