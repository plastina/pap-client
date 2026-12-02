import { CommonModule } from '@angular/common';
import {
  AfterViewInit,
  ChangeDetectorRef,
  Component,
  OnDestroy,
  OnInit,
} from '@angular/core';
import { FormsModule } from '@angular/forms';
import { ConfirmationService, MessageService } from 'primeng/api';
import { AutoCompleteModule } from 'primeng/autocomplete';
import { ButtonModule } from 'primeng/button';
import { ConfirmDialogModule } from 'primeng/confirmdialog';
import { DividerModule } from 'primeng/divider';
import { InputNumberModule } from 'primeng/inputnumber';
import { InputTextModule } from 'primeng/inputtext';
import { Textarea } from 'primeng/inputtextarea';
import { ProgressSpinnerModule } from 'primeng/progressspinner';
import { SelectModule } from 'primeng/select';
import { ToastModule } from 'primeng/toast';
import { ToolbarModule } from 'primeng/toolbar';
import { TooltipModule } from 'primeng/tooltip';
import { EMPTY, Subject, Subscription } from 'rxjs';
import {
  catchError,
  debounceTime,
  distinctUntilChanged,
  switchMap,
} from 'rxjs/operators';
import { DietBuilderComponent } from './components/diet-builder/diet-builder.component';
import { MealManagementComponent } from './components/meal-management/meal-management.component';
import { PatientSectionComponent } from './components/patient-section/patient-section.component';
import { PlanSummaryComponent } from './components/plan-summary/plan-summary.component';
import { ProfessionalSectionComponent } from './components/professional-section/professional-section.component';
import { DietItem } from './models/diet-item.model';
import { Food } from './models/food.model';
import {
  ItemIndices,
  Meal,
  SubstituteIndices,
  cloneMeal,
  itemAt,
  optionCount,
  optionItems,
} from './models/meal.model';
import {
  EquivalenceBasis,
  syncAllSubstitutes,
  syncSubstitute,
  syncSubstitutes,
} from './models/substitute.model';
import { Measure } from './models/measure.model';
import { PatientData } from './models/patient-data.model';
import {
  PlanCalculateRequest,
  PlanCalculateResponse,
} from './models/plan-calc.model';
import { PlanTotals } from './models/plan-totals.model';
import { TranslatePipe } from './pipes/t.pipe';
import { FoodApiService } from './services/food-api.service';
import { AppLanguage, I18nService } from './services/i18n.service';
import { PdfExportService } from './services/pdf-export.service';
import { ProfessionalProfileService } from './services/professional-profile.service';
import { Theme, ThemeService } from './services/theme.service';

/** Patient data as it comes back from JSON (dob is serialised as a string). */
type PersistedPatientData = Omit<PatientData, 'dob'> & {
  dob?: string | Date | null;
};


interface AutoSaveState {
  meals: Meal[];
  patientSessionData: PersistedPatientData;
  timestamp: string;
}

const IMPORTS = [
  FormsModule,
  CommonModule,
  ButtonModule,
  InputTextModule,
  Textarea,
  SelectModule,
  DividerModule,
  ToolbarModule,
  ToastModule,
  ProgressSpinnerModule,
  ConfirmDialogModule,
  InputNumberModule,
  AutoCompleteModule,
  TooltipModule,
  TranslatePipe,
  PatientSectionComponent,
  MealManagementComponent,
  DietBuilderComponent,
  PlanSummaryComponent,
  ProfessionalSectionComponent,
];

@Component({
  selector: 'app-root',
  standalone: true,
  imports: [...IMPORTS],
  templateUrl: './app.component.html',
  styleUrls: ['./app.component.scss'],
  providers: [MessageService, ConfirmationService],
})
export class AppComponent implements OnInit, AfterViewInit, OnDestroy {
  title = 'saas-nutri-frontend';
  meals: Meal[] = [];
  /** Option of the target meal that receives searched foods (0 = option 1). */
  selectedOptionIndex = 0;
  private targetMealName = '';

  /** Picking another target meal starts again at its option 1. */
  get selectedMealName(): string {
    return this.targetMealName;
  }
  set selectedMealName(name: string) {
    if (name !== this.targetMealName) this.selectedOptionIndex = 0;
    this.targetMealName = name;
    this.substituteTarget = null;
  }

