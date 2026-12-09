export const ROUTES = {
  dashboard: '/',
  login: '/login',
  register: '/register',
  /** Fitness profile for accounts created before FIT-12 (outside the app shell). */
  onboarding: '/onboarding',
  workouts: '/workouts',
  /** Routine editor (FIT-36): a new routine, and an existing one by id. */
  workoutNew: '/workouts/new',
  workoutEdit: '/workouts/:id/edit',
  /** The active workout (FIT-40). */
  workoutSession: '/workouts/session',
  /** A completed workout (FIT-42). */
  workoutHistoryDetail: '/workouts/history/:id',
  /** Correcting a completed workout (FIT-52). */
  workoutHistoryEdit: '/workouts/history/:id/edit',
  nutrition: '/nutrition',
  aiCoach: '/ai-coach',
  progress: '/progress',
  profile: '/profile',
  settings: '/settings',
} as const

export type RoutePath = (typeof ROUTES)[keyof typeof ROUTES]

/** The editor of one routine (the id is encoded for the path). */
export const routineEditPath = (id: string) => `/workouts/${encodeURIComponent(id)}/edit`

/** Internal tooling routes. Only registered in development builds. */
export const DEV_ROUTES = {
  designSystem: '/design-system',
} as const

/** The Progress page with an exercise selected (FIT-43). */
export const exerciseProgressPath = (exerciseKey: string) => `${ROUTES.progress}?exercise=${encodeURIComponent(exerciseKey)}`
