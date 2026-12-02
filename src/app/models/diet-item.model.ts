import { Food } from './food.model';
import { Measure } from './measure.model';
import type { EquivalenceBasis } from './substitute.model';

export interface DietItem {
  food: Food;
  displayQuantity: number;
  selectedMeasure: string;
  quantityInGrams: number;
  measures: Measure[];
  kcal?: number;
  /**
   * "Ou" foods that may replace this one. Their quantity is derived from
   * this item (see substitute.model.ts) and they never enter the totals.
   */
  substitutes?: DietItem[];
  /** On a substitute: the nutrient it is made equivalent in. */
  basis?: EquivalenceBasis;
}
