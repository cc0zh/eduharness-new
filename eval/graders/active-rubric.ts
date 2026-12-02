import { type DimensionId, rubricItems } from "../../packages/core/src/rubric/items.js";
import { preregistration } from "../preregistration.js";

type HistoricalItem = (typeof rubricItems)[number];
export type ItemId = Exclude<HistoricalItem["itemId"], "A1" | "A2" | "S0" | "S1" | "S2" | "S3">;
type ActiveItem = Extract<HistoricalItem, { itemId: ItemId }>;
const historical = new Map<string, HistoricalItem>(rubricItems.map((item) => [item.itemId, item]));
export const activeItems = preregistration.activeItemIds.map((id) => {
  const item = historical.get(id);
  if (!item || !preregistration.activeDimensions.includes(item.dimension)) {
    throw new Error(`Invalid active rubric item: ${id}`);
  }
  return item as ActiveItem;
});
export const activeItemIds = activeItems.map(({ itemId }) => itemId);
export const activeDimensions = preregistration.activeDimensions as readonly DimensionId[];
export const itemsForDimension = (dimension: DimensionId) =>
  activeItems.filter((item) => item.dimension === dimension);
