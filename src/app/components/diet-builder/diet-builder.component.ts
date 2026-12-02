import { CommonModule } from '@angular/common';
import {
  Component,
  ElementRef,
  EventEmitter,
  Input,
  NgZone,
  OnChanges,
  OnDestroy,
  Output,
  SimpleChanges,
  ViewChild,
} from '@angular/core';
import { FormsModule } from '@angular/forms';
import { ConfirmationService } from 'primeng/api';
import { ButtonModule } from 'primeng/button';
import { DividerModule } from 'primeng/divider';
import { InputNumberModule } from 'primeng/inputnumber';
import { InputTextModule } from 'primeng/inputtext';
import { SelectModule } from 'primeng/select';
import { Textarea } from 'primeng/textarea';
import { TooltipModule } from 'primeng/tooltip';
import { DietItem } from '../../models/diet-item.model';
import {
  ItemIndices,
  Meal,
  SubstituteIndices,
  copyName,
  optionItems,
} from '../../models/meal.model';
import { Measure } from '../../models/measure.model';
import {
  EquivalenceBasis,
  NUTRIENTS,
  Nutrient,
  nutrientDelta,
  resolveBasis,
} from '../../models/substitute.model';
import { TranslatePipe } from '../../pipes/t.pipe';
import { I18nService } from '../../services/i18n.service';

const DIET_BUILDER_IMPORTS = [
  CommonModule,
  FormsModule,
  InputTextModule,
  InputNumberModule,
  ButtonModule,
  DividerModule,
  TooltipModule,
  SelectModule,
  Textarea,
  TranslatePipe,
];

/** One chip of a substitute's equivalence row. */
export interface EquivalenceChip {
  nutrient: Nutrient;
  /** This nutrient is the one the quantity was computed from. */
  matched: boolean;
  /** Substitute minus primary, rounded for display. */
  delta: number;
}

const NUTRIENT_LABEL: Record<Nutrient, string> = {
  kcal: 'builder.kcalShort',
  protein: 'board.protShort',
  carbs: 'board.carbShort',
  fat: 'board.fatShort',
};

/** Below this width meals sit side by side in a snap track, one per screen. */
const SWIPE_MEDIA = '(max-width: 767px)';

@Component({
  selector: 'app-diet-builder',
  standalone: true,
  imports: [...DIET_BUILDER_IMPORTS],
  templateUrl: './diet-builder.component.html',
  styleUrls: ['./diet-builder.component.scss', './diet-builder-substitutes.scss'],
})
export class DietBuilderComponent implements OnChanges, OnDestroy {
  @Input() meals: Meal[] = [];
  @Input() selectedMealName = '';
  @Input() selectedOptionIndex = 0;
  /** Item whose "ou" substitutes the search is currently adding. */
  @Input() substituteTarget: ItemIndices | null = null;

  @Output() substituteTargeted = new EventEmitter<ItemIndices | null>();
  /** Measure or basis of a substitute changed; the parent recomputes it. */
  @Output() substituteChanged = new EventEmitter<
    SubstituteIndices & { basis?: EquivalenceBasis }
  >();
  @Output() substituteRemoved = new EventEmitter<SubstituteIndices>();

  @Output() itemRemoved = new EventEmitter<ItemIndices>();
  @Output() itemChanged = new EventEmitter<ItemIndices>();
  @Output() optionTargeted = new EventEmitter<{
    mealName: string;
    optionIndex: number;
  }>();
  @Output() optionAdded = new EventEmitter<number>();
  @Output() optionRemoved = new EventEmitter<{
    mealIndex: number;
    optionIndex: number;
  }>();
  @Output() mealNameChanged = new EventEmitter<{
    index: number;
    newName: string;
  }>();
  @Output() mealDeleted = new EventEmitter<number>();
  @Output() mealTargeted = new EventEmitter<string>();
  @Output() mealAdded = new EventEmitter<string>();
  /** A meal's free-text note changed (the meal object is already updated). */
  @Output() mealNotesChanged = new EventEmitter<number>();
  /** Copy of meal `index`, inserted right after it under `newName`. */
  @Output() mealDuplicated = new EventEmitter<{ index: number; newName: string }>();
  /** Meal `sourceIndex`'s contents copied over meal `targetIndex`. */
  @Output() mealCopied = new EventEmitter<{ sourceIndex: number; targetIndex: number }>();

