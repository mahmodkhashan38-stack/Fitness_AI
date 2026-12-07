import { createBrowserRouter, type RouteObject } from 'react-router'
import { GuestOnly, OnboardingOnly, RequireAuth, RequireOnboarding } from '@/app/auth/AuthGate'
import AppShell from '@/components/layout/AppShell'
import PublicLayout from '@/components/layout/PublicLayout'
import RouteErrorFallback from '@/components/layout/RouteErrorFallback'
import RouteLoader from '@/components/layout/RouteLoader'
import { NAV_ITEMS } from '@/constants/navigation'
import ActiveWorkoutProvider from '@/features/workouts/session/ActiveWorkoutProvider'
import ResumeWorkoutBanner from '@/features/workouts/session/ResumeWorkoutBanner'
import { DEV_ROUTES, ROUTES } from '@/constants/routes'
import AiCoachPage from '@/pages/AiCoachPage'
import DashboardPage from '@/pages/DashboardPage'
import LoginPage from '@/pages/LoginPage'
import NotFoundPage from '@/pages/NotFoundPage'
import NutritionPage from '@/pages/NutritionPage'
import OnboardingPage from '@/pages/OnboardingPage'
import ProfilePage from '@/pages/ProfilePage'
import RegisterPage from '@/pages/RegisterPage'
import SettingsPage from '@/pages/SettingsPage'
import type { AppRouteHandle } from '@/types/navigation'

const handle = (title: string): AppRouteHandle => ({ title })

/**
 * Development-only routes. `import.meta.env.DEV` is `false` in production builds,
 * so Vite removes this branch and the lazily imported page is never bundled.
 */
const devRoutes: RouteObject[] = import.meta.env.DEV
  ? [
      {
        path: DEV_ROUTES.designSystem,
        handle: handle('Design System'),
        HydrateFallback: RouteLoader,
        lazy: async () => ({
          Component: (await import('@/dev/design-system/DesignSystemPage')).default,
        }),
      },
    ]
  : []

/**
 * Route tree. Exported separately so tests can mount it in a memory router.
 *
 * Error handling: each layout renders its page inside a RouteContentBoundary
 * (page crash → fallback inside the shell); `errorElement` catches failures of
 * the layouts themselves and future loader/action errors.
 */
export const routes: RouteObject[] = [
  // Public pages: minimal layout, no app navigation. Signed-in users are sent to the app.
  {
    element: <PublicLayout />,
    errorElement: <RouteErrorFallback />,
    children: [
      {
        element: <GuestOnly />,
        children: [
          { path: ROUTES.login, element: <LoginPage />, handle: handle('Log in') },
          { path: ROUTES.register, element: <RegisterPage />, handle: handle('Create account') },
        ],
      },
    ],
  },
  // Signed-in pages. Accounts without a fitness profile (created before FIT-12) complete
  // onboarding first; /onboarding itself is outside the app shell and its gate, so no loop.
  {
    element: <RequireAuth />,
    errorElement: <RouteErrorFallback />,
    children: [
      {
        element: <PublicLayout />,
        children: [
          {
            element: <OnboardingOnly />,
            children: [{ path: ROUTES.onboarding, element: <OnboardingPage />, handle: handle('Complete your profile') }],
          },
        ],
      },
      {
        element: <RequireOnboarding />,
        children: [
          {
            path: ROUTES.dashboard,
            // The active workout (FIT-40) belongs to every signed-in screen: the Resume banner and the workout page.
            element: (
              <ActiveWorkoutProvider>
                <AppShell notice={<ResumeWorkoutBanner />} />
              </ActiveWorkoutProvider>
            ),
            errorElement: <RouteErrorFallback />,
            children: [
              { index: true, element: <DashboardPage />, handle: handle(NAV_ITEMS.dashboard.label) },
              // The workout screens load on demand, so the main bundle doesn't grow (FIT-35).
              {
                path: ROUTES.workouts,
                handle: handle(NAV_ITEMS.workouts.label),
                HydrateFallback: RouteLoader,
                lazy: async () => ({ Component: (await import('@/pages/WorkoutsPage')).default }),
              },
              {
                path: ROUTES.workoutSession,
                handle: handle('Workout'),
                HydrateFallback: RouteLoader,
                lazy: async () => ({ Component: (await import('@/pages/ActiveWorkoutPage')).default }),
              },
              {
                path: ROUTES.workoutHistoryDetail,
                handle: handle('Workout'),
                HydrateFallback: RouteLoader,
                lazy: async () => ({ Component: (await import('@/pages/WorkoutDetailPage')).default }),
              },
              {
                path: ROUTES.workoutHistoryEdit,
                handle: handle('Edit workout'),
                HydrateFallback: RouteLoader,
                lazy: async () => ({ Component: (await import('@/pages/WorkoutEditPage')).default }),
              },
              {
                path: ROUTES.workoutNew,
                handle: handle('New routine'),
                HydrateFallback: RouteLoader,
                lazy: async () => ({ Component: (await import('@/pages/RoutineEditorPage')).default }),
              },
              {
                path: ROUTES.workoutEdit,
                handle: handle('Edit routine'),
                HydrateFallback: RouteLoader,
                lazy: async () => ({ Component: (await import('@/pages/RoutineEditorPage')).default }),
              },
              { path: ROUTES.nutrition, element: <NutritionPage />, handle: handle(NAV_ITEMS.nutrition.label) },
              { path: ROUTES.aiCoach, element: <AiCoachPage />, handle: handle(NAV_ITEMS.aiCoach.label) },
              {
                path: ROUTES.progress,
                handle: handle(NAV_ITEMS.progress.label),
                HydrateFallback: RouteLoader,
                // Charts and analytics load on demand (FIT-43, FIT-44).
                lazy: async () => ({ Component: (await import('@/pages/ProgressPage')).default }),
              },
              { path: ROUTES.profile, element: <ProfilePage />, handle: handle(NAV_ITEMS.profile.label) },
              { path: ROUTES.settings, element: <SettingsPage />, handle: handle(NAV_ITEMS.settings.label) },
              ...devRoutes,
              { path: '*', element: <NotFoundPage />, handle: handle('Page not found') },
            ],
          },
        ],
      },
    ],
  },
]

export const router = createBrowserRouter(routes)
