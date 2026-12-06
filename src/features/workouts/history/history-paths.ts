import { ROUTES } from '@/constants/routes'

/** /workouts/history/:id for a completed workout (FIT-42). */
export const historyDetailPath = (id: string) => ROUTES.workoutHistoryDetail.replace(':id', encodeURIComponent(id))
