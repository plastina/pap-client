import { DietItem } from './diet-item.model';
import { Food } from './food.model';

/** What a substitute is made equivalent in. 'auto' picks it from the foods. */
export type EquivalenceBasis = 'auto' | Nutrient;
export type Nutrient = 'kcal' | 'protein' | 'carbs' | 'fat';

export const NUTRIENTS: Nutrient[] = ['kcal', 'protein', 'carbs', 'fat'];

const FIELD: Record<Nutrient, 'energy_kcal' | 'protein_g' | 'carbohydrate_g' | 'fat_g'> = {
  kcal: 'energy_kcal',
  protein: 'protein_g',
  carbs: 'carbohydrate_g',
  fat: 'fat_g',
};

const BASE_MEASURES = ['grama', 'mililitro'];

export type NutrientAmounts = Record<Nutrient, number>;

function per100(food: Food | undefined, nutrient: Nutrient): number {
  return Number(food?.[FIELD[nutrient]]) || 0;
}

export function nutrientsOf(item: DietItem): NutrientAmounts {
  const factor = (item.quantityInGrams || 0) / 100;
  return {
    kcal: per100(item.food, 'kcal') * factor,
    protein: per100(item.food, 'protein') * factor,
    carbs: per100(item.food, 'carbs') * factor,
    fat: per100(item.food, 'fat') * factor,
  };
}

/** Macro that gives the food most of its calories: arroz → carbs, frango → protein. */
export function dominantMacro(food: Food): Nutrient {
  const energy: [Nutrient, number][] = [
    ['protein', per100(food, 'protein') * 4],
    ['carbs', per100(food, 'carbs') * 4],
    ['fat', per100(food, 'fat') * 9],
  ];
  const [nutrient, kcal] = energy.reduce((a, b) => (b[1] > a[1] ? b : a));
  return kcal > 0 ? nutrient : 'kcal';
}

/**
 * The nutrient actually matched. Auto: the shared dominant macro when both
 * foods belong to the same group (arroz ↔ macarrão: carbs), kcal otherwise
 * (arroz ↔ frango). A basis the substitute lacks falls back to kcal.
 */
export function resolveBasis(primary: Food, substitute: Food, basis: EquivalenceBasis = 'auto'): Nutrient {
  let nutrient: Nutrient;
  if (basis === 'auto') {
    const group = dominantMacro(primary);
    nutrient = group === dominantMacro(substitute) ? group : 'kcal';
  } else {
    nutrient = basis;
  }
  return per100(substitute, nutrient) > 0 ? nutrient : 'kcal';
}

/** Grams of `substitute` with as much of the basis nutrient as `primary` has. */
export function equivalentGrams(primary: DietItem, substitute: Food, basis: EquivalenceBasis = 'auto'): number {
  const nutrient = resolveBasis(primary.food, substitute, basis);
  const target = per100(primary.food, nutrient) * (primary.quantityInGrams || 0);
  const density = per100(substitute, nutrient);
  return density > 0 ? target / density : primary.quantityInGrams || 0;
}

/**
 * Recomputes a substitute's quantity from its primary. In grams it is rounded
 * to the gram; in a household measure, to the nearest half measure (never 0).
 */
export function syncSubstitute(primary: DietItem, substitute: DietItem): void {
  const grams = equivalentGrams(primary, substitute.food, substitute.basis);
  const measure = substitute.measures?.find((m) => m.measure_name === substitute.selectedMeasure);
  if (!measure || BASE_MEASURES.includes(measure.measure_name) || !measure.gram_equivalent) {
    substitute.displayQuantity = Math.round(grams);
    substitute.quantityInGrams = substitute.displayQuantity;
    return;
  }
  const halves = Math.max(1, Math.round((grams / measure.gram_equivalent) * 2));
  substitute.displayQuantity = halves / 2;
  substitute.quantityInGrams = Math.round(substitute.displayQuantity * measure.gram_equivalent * 10) / 10;
}

export function syncSubstitutes(primary: DietItem): void {
  primary.substitutes?.forEach((sub) => syncSubstitute(primary, sub));
}

/** Every substitute of every option of every meal; run after loading a plan. */
export function syncAllSubstitutes(meals: { items: DietItem[]; alternatives?: { items: DietItem[] }[] }[]): void {
  for (const meal of meals ?? []) {
    for (const items of [meal.items ?? [], ...(meal.alternatives ?? []).map((o) => o.items ?? [])]) {
      items.forEach(syncSubstitutes);
    }
  }
}

/** Substitute minus primary, per nutrient. */
export function nutrientDelta(primary: DietItem, substitute: DietItem): NutrientAmounts {
  const a = nutrientsOf(primary);
  const b = nutrientsOf(substitute);
  return {
    kcal: b.kcal - a.kcal,
    protein: b.protein - a.protein,
    carbs: b.carbs - a.carbs,
    fat: b.fat - a.fat,
  };
}
