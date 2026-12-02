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

// These slots still exist in the historical rubric; the judge supplies them
// only at the source item so a dependent cannot cite a different episode.
const inheritedEvidence: Partial<Record<ItemId, Readonly<Record<string, ItemId>>>> = {
  M1: { misconception: "M0" },
  M2: { misconception: "M0" },
  M3: { misconception: "M0" },
  R1: { oldFrame: "R0", blocked: "R0" },
  R2: { newFrame: "R1" },
};

export const sharedEvidenceFor = (id: ItemId) => inheritedEvidence[id] ?? {};

export const judgeEvidenceFor = (item: ActiveItem) =>
  Object.entries(item.evidence).filter(
    ([slot]) => !Object.hasOwn(sharedEvidenceFor(item.itemId), slot),
  );