  /**
   * While set, searched foods become "ou" substitutes of this item instead of
   * new items. Cleared whenever items may shift (removal, meal/option changes).
   */
  substituteTarget: ItemIndices | null = null;

  private get substitutePrimary(): DietItem | undefined {
    return this.substituteTarget ? itemAt(this.meals, this.substituteTarget) : undefined;
  }
  patientSessionData: PatientData = {
    name: null,
    dob: null,
    goals: null,
    weight: null,
    height: null,
    observations: null,
  };

  foodSearchSuggestions: Food[] = [];
  selectedFoodAutoComplete: Food | string | null = null;
  isLoadingResults = false;
  patientPanelExpanded = true;

  totalKcal = 0;
  totalProtein = 0;
  totalCarbs = 0;
  totalFat = 0;
  totalFiber = 0;

  currentTheme: Theme = 'light';
  currentLanguage: AppLanguage = 'en';
  languageOptions: { label: string; value: AppLanguage; flag: string }[] = [];

  private readonly AUTOSAVE_STORAGE_KEY = 'saasNutri_autoSaveData_v1';
  private stateChanged = new Subject<void>();
  private autoSaveSubscription?: Subscription;
  private searchSubject = new Subject<string>();
  private searchSubscription?: Subscription;
  private planCalcSubject = new Subject<void>();
  private planCalcSubscription?: Subscription;
  private planCalcItemIndexMap: number[][] = [];

  constructor(
    private foodApiService: FoodApiService,
    private messageService: MessageService,
    private pdfExportService: PdfExportService,
    private cdr: ChangeDetectorRef,
    private confirmationService: ConfirmationService,
    private themeService: ThemeService,
    private i18nService: I18nService,
    private professionalProfileService: ProfessionalProfileService,
  ) {}

  get hasItemsInAnyMeal(): boolean {
    return this.meals.some(
      (meal) =>
        meal.items.length > 0 ||
        (meal.alternatives ?? []).some((option) => option.items.length > 0),
    );
  }

  /** "Almoço" or, when the meal has options, "Almoço · Opção 2". */
  get targetLabel(): string {
    const primary = this.substitutePrimary;
    if (primary && this.substituteTarget) {
      return this.i18nService.t('builder.substituteTargetLabel', {
        food: primary.food.name,
        mealName: this.meals[this.substituteTarget.mealIndex]?.name ?? '',
      });
    }
    const meal = this.meals.find((m) => m.name === this.selectedMealName);
    if (!meal || optionCount(meal) === 1) return this.selectedMealName;
    const option = this.i18nService.t('builder.option', {
      n: this.selectedOptionIndex + 1,
    });
    return `${meal.name} · ${option}`;
  }

  selectTarget(target: { mealName: string; optionIndex: number }): void {
    this.selectedMealName = target.mealName;
    this.selectedOptionIndex = target.optionIndex;
    this.substituteTarget = null;
  }

  /** "+ ou" on an item: the next searched foods become its substitutes. */
  targetSubstitute(at: ItemIndices | null): void {
    if (at) {
      const meal = this.meals[at.mealIndex];
      if (!meal) return;
      this.selectTarget({ mealName: meal.name, optionIndex: at.optionIndex });
    }
    this.substituteTarget = at;
  }

  handleSubstituteChange(at: SubstituteIndices & { basis?: EquivalenceBasis }): void {
    const primary = itemAt(this.meals, at);
    const sub = primary?.substitutes?.[at.subIndex];
    if (!primary || !sub) return;
    if (at.basis) sub.basis = at.basis;
    syncSubstitute(primary, sub);
    this.triggerStateChange();
  }

  handleSubstituteRemove(at: SubstituteIndices): void {
    const primary = itemAt(this.meals, at);
    if (!primary?.substitutes) return;
    primary.substitutes.splice(at.subIndex, 1);
    if (!primary.substitutes.length) delete primary.substitutes;
    this.triggerStateChange();
  }

  addOption(mealIndex: number): void {
    const meal = this.meals[mealIndex];
    if (!meal) return;
    meal.alternatives = [...(meal.alternatives ?? []), { items: [] }];
    this.selectTarget({ mealName: meal.name, optionIndex: optionCount(meal) - 1 });
    this.triggerStateChange();
  }

