import { DietItem } from './diet-item.model';
import { Food } from './food.model';
import {
  dominantMacro,
  equivalentGrams,
  nutrientDelta,
  resolveBasis,
  syncSubstitute,
  syncSubstitutes,
} from './substitute.model';

function food(name: string, kcal: number, protein: number, carbs: number, fat: number): Food {
  return {
    id: name,
    name,
    source: 'TACO',
    energy_kcal: kcal,
    protein_g: protein,
    carbohydrate_g: carbs,
    fat_g: fat,
    fiber_g: 0,
    household_measures: [],
  };
}

// Per 100 g, TACO-like values.
const ARROZ = food('Arroz cozido', 128, 2.5, 28.1, 0.2);
const MACARRAO = food('Macarrão cozido', 157, 5.8, 30.7, 0.9);
const FRANGO = food('Frango grelhado', 159, 32, 0, 2.5);
const PATINHO = food('Patinho grelhado', 219, 35.9, 0, 7.3);

function item(f: Food, grams: number, extra: Partial<DietItem> = {}): DietItem {
  return {
    food: f,
    displayQuantity: grams,
    selectedMeasure: 'grama',
    quantityInGrams: grams,
    measures: [{ measure_name: 'grama', display_name: 'Gram', gram_equivalent: 1 }],
    ...extra,
  };
}

describe('substitute.model', () => {
  it('finds the macro that gives a food most of its calories', () => {
    expect(dominantMacro(ARROZ)).toBe('carbs');
    expect(dominantMacro(FRANGO)).toBe('protein');
    expect(dominantMacro(food('Água', 0, 0, 0, 0))).toBe('kcal');
  });

  it('auto matches the shared group, and kcal across groups', () => {
    expect(resolveBasis(ARROZ, MACARRAO)).toBe('carbs');
    expect(resolveBasis(FRANGO, PATINHO)).toBe('protein');
    expect(resolveBasis(ARROZ, FRANGO)).toBe('kcal');
  });

  it('falls back to kcal when the substitute lacks the chosen nutrient', () => {
    expect(resolveBasis(ARROZ, FRANGO, 'carbs')).toBe('kcal');
  });

  it('gives the substitute the same carbs as the rice', () => {
    const grams = equivalentGrams(item(ARROZ, 150), MACARRAO);
    expect(grams * 0.307).toBeCloseTo(150 * 0.281, 6);
  });

  it('honours an explicit basis', () => {
    const grams = equivalentGrams(item(ARROZ, 150), MACARRAO, 'kcal');
    expect(grams * 1.57).toBeCloseTo(150 * 1.28, 6);
  });

  it('rounds to the gram in grams, to half measures otherwise', () => {
    const primary = item(ARROZ, 150);
    const inGrams = item(MACARRAO, 0);
    syncSubstitute(primary, inGrams);
    expect(inGrams.quantityInGrams).toBe(137); // 150 × 28.1 / 30.7 = 137.3

    const inSpoons = item(MACARRAO, 0, {
      selectedMeasure: 'colher de sopa',
      measures: [{ measure_name: 'colher de sopa', display_name: 'Spoon', gram_equivalent: 25 }],
    });
    syncSubstitute(primary, inSpoons);
    expect(inSpoons.displayQuantity).toBe(5.5); // 137.3 / 25 = 5.49
    expect(inSpoons.quantityInGrams).toBe(137.5);
  });

  it('recomputes every substitute when the primary changes', () => {
    const primary = item(FRANGO, 100, { substitutes: [item(PATINHO, 0)] });
    syncSubstitutes(primary);
    expect(primary.substitutes![0].quantityInGrams).toBe(89); // 100 × 32 / 35.9

    primary.quantityInGrams = 200;
    syncSubstitutes(primary);
    expect(primary.substitutes![0].quantityInGrams).toBe(178);
  });

  it('reports how far the other nutrients land', () => {
    const primary = item(ARROZ, 100);
    const sub = item(MACARRAO, 100);
    const delta = nutrientDelta(primary, sub);
    expect(delta.kcal).toBeCloseTo(29, 6);
    expect(delta.protein).toBeCloseTo(3.3, 6);
  });
});