  editingMealIndex: number | null = null;
  editedMealName = '';

  addingMeal = false;
  newMealName = '';

  @ViewChild('mealsTrack') private mealsTrack?: ElementRef<HTMLElement>;
  private scrollSettleTimer?: ReturnType<typeof setTimeout>;

  constructor(
    private confirmationService: ConfirmationService,
    private i18nService: I18nService,
    private zone: NgZone,
  ) {}

  ngOnChanges(changes: SimpleChanges): void {
    if (changes['selectedMealName'] || changes['meals']) {
      // Wait for the DOM to reflect new meals before scrolling.
      setTimeout(() => this.scrollTargetIntoView());
    }
  }

  ngOnDestroy(): void {
    clearTimeout(this.scrollSettleTimer);
  }

  private get isSwipeLayout(): boolean {
    return (
      typeof window !== 'undefined' && window.matchMedia(SWIPE_MEDIA).matches
    );
  }

  /** Phone: keep the target meal on screen when it changes elsewhere. */
  private scrollTargetIntoView(): void {
    const track = this.mealsTrack?.nativeElement;
    if (!track || !this.isSwipeLayout) return;
    const index = this.meals.findIndex((m) => m.name === this.selectedMealName);
    if (index < 0) return;
    const left = index * track.clientWidth;
    if (Math.abs(track.scrollLeft - left) < 4) return;
    const reduceMotion = window.matchMedia(
      '(prefers-reduced-motion: reduce)',
    ).matches;
    track.scrollTo({ left, behavior: reduceMotion ? 'auto' : 'smooth' });
  }

  /** Phone: the meal a swipe settles on becomes the target. */
  onTrackScroll(): void {
    clearTimeout(this.scrollSettleTimer);
    this.scrollSettleTimer = setTimeout(() => {
      const track = this.mealsTrack?.nativeElement;
      if (!track || !this.isSwipeLayout || !track.clientWidth) return;
      // A scroll we started lands on the target itself, so it emits nothing.
      const index = Math.round(track.scrollLeft / track.clientWidth);
      const meal = this.meals[index];
      if (meal && meal.name !== this.selectedMealName) {
        this.zone.run(() => this.mealTargeted.emit(meal.name));
      }
    }, 120);
  }

  onItemInputChange(mealIndex: number, optionIndex: number, itemIndex: number): void {
    this.itemChanged.emit({ mealIndex, optionIndex, itemIndex });
  }

  removeFoodFromDiet(mealIndex: number, optionIndex: number, itemIndex: number): void {
    this.itemRemoved.emit({ mealIndex, optionIndex, itemIndex });
  }

  // ── Substitutes ("ou") ────────────────────────────────────────────

  isSubstituteTarget(mealIndex: number, optionIndex: number, itemIndex: number): boolean {
    const t = this.substituteTarget;
    return (
      !!t &&
      t.mealIndex === mealIndex &&
      t.optionIndex === optionIndex &&
      t.itemIndex === itemIndex
    );
  }

  /** Toggles the search between adding items and adding this item's substitutes. */
  toggleSubstituteTarget(mealIndex: number, optionIndex: number, itemIndex: number): void {
    this.substituteTargeted.emit(
      this.isSubstituteTarget(mealIndex, optionIndex, itemIndex)
        ? null
        : { mealIndex, optionIndex, itemIndex },
    );
  }

  /**
   * Auto + one chip per nutrient. The matched one reads "="; the others show
   * how far the substitute lands from the primary.
   */
  equivalenceChips(primary: DietItem, sub: DietItem): EquivalenceChip[] {
    const matched = resolveBasis(primary.food, sub.food, sub.basis);
    const delta = nutrientDelta(primary, sub);
    return NUTRIENTS.map((nutrient) => ({
      nutrient,
      matched: nutrient === matched,
      delta:
        nutrient === 'kcal'
          ? Math.round(delta.kcal)
          : Math.round(delta[nutrient] * 10) / 10,
    }));
  }

  nutrientLabel(nutrient: Nutrient): string {
    return NUTRIENT_LABEL[nutrient];
  }

  isAutoBasis(sub: DietItem): boolean {
    return !sub.basis || sub.basis === 'auto';
  }