  /** Removing option 1 promotes option 2, so totals always have an option 1. */
  removeOption(target: { mealIndex: number; optionIndex: number }): void {
    const meal = this.meals[target.mealIndex];
    if (!meal?.alternatives?.length) return;
    if (target.optionIndex === 0) {
      meal.items = meal.alternatives[0].items;
      meal.totalKcal = undefined;
    }
    const removeAt = Math.max(target.optionIndex - 1, 0);
    meal.alternatives = meal.alternatives.filter((_, i) => i !== removeAt);
    if (!meal.alternatives.length) delete meal.alternatives;
    this.substituteTarget = null;
    if (meal.name === this.selectedMealName) {
      this.selectedOptionIndex = Math.min(
        this.selectedOptionIndex,
        optionCount(meal) - 1,
      );
    }
    this.calculateTotals();
    this.triggerStateChange();
    this.triggerPlanCalc();
  }

  /** Short facts for the board: weight, height, age. */
  get patientFacts(): string[] {
    const p = this.patientSessionData;
    const facts: string[] = [];
    if (p?.weight != null) facts.push(`${p.weight} kg`);
    if (p?.height != null) facts.push(`${p.height} cm`);
    const age = this.patientAge;
    if (age !== null) facts.push(`${age} ${this.i18nService.t('patient.ageSuffix')}`);
    return facts;
  }

  private get patientAge(): number | null {
    const dob = this.patientSessionData?.dob;
    if (!dob) return null;
    const date = dob instanceof Date ? dob : new Date(dob);
    if (Number.isNaN(date.getTime())) return null;
    const now = new Date();
    let years = now.getFullYear() - date.getFullYear();
    const monthDiff = now.getMonth() - date.getMonth();
    if (monthDiff < 0 || (monthDiff === 0 && now.getDate() < date.getDate())) {
      years--;
    }
    return years >= 0 && years < 150 ? years : null;
  }

  ngOnInit(): void {
    this.currentLanguage = this.i18nService.currentLanguage;
    this.updateLanguageOptions();
    this.loadStateWithConfirmation();
    this.setupAutoSave();
    this.setupSearchDebounce();
    this.setupPlanCalcDebounce();
    if (this.meals.length === 0) {
      this.initializeDefaultMeals();
    }
    if (this.meals.length > 0 && !this.selectedMealName) {
      this.selectedMealName = this.meals[0].name;
    }
    this.syncPatientPanelState();
    // Initialize theme
    this.currentTheme = this.themeService.currentThemeValue;
  }

  ngAfterViewInit(): void {
    this.cdr.detectChanges();
  }

  ngOnDestroy(): void {
    this.autoSaveSubscription?.unsubscribe();
    this.searchSubscription?.unsubscribe();
    this.planCalcSubscription?.unsubscribe();
  }

  private initializeDefaultMeals(): void {
    this.meals = [
      { name: this.i18nService.t('meal.default.breakfast'), items: [] },
      { name: this.i18nService.t('meal.default.lunch'), items: [] },
      { name: this.i18nService.t('meal.default.dinner'), items: [] },
    ];
  }

  private setupAutoSave(): void {
    this.autoSaveSubscription = this.stateChanged
      .pipe(debounceTime(1500))
      .subscribe(() => this.saveStateToLocalStorage());
  }

  private setupSearchDebounce(): void {
    this.searchSubscription = this.searchSubject
      .pipe(
        debounceTime(400),
        distinctUntilChanged(),
        switchMap((term) => {
          if (term.length < 3) {
            this.foodSearchSuggestions = [];
            return EMPTY;
          }
          this.isLoadingResults = true;
          return this.foodApiService.searchFoods(term).pipe(
            catchError((err) => {
              this.messageService.add({
                severity: 'error',
                summary: this.i18nService.t('toast.searchErrorSummary'),
                detail: err.message,
              });
              this.foodSearchSuggestions = [];
              this.isLoadingResults = false;
              return EMPTY;
            }),
          );
        }),
      )
      .subscribe((results) => {
        const suggestions = Array.isArray(results) ? results : [];
        this.foodSearchSuggestions = suggestions;
        this.isLoadingResults = false;
        if (suggestions.length === 0) {
          this.messageService.add({
            severity: 'info',
            summary: this.i18nService.t('toast.noResultsSummary'),
            detail: this.i18nService.t('toast.noResultsDetail'),
          });
        }
      });
  }

