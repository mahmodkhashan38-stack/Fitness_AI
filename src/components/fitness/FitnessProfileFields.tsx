import { Input, RadioCardGroup } from '@/components/ui'
import { EXPERIENCE_LEVEL_OPTIONS, GOAL_OPTIONS, PROFILE_LIMITS, SEX_OPTIONS, TRAINING_DAY_OPTIONS } from '@/constants/fitness-profile'
import type { FitnessProfileErrors, FitnessProfileField, FitnessProfileFormValues } from '@/types/fitness-profile'
import { birthYearRange } from '@/utils/fitness-profile'

export interface FitnessProfileFieldsProps {
  values: FitnessProfileFormValues
  errors: FitnessProfileErrors
  /** Called with the edited field; the parent updates its state and clears that field's error. */
  onChange: <F extends FitnessProfileField>(field: F, value: FitnessProfileFormValues[F]) => void
  /** Registers each control so a parent can focus the first invalid one. */
  fieldRef?: (field: FitnessProfileField) => (element: HTMLInputElement | null) => void
  disabled?: boolean
  /**
   * The age stored for a profile saved before FIT-14 that has no birth year yet. The birth year is
   * then optional: leaving it blank keeps this age.
   */
  savedAge?: number
}

/**
 * Body measurements: sex, birth year, height, weight. Metric units, shown as suffixes.
 * Text inputs with numeric keypads (iOS Safari's type="number" accepts letters and
 * changes values on scroll); the values are validated as numbers.
 */
export function BodyMetricsFields({ values, errors, onChange, fieldRef, disabled, savedAge }: FitnessProfileFieldsProps) {
  const { heightCm, weightKg } = PROFILE_LIMITS
  const years = birthYearRange()
  const addingBirthYear = savedAge !== undefined
  return (
    <div className="flex flex-col gap-5">
      <RadioCardGroup
        ref={fieldRef?.('sex')}
        legend="Sex"
        name="sex"
        options={SEX_OPTIONS}
        value={values.sex}
        onChange={(value) => onChange('sex', value as FitnessProfileFormValues['sex'])}
        required
        disabled={disabled}
        error={errors.sex}
      />
      <Input
        ref={fieldRef?.('birthYear')}
        label="Birth year"
        name="birthYear"
        inputMode="numeric"
        autoComplete="bday-year"
        enterKeyHint="next"
        placeholder={addingBirthYear ? undefined : 'e.g. 1998'}
        required={!addingBirthYear}
        disabled={disabled}
        maxLength={4}
        helperText={
          addingBirthYear
            ? `Your saved age is ${savedAge}. Add your birth year so your age stays up to date, or leave this blank to keep it.`
            : `${years.min}–${years.max}. Only the year is stored; your age updates automatically.`
        }
        value={values.birthYear}
        onChange={(event) => onChange('birthYear', event.target.value)}
        error={errors.birthYear}
      />
      <div className="grid gap-5 sm:grid-cols-2">
        <Input
          ref={fieldRef?.('heightCm')}
          label="Height"
          name="heightCm"
          inputMode="decimal"
          autoComplete="off"
          enterKeyHint="next"
          suffix="cm"
          required
          disabled={disabled}
          maxLength={5}
          helperText={`${heightCm.min}–${heightCm.max} cm.`}
          value={values.heightCm}
          onChange={(event) => onChange('heightCm', event.target.value)}
          error={errors.heightCm}
        />
        <Input
          ref={fieldRef?.('weightKg')}
          label="Weight"
          name="weightKg"
          inputMode="decimal"
          autoComplete="off"
          enterKeyHint="next"
          suffix="kg"
          required
          disabled={disabled}
          maxLength={5}
          helperText={`${weightKg.min}–${weightKg.max} kg.`}
          value={values.weightKg}
          onChange={(event) => onChange('weightKg', event.target.value)}
          error={errors.weightKg}
        />
      </div>
    </div>
  )
}

/** Main goal. */
export function GoalField({ values, errors, onChange, fieldRef, disabled }: FitnessProfileFieldsProps) {
  return (
    <RadioCardGroup
      ref={fieldRef?.('goal')}
      legend="Main goal"
      name="goal"
      options={GOAL_OPTIONS}
      value={values.goal}
      onChange={(value) => onChange('goal', value as FitnessProfileFormValues['goal'])}
      required
      disabled={disabled}
      error={errors.goal}
    />
  )
}

/** Weekly training frequency, 0–7 days. */
export function TrainingDaysField({ values, errors, onChange, fieldRef, disabled }: FitnessProfileFieldsProps) {
  return (
    <RadioCardGroup
      ref={fieldRef?.('trainingDaysPerWeek')}
      legend="Training days per week"
      name="trainingDaysPerWeek"
      options={TRAINING_DAY_OPTIONS}
      value={values.trainingDaysPerWeek}
      onChange={(value) => onChange('trainingDaysPerWeek', value)}
      compact
      required
      disabled={disabled}
      helperText="How many days a week you usually work out. 0 is fine if you’re just starting."
      error={errors.trainingDaysPerWeek}
    />
  )
}

/** "Not set" is a real choice: the level is optional and nothing is assumed (FIT-15). */
const EXPERIENCE_CHOICES = [...EXPERIENCE_LEVEL_OPTIONS, { value: '', label: 'Not set', description: 'Skip it for now. You can choose later.' }]

/** Optional training experience (FIT-15): Beginner, Intermediate, Advanced or not set. */
export function ExperienceLevelField({ values, errors, onChange, fieldRef, disabled }: FitnessProfileFieldsProps) {
  return (
    <RadioCardGroup
      ref={fieldRef?.('experienceLevel')}
      legend="Experience level (optional)"
      name="experienceLevel"
      options={EXPERIENCE_CHOICES}
      value={values.experienceLevel}
      onChange={(value) => onChange('experienceLevel', value as FitnessProfileFormValues['experienceLevel'])}
      disabled={disabled}
      helperText="How long you’ve been training regularly. Used to tailor future workout plans."
      error={errors.experienceLevel}
    />
  )
}

/** Weekly training days and experience level (the Profile page's Training Preferences card). */
export function TrainingPreferencesFields(props: FitnessProfileFieldsProps) {
  return (
    <div className="flex flex-col gap-6">
      <TrainingDaysField {...props} />
      <ExperienceLevelField {...props} />
    </div>
  )
}

/** Main goal, weekly training frequency and the optional experience level (registration and onboarding). */
export function GoalFields(props: FitnessProfileFieldsProps) {
  return (
    <div className="flex flex-col gap-6">
      <GoalField {...props} />
      <TrainingDaysField {...props} />
      <ExperienceLevelField {...props} />
    </div>
  )
}