  /** Clicking the chip already chosen by hand goes back to automatic. */
  setBasis(at: SubstituteIndices, sub: DietItem, nutrient: Nutrient | 'auto'): void {
    const basis: EquivalenceBasis = sub.basis === nutrient ? 'auto' : nutrient;
    this.substituteChanged.emit({ ...at, basis });
  }

  formatDelta(chip: EquivalenceChip): string {
    if (chip.matched || chip.delta === 0) return '=';
    const sign = chip.delta > 0 ? '+' : '−';
    const value = Math.abs(chip.delta).toLocaleString(this.i18nService.currentLanguage, {
      maximumFractionDigits: chip.nutrient === 'kcal' ? 0 : 1,
    });
    return chip.nutrient === 'kcal' ? `${sign}${value}` : `${sign}${value} g`;
  }

  /** "112 g", "1½ colher de sopa (25 g)": a derived amount, so read-only text. */
  substituteAmount(sub: DietItem): string {
    const qty = sub.displayQuantity.toLocaleString(this.i18nService.currentLanguage, {
      maximumFractionDigits: 1,
    });
    const unit = sub.food?.unit === 'ml' ? 'mL' : 'g';
    const isBase = sub.selectedMeasure === 'grama' || sub.selectedMeasure === 'mililitro';
    return isBase ? `${qty} ${unit}` : qty;
  }

  /** Option 1 lives in meal.items; options 2+ in meal.alternatives. */
  optionsOf(meal: Meal): DietItem[][] {
    return [meal.items, ...(meal.alternatives ?? []).map((o) => o.items)];
  }

  isTargetOption(meal: Meal, optionIndex: number): boolean {
    return meal.name === this.selectedMealName && optionIndex === this.selectedOptionIndex;
  }

  targetOption(meal: Meal, optionIndex: number): void {
    this.optionTargeted.emit({ mealName: meal.name, optionIndex });
  }

  removeOption(mealIndex: number, optionIndex: number): void {
    const meal = this.meals[mealIndex];
    const remove = () => this.optionRemoved.emit({ mealIndex, optionIndex });
    if (!optionItems(meal, optionIndex).length) {
      remove();
      return;
    }
    this.confirmationService.confirm({
      message: this.i18nService.t('confirm.deleteOption.message', {
        option: this.i18nService.t('builder.option', { n: optionIndex + 1 }),
        mealName: meal.name,
      }),
      header: this.i18nService.t('confirm.deleteOption.header'),
      icon: 'pi pi-exclamation-triangle',
      acceptLabel: this.i18nService.t('confirm.yes'),
      rejectLabel: this.i18nService.t('confirm.no'),
      acceptButtonStyleClass: 'p-button-danger',
      rejectButtonStyleClass: 'p-button-text',
      accept: remove,
    });
  }

  getOptionKcal(items: DietItem[]): number {
    return items.reduce((total, item) => total + this.getItemKcal(item), 0);
  }

  /** Meal whose "Duplicate" panel is open, if any. */
  duplicatingMealIndex: number | null = null;

  toggleDuplicate(index: number): void {
    this.duplicatingMealIndex = this.duplicatingMealIndex === index ? null : index;
  }

  /** New meal right after this one; its name opens for editing so it can be renamed at once. */
  duplicateAsNew(index: number): void {
    this.duplicatingMealIndex = null;
    const meal = this.meals[index];
    if (!meal) return;
    const newName = copyName(this.meals, meal.name, this.i18nService.t('builder.copySuffix'));
    this.mealDuplicated.emit({ index, newName });
    this.startEditMeal(index + 1, newName);
  }

  /** Overwriting a meal that already has foods or notes asks first. */
  copyMealInto(sourceIndex: number, targetIndex: number): void {
    this.duplicatingMealIndex = null;
    const target = this.meals[targetIndex];
    if (!target) return;
    const copy = () => this.mealCopied.emit({ sourceIndex, targetIndex });
    const hasContent =
      target.items.length > 0 ||
      (target.alternatives ?? []).some((o) => o.items.length > 0) ||
      !!target.notes?.trim();
    if (!hasContent) {
      copy();
      return;
    }
    this.confirmationService.confirm({
      header: this.i18nService.t('confirm.copyMeal.header'),
      message: this.i18nService.t('confirm.copyMeal.message', {
        source: this.meals[sourceIndex]?.name ?? '',
        target: target.name,
      }),
      icon: 'pi pi-exclamation-triangle',
      acceptLabel: this.i18nService.t('confirm.yes'),
      rejectLabel: this.i18nService.t('confirm.no'),
      rejectButtonStyleClass: 'p-button-text',
      accept: copy,
    });
  }