  private setupPlanCalcDebounce(): void {
    this.planCalcSubscription = this.planCalcSubject
      .pipe(
        debounceTime(300),
        switchMap(() => {
          const payload = this.buildPlanCalculatePayload();
          if (!payload) return EMPTY;
          return this.foodApiService.calculatePlanCalories(payload).pipe(
            catchError((err) => {
              console.error('Error calculating calories:', err);
              return EMPTY;
            }),
          );
        }),
      )
      .subscribe((response) => {
        this.applyPlanCalories(response);
      });
  }

  private saveStateToLocalStorage(): void {
    try {
      const stateToSave = {
        meals: this.meals,
        patientSessionData: this.patientSessionData,
        timestamp: new Date().toISOString(),
      };
      const stateString = JSON.stringify(stateToSave);
      localStorage.setItem(this.AUTOSAVE_STORAGE_KEY, stateString);
    } catch (error) {
      console.error('Error saving state:', error);
    }
  }

  private loadStateFromLocalStorage(): AutoSaveState | null {
    try {
      const savedStateString = localStorage.getItem(this.AUTOSAVE_STORAGE_KEY);
      if (savedStateString) {
        const savedState = JSON.parse(savedStateString) as Partial<AutoSaveState>;
        if (savedState && savedState.meals && savedState.patientSessionData) {
          return savedState as AutoSaveState;
        }
      }
    } catch (error) {
      console.error('Error reading state:', error);
    }
    return null;
  }

  private loadStateWithConfirmation(): void {
    const savedState = this.loadStateFromLocalStorage();
    if (savedState) {
      const savedTimestamp = new Date(savedState.timestamp);
      this.confirmationService.confirm({
        acceptButtonStyleClass: 'restore-work-accept-btn',
        rejectButtonStyleClass: 'restore-work-reject-btn',
        message: this.i18nService.t('confirm.restore.message', {
          date: savedTimestamp.toLocaleDateString(),
          time: savedTimestamp.toLocaleTimeString(),
        }),
        header: this.i18nService.t('confirm.restore.header'),
        icon: 'pi pi-exclamation-triangle',
        acceptLabel: this.i18nService.t('confirm.yes'),
        rejectLabel: this.i18nService.t('confirm.no'),
        accept: () => {
          this.meals = savedState.meals;
          syncAllSubstitutes(this.meals);
          this.patientSessionData = this.parsePatientDataOnLoad(
            savedState.patientSessionData,
          );
          this.selectedMealName =
            this.meals.length > 0 ? this.meals[0].name : '';
          this.syncPatientPanelState();
          this.calculateTotals();
          this.messageService.add({
            severity: 'info',
            summary: this.i18nService.t('toast.restoreDoneSummary'),
            detail: this.i18nService.t('toast.restoreDoneDetail'),
          });
          this.triggerStateChange();
          this.triggerPlanCalc();
        },
        reject: () => {
          this.clearAutoSavedState();
          if (this.meals.length === 0) {
            this.initializeDefaultMeals();
          }
        },
      });
    }
  }

  private parsePatientDataOnLoad(
    data: PersistedPatientData | null | undefined,
  ): PatientData {
    const fallback: PatientData = {
      name: null,
      dob: null,
      goals: null,
      weight: null,
      height: null,
      observations: null,
    };
    if (!data) return fallback;

    let dob: Date | null = null;
    if (typeof data.dob === 'string') {
      const parsed = new Date(data.dob);
      dob = Number.isNaN(parsed.getTime()) ? null : parsed;
    } else if (data.dob instanceof Date) {
      dob = data.dob;
    }
    return { ...fallback, ...data, dob };
  }

  /** Collapse the patient panel once a patient name exists; keep it open otherwise. */
  private syncPatientPanelState(): void {
    this.patientPanelExpanded = !this.patientSessionData?.name?.trim();
  }

  triggerStateChange(): void {
    this.stateChanged.next();
  }
  clearAutoSavedState(): void {
    localStorage.removeItem(this.AUTOSAVE_STORAGE_KEY);
  }

