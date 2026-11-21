/** One body-weight measurement (FIT-16). `date` is the user's calendar day, `YYYY-MM-DD`. */
export interface WeightEntry {
  id: string
  date: string
  weightKg: number
  createdAt: string
  updatedAt: string
}

export interface WeightEntryInput {
  date: string
  weightKg: number
}

export type WeightEntryField = keyof WeightEntryInput

export interface WeightEntryFormValues {
  date: string
  weightKg: string
}

export type WeightEntryErrors = Partial<Record<WeightEntryField, string>>