  startEditMeal(index: number, currentName: string): void {
    this.editingMealIndex = index;
    this.editedMealName = currentName;
  }

  cancelEditMeal(): void {
    this.editingMealIndex = null;
    this.editedMealName = '';
  }

  saveEditMeal(index: number): void {
    const newName = this.editedMealName.trim();
    if (newName && this.editingMealIndex === index) {
      this.mealNameChanged.emit({ index, newName });
      this.cancelEditMeal();
    } else {
      this.cancelEditMeal();
    }
  }

  startAddMeal(): void {
    this.addingMeal = true;
    this.newMealName = '';
  }

  confirmAddMeal(): void {
    const name = this.newMealName.trim();
    if (name) {
      this.mealAdded.emit(name);
    }
    this.cancelAddMeal();
  }

  cancelAddMeal(): void {
    this.addingMeal = false;
    this.newMealName = '';
  }

  deleteMeal(index: number): void {
    this.confirmationService.confirm({
      message: this.i18nService.t('confirm.deleteMeal.message', {
        mealName: this.meals[index]?.name || '',
      }),
      header: this.i18nService.t('confirm.deleteMeal.header'),
      icon: 'pi pi-exclamation-triangle',
      acceptLabel: this.i18nService.t('confirm.yes'),
      rejectLabel: this.i18nService.t('confirm.no'),
      acceptButtonStyleClass: 'p-button-danger',
      rejectButtonStyleClass: 'p-button-text',
      accept: () => {
        this.mealDeleted.emit(index);
      },
    });
  }

  // Rotulo da medida com o peso equivalente, ex.: "fatia média (15 g)".
  // Calculado na exibicao para valer tambem em planos salvos/importados.
  measureLabel(item: DietItem, measure?: Measure): string {
    const m =
      measure ?? item.measures?.find((x) => x.measure_name === item.selectedMeasure);
    if (!m) return item.selectedMeasure;
    const name = m.measure_name;
    const isBase = name === 'grama' || name === 'mililitro';
    const hasAmount = /\d\s*(g|ml)\)/i.test(name);
    if (isBase || hasAmount || !m.gram_equivalent) return name;
    const unit = item.food?.unit === 'ml' ? 'mL' : 'g';
    const amount = Math.round(m.gram_equivalent * 10) / 10;
    return `${name} (${amount} ${unit})`;
  }

  getItemKcal(item: DietItem): number {
    if (typeof item?.kcal === 'number') return item.kcal;
    if (!item?.food || typeof item.quantityInGrams !== 'number') return 0;
    const quantityFactor = item.quantityInGrams / 100;
    return (item.food.energy_kcal || 0) * quantityFactor;
  }

  getMealKcal(meal: Meal): number {
    const hasApiItems =
      Array.isArray(meal?.items) &&
      meal.items.some((item) => typeof item?.kcal === 'number');
    if (typeof meal?.totalKcal === 'number' && (hasApiItems || !meal?.items)) {
      return meal.totalKcal;
    }
    if (!meal?.items?.length) return 0;
    return meal.items.reduce(
      (total, item) => total + this.getItemKcal(item),
      0,
    );
  }

  getMealMacros(meal: Meal): {
    protein: number;
    carbs: number;
    fat: number;
    fiber: number;
  } {
    let protein = 0;
    let carbs = 0;
    let fat = 0;
    let fiber = 0;
    if (meal?.items?.length) {
      for (const item of meal.items) {
        if (!item?.food || typeof item.quantityInGrams !== 'number')
          continue;
        const quantityFactor = item.quantityInGrams / 100;
        protein += (item.food.protein_g || 0) * quantityFactor;
        carbs += (item.food.carbohydrate_g || 0) * quantityFactor;
        fat += (item.food.fat_g || 0) * quantityFactor;
        fiber += (item.food.fiber_g || 0) * quantityFactor;
      }
    }
    return {
      protein: Math.round(protein * 10) / 10,
      carbs: Math.round(carbs * 10) / 10,
      fat: Math.round(fat * 10) / 10,
      fiber: Math.round(fiber * 10) / 10,
    };
  }
}
