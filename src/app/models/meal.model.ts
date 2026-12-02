import { DietItem } from './diet-item.model';

/** An interchangeable alternative for a meal ("Opção 2", "Opção 3"...). */
export interface MealOption {
  items: DietItem[];
}

export interface Meal {
  name: string;
  /** Option 1. It is the one that counts in the plan totals. */
  items: DietItem[];
  /** Options 2+; absent on plans saved before options existed. */
  alternatives?: MealOption[];
  /** Free-text note from the nutritionist; printed under the meal in the PDF. */
  notes?: string;
  totalKcal?: number;
}

/** Locates an item: meal, option (0 = option 1) and position. */
export interface ItemIndices {
  mealIndex: number;
  optionIndex: number;
  itemIndex: number;
}

/** Locates a substitute ("ou") of an item. */
export interface SubstituteIndices extends ItemIndices {
  subIndex: number;
}

/** The item at `at`, if it still exists. */
export function itemAt(meals: Meal[], at: ItemIndices): DietItem | undefined {
  const meal = meals[at.mealIndex];
  return meal ? optionItems(meal, at.optionIndex)[at.itemIndex] : undefined;
}

/** Items of option `index` (0 = option 1). */
export function optionItems(meal: Meal, index: number): DietItem[] {
  return index === 0 ? meal.items : (meal.alternatives?.[index - 1]?.items ?? []);
}

/** Deep copy of a meal (foods, options, notes) under a new name. */
export function cloneMeal(meal: Meal, name: string): Meal {
  const copy: Meal = JSON.parse(JSON.stringify(meal));
  copy.name = name;
  return copy;
}

/** "Almoço (cópia)", then "Almoço (cópia 2)"... never clashes with an existing name. */
export function copyName(meals: Meal[], name: string, suffix: string): string {
  const taken = new Set(meals.map((m) => m.name.toLowerCase()));
  let candidate = `${name} (${suffix})`;
  for (let n = 2; taken.has(candidate.toLowerCase()); n++) {
    candidate = `${name} (${suffix} ${n})`;
  }
  return candidate;
}

export function optionCount(meal: Meal): number {
  return 1 + (meal.alternatives?.length ?? 0);
}