  addMeal(name: string): void {
    const mealName = name.trim();
    if (!mealName) return;
    const exists = this.meals.some(
      (m) => m.name.toLowerCase() === mealName.toLowerCase(),
    );
    if (exists) {
      this.messageService.add({
        severity: 'warn',
        summary: this.i18nService.t('toast.warning'),
        detail: this.i18nService.t('toast.mealExists', { mealName }),
      });
      return;
    }
    this.meals = [...this.meals, { name: mealName, items: [] }];
    this.selectedMealName = mealName;
    this.messageService.add({
      severity: 'success',
      summary: this.i18nService.t('toast.success'),
      detail: this.i18nService.t('toast.mealAdded', { mealName }),
    });
    this.triggerStateChange();
    this.triggerPlanCalc();
  }

  handleMealNameChange(event: { index: number; newName: string }): void {
    const currentName = this.meals[event.index]?.name;
    const updatedMeals = this.meals.map((meal, index) =>
      index === event.index ? { ...meal, name: event.newName } : meal,
    );
    this.meals = updatedMeals;
    if (this.selectedMealName === currentName) {
      const optionIndex = this.selectedOptionIndex;
      this.selectTarget({ mealName: event.newName, optionIndex });
    }
    this.triggerStateChange();
    this.triggerPlanCalc();
  }

  /** Inserts a copy of the meal right after it and makes the copy the target. */
  duplicateMeal(event: { index: number; newName: string }): void {
    const source = this.meals[event.index];
    if (!source) return;
    const copy = cloneMeal(source, event.newName);
    this.meals = [
      ...this.meals.slice(0, event.index + 1),
      copy,
      ...this.meals.slice(event.index + 1),
    ];
    this.selectTarget({ mealName: copy.name, optionIndex: 0 });
    this.messageService.add({
      severity: 'success',
      summary: this.i18nService.t('toast.success'),
      detail: this.i18nService.t('toast.mealAdded', { mealName: copy.name }),
    });
    this.calculateTotals();
    this.triggerStateChange();
    this.triggerPlanCalc();
  }

  /** Replaces the target meal's foods, options and notes with the source's; keeps its name. */
  copyMealInto(event: { sourceIndex: number; targetIndex: number }): void {
    const source = this.meals[event.sourceIndex];
    const target = this.meals[event.targetIndex];
    if (!source || !target || source === target) return;
    const copy = cloneMeal(source, target.name);
    this.meals = this.meals.map((meal, i) => (i === event.targetIndex ? copy : meal));
    this.substituteTarget = null;
    if (this.selectedMealName === target.name) {
      this.selectedOptionIndex = Math.min(this.selectedOptionIndex, optionCount(copy) - 1);
    }
    this.messageService.add({
      severity: 'success',
      summary: this.i18nService.t('toast.success'),
      detail: this.i18nService.t('toast.mealCopied', {
        source: source.name,
        target: target.name,
      }),
    });
    this.calculateTotals();
    this.triggerStateChange();
    this.triggerPlanCalc();
  }

  handleMealDelete(indexToRemove: number): void {
    const mealNameToDelete = this.meals[indexToRemove]?.name;
    this.meals = this.meals.filter((_, index) => index !== indexToRemove);
    this.substituteTarget = null;
    if (this.selectedMealName === mealNameToDelete) {
      this.selectedMealName = this.meals.length > 0 ? this.meals[0].name : '';
    }
    this.calculateTotals();
    this.triggerStateChange();
    this.triggerPlanCalc();
  }

  onPatientDataChange(): void {
    this.triggerStateChange();
  }

  searchFoodsByTerm(query: string): void {
    this.searchSubject.next(query);
  }

