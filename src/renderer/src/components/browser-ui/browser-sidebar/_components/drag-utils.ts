import type { PinnedTabSourceData } from "@/components/browser-ui/browser-sidebar/_components/pin-grid/pinned-tab-button";
import type { TabGroupSourceData } from "@/components/browser-ui/browser-sidebar/_components/tab-group";
import type { SpacePinnedItemSourceData } from "@/components/browser-ui/browser-sidebar/_components/space-pinned-section";

export function isPinnedTabSource(data: Record<string, unknown>): data is PinnedTabSourceData {
  return data.type === "pinned-tab" && typeof data.pinnedTabId === "string" && typeof data.profileId === "string";
}

export function isTabGroupSource(data: Record<string, unknown>): data is TabGroupSourceData {
  return data.type === "tab-group" && typeof data.primaryTabId === "number";
}

export function isSpacePinnedItemSource(data: Record<string, unknown>): data is SpacePinnedItemSourceData {
  return data.type === "space-pinned-item" && typeof data.itemId === "string" && typeof data.spaceId === "string";
}
