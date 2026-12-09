import { ROUTES } from '@/constants/routes'

/** /workouts/history/:id for a completed workout (FIT-42). */
export const historyDetailPath = (id: string) => ROUTES.workoutHistoryDetail.replace(':id', encodeURIComponent(id))

/** /workouts/history/:id/edit: correcting a completed workout (FIT-52). */
export const historyEditPath = (id: string) => ROUTES.workoutHistoryEdit.replace(':id', encodeURIComponent(id))