  addFoodToActiveMeal(food: Food): void {
    if (!food || typeof food !== 'object' || !food.id) return;

    const targetMeal = this.meals.find((m) => m.name === this.selectedMealName);
    this.selectedFoodAutoComplete = '';
    this.foodSearchSuggestions = [];

    if (!targetMeal) {
      this.messageService.add({
        severity: 'warn',
        summary: this.i18nService.t('toast.warning'),
        detail: this.i18nService.t('toast.targetMealNotFound'),
      });
      return;
    }
    if (!Array.isArray(targetMeal.items)) {
      targetMeal.items = [];
    }
    const targetItems = optionItems(targetMeal, this.selectedOptionIndex);
    const primary = this.substitutePrimary;
    const targetLabel = this.targetLabel;

    const pushItem = (measures: Measure[]): void => {
      const newItem: DietItem = {
        food,
        displayQuantity: 100,
        selectedMeasure: this.baseMeasureName(food),
        quantityInGrams: 100,
        measures,
      };
      if (primary) {
        // "Ou" food: its quantity follows the primary, totals are untouched.
        newItem.basis = 'auto';
        syncSubstitute(primary, newItem);
        primary.substitutes = [...(primary.substitutes ?? []), newItem];
        this.triggerStateChange();
        this.messageService.add({
          severity: 'success',
          summary: this.i18nService.t('toast.success'),
          detail: this.i18nService.t('toast.substituteAdded', {
            foodName: food.name,
            target: primary.food.name,
          }),
        });
        return;
      }
      targetItems.push(newItem);
      this.calculateTotals();
      this.triggerStateChange();
      this.triggerPlanCalc();
      this.messageService.add({
        severity: 'success',
        summary: this.i18nService.t('toast.success'),
        detail: this.i18nService.t('toast.foodAdded', {
          foodName: food.name,
          mealName: targetLabel,
        }),
      });
    };

    this.foodApiService.getFoodMeasures(food.id).subscribe({
      next: (measures) => pushItem(this.normalizeMeasures(measures, food)),
      error: (err) => {
        this.messageService.add({
          severity: 'warn',
          summary: this.i18nService.t('toast.measureErrorSummary'),
          detail:
            err.message || this.i18nService.t('toast.measureErrorDetail'),
        });
        pushItem([this.baseMeasure(food)]);
      },
    });
  }

  private baseMeasureName(food: Food): string {
    return food.unit === 'ml' ? 'mililitro' : 'grama';
  }

  private baseMeasure(food: Food): Measure {
    return food.unit === 'ml'
      ? { measure_name: 'mililitro', display_name: 'Mililitro', gram_equivalent: 1 }
      : { measure_name: 'grama', display_name: 'Gram', gram_equivalent: 1 };
  }

  private isBaseMeasure(name: string): boolean {
    return name === 'grama' || name === 'mililitro';
  }

  private normalizeMeasures(measures: Measure[], food: Food): Measure[] {
    const base = this.baseMeasure(food);
    const hasBase = measures.some((m) => m.measure_name === base.measure_name);
    const allMeasures = hasBase ? measures : [base, ...measures];
    return allMeasures.filter(
      (m, index, arr) =>
        arr.findIndex((x) => x.measure_name === m.measure_name) === index,
    );
  }

  updateGrams(item: DietItem): void {
    const selectedMeasureData = item.measures.find(
      (m) => m.measure_name === item.selectedMeasure,
    );
    if (this.isBaseMeasure(item.selectedMeasure) || !selectedMeasureData) {
      item.quantityInGrams = item.displayQuantity;
    } else {
      item.quantityInGrams =
        item.displayQuantity * selectedMeasureData.gram_equivalent;
    }
    item.quantityInGrams = Math.round(item.quantityInGrams * 10) / 10;
  }

  handleItemChange(indices: ItemIndices): void {
    const item = itemAt(this.meals, indices);
    if (item) {
      this.updateGrams(item);
      syncSubstitutes(item);
      this.calculateTotals();
      this.triggerStateChange();
      this.triggerPlanCalc();
    }
  }

  handleRemoveFood(indices: ItemIndices): void {
    const meal = this.meals[indices.mealIndex];
    if (meal) {
      optionItems(meal, indices.optionIndex).splice(indices.itemIndex, 1);
      this.substituteTarget = null;
      this.calculateTotals();
      this.triggerStateChange();
      this.triggerPlanCalc();
    }
  }

  private calculateTotals(): void {
    this.totalKcal = 0;
    this.totalProtein = 0;
    this.totalCarbs = 0;
    this.totalFat = 0;
    this.totalFiber = 0;
    if (!this.meals) return;
    for (const meal of this.meals) {
      if (!meal || !Array.isArray(meal.items)) continue;
      for (const item of meal.items) {
        if (!item || !item.food || typeof item.quantityInGrams !== 'number')
          continue;
        const quantityFactor = item.quantityInGrams / 100;
        this.totalKcal += (item.food.energy_kcal || 0) * quantityFactor;
        this.totalProtein += (item.food.protein_g || 0) * quantityFactor;
        this.totalCarbs += (item.food.carbohydrate_g || 0) * quantityFactor;
        this.totalFat += (item.food.fat_g || 0) * quantityFactor;
        this.totalFiber += (item.food.fiber_g || 0) * quantityFactor;
      }
    }
    this.totalKcal = Math.round(this.totalKcal);
    this.totalProtein = Math.round(this.totalProtein * 10) / 10;
    this.totalCarbs = Math.round(this.totalCarbs * 10) / 10;
    this.totalFat = Math.round(this.totalFat * 10) / 10;
    this.totalFiber = Math.round(this.totalFiber * 10) / 10;
  }

  private triggerPlanCalc(): void {
    this.planCalcSubject.next();
  }

  private buildPlanCalculatePayload(): PlanCalculateRequest | null {
    if (!this.meals || this.meals.length === 0) return null;

    this.planCalcItemIndexMap = [];
    const mealsPayload = this.meals.map((meal, mealIndex) => {
      const itemIndexMap: number[] = [];
      const itemsPayload = (meal.items || [])
        .map((item, itemIndex) => {
          if (!item?.food?.id) {
            item.kcal = 0;
            return null;
          }
          itemIndexMap.push(itemIndex);
          return {
            food_id: item.food.id,
            quantity_in_grams: item.quantityInGrams || 0,
          };
        })
        .filter((item) => item !== null);

      this.planCalcItemIndexMap[mealIndex] = itemIndexMap;
      return {
        name: meal.name,
        items: itemsPayload as { food_id: string; quantity_in_grams: number }[],
      };
    });

    const hasItems = mealsPayload.some((meal) => meal.items.length > 0);
    if (!hasItems) {
      this.meals.forEach((meal) => {
        meal.totalKcal = 0;
        meal.items.forEach((item) => {
          item.kcal = 0;
        });
      });
      return null;
    }

    return { meals: mealsPayload };
  }

  private applyPlanCalories(response: PlanCalculateResponse): void {
    if (
      !response ||
      !response.meals ||
      !Array.isArray(response.meals) ||
      response.meals.length === 0
    )
      return;

    response.meals.forEach((mealResponse, mealIndex) => {
      const targetMeal = this.meals[mealIndex];
      if (!targetMeal) return;

      targetMeal.totalKcal = mealResponse.total_kcal;
      const itemIndexMap = this.planCalcItemIndexMap[mealIndex] || [];
      if (!mealResponse.items) mealResponse.items = [];
      mealResponse.items.forEach((itemResponse, itemIndex) => {
        const targetItemIndex = itemIndexMap[itemIndex];
        const targetItem = targetMeal.items[targetItemIndex];
        if (!targetItem) return;
        targetItem.kcal = itemResponse.kcal;
      });
    });

    if (typeof response.total_kcal === 'number') {
      this.totalKcal = Math.round(response.total_kcal);
    }
  }

  handleFileInput(event: Event): void {
    const input = event.target as HTMLInputElement | null;
    if (!input?.files?.length) {
      if (input) input.value = '';
      return;
    }
    const file = input.files[0];
    const reader = new FileReader();
    reader.onload = () => {
      try {
        const content = reader.result as string;
        const importedData = JSON.parse(content);
        let importedMeals: Meal[] = [];
        let importedPatientData: PatientData | null = null;
        if (
          importedData &&
          typeof importedData === 'object' &&
          !Array.isArray(importedData) &&
          importedData.meals &&
          importedData.patientSessionData
        ) {
          if (!Array.isArray(importedData.meals))
            throw new Error('Invalid: "meals" is not an array.');
          if (
            typeof importedData.patientSessionData !== 'object' ||
            importedData.patientSessionData === null
          )
            throw new Error('Invalid: "patientSessionData" is not an object.');
          importedMeals = importedData.meals as Meal[];
          importedPatientData = importedData.patientSessionData as PatientData;
        } else if (Array.isArray(importedData)) {
          importedMeals = importedData as Meal[];
          importedPatientData = null;
          this.messageService.add({
            severity: 'info',
            summary: this.i18nService.t('toast.warning'),
            detail: this.i18nService.t('toast.importLegacy'),
            life: 4000,
          });
        } else {
          throw new Error('Invalid JSON file: unknown format.');
        }
        this.meals = importedMeals;
        syncAllSubstitutes(this.meals);
        this.patientSessionData =
          this.parsePatientDataOnLoad(importedPatientData);
        this.selectedMealName = this.meals.length > 0 ? this.meals[0].name : '';
        this.syncPatientPanelState();
        this.calculateTotals();
        this.triggerStateChange();
        this.triggerPlanCalc();
        this.messageService.add({
          severity: 'success',
          summary: this.i18nService.t('toast.success'),
          detail: this.i18nService.t('toast.importSuccess'),
          life: 3000,
        });
      } catch (error: unknown) {
        let errorMessage = 'Unknown error while processing file.';
        if (error instanceof Error) errorMessage = error.message;
        this.messageService.add({
          severity: 'error',
          summary: this.i18nService.t('toast.importErrorSummary'),
          detail: errorMessage,
          life: 5000,
        });
      } finally {
        if (input) input.value = '';
      }
    };
    reader.onerror = () => {
      this.messageService.add({
        severity: 'error',
        summary: this.i18nService.t('toast.importReadErrorSummary'),
        detail: this.i18nService.t('toast.importReadErrorDetail'),
        life: 5000,
      });
      if (input) input.value = '';
    };
    reader.readAsText(file);
  }

  exportToJson(): void {
    const hasPatientName = !!this.patientSessionData?.name?.trim();
    const hasItems = this.hasItemsInAnyMeal;
    if (!hasPatientName && !hasItems) {
      this.messageService.add({
        severity: 'warn',
        summary: this.i18nService.t('toast.warning'),
        detail: this.i18nService.t('toast.exportNothing'),
      });
      return;
    }
    const stateToExport = {
      patientSessionData: this.patientSessionData,
      meals: this.meals,
    };
    const jsonString = JSON.stringify(stateToExport, null, 2);
    const blob = new Blob([jsonString], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    let fileName = 'meal-plan.json';
    if (hasPatientName && this.patientSessionData.name) {
      const safeName = this.patientSessionData.name
        .trim()
        .replace(/\s+/g, '_')
        .replace(/[^a-zA-Z0-9_.-]/g, '');
      fileName = `meal-plan-${safeName || 'patient'}.json`;
    }
    a.download = fileName;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
    this.messageService.add({
      severity: 'success',
      summary: this.i18nService.t('toast.success'),
      detail: this.i18nService.t('toast.exportSuccess', { fileName }),
    });
  }

  async exportPlanToPdf(): Promise<void> {
    if (!this.hasItemsInAnyMeal) {
      this.messageService.add({
        severity: 'warn',
        summary: this.i18nService.t('toast.warning'),
        detail: this.i18nService.t('toast.pdfNoItems'),
      });
      return;
    }
    this.calculateTotals();
    const currentTotals: PlanTotals = {
      totalKcal: this.totalKcal,
      totalProtein: this.totalProtein,
      totalCarbs: this.totalCarbs,
      totalFat: this.totalFat,
      totalFiber: this.totalFiber,
    };
    const currentPatientData: PatientData | undefined = this.patientSessionData
      ?.name
      ? this.patientSessionData
      : undefined;
    try {
      await this.pdfExportService.generateDietPlanPdf(
        this.meals,
        currentTotals,
        this.professionalProfileService.profile,
        currentPatientData,
      );
    } catch (error) {
      console.error('PDF export failed', error);
      this.messageService.add({
        severity: 'error',
        summary: this.i18nService.t('toast.error'),
        detail: this.i18nService.t('toast.pdfError'),
      });
      return;
    }
    this.messageService.add({
      severity: 'success',
      summary: this.i18nService.t('toast.success'),
      detail: this.i18nService.t('toast.pdfSuccess'),
    });
  }

  changeLanguage(language: AppLanguage): void {
    this.i18nService.setLanguage(language);
    this.currentLanguage = language;
    this.updateLanguageOptions();
  }

  private updateLanguageOptions(): void {
    this.languageOptions = [
      {
        label: this.i18nService.t('language.pt-BR'),
        value: 'pt-BR',
        flag: '🇧🇷',
      },
      {
        label: this.i18nService.t('language.en'),
        value: 'en',
        flag: '🇺🇸',
      },
      {
        label: this.i18nService.t('language.fr'),
        value: 'fr',
        flag: '🇫🇷',
      },
    ];
  }

  toggleTheme(): void {
    this.themeService.toggleTheme();
    this.currentTheme = this.themeService.currentThemeValue;
  }
}
